import { AppError, conflict, forbidden, notFound } from './errors.js';
import { clamp, id } from './util.js';

/**
 * Dispatch = (1) offer READY orders to the nearest eligible rider, (2) rider accepts within the TTL,
 * (3) otherwise the offer expires and the next rider is tried.
 *
 * Why double assignment cannot happen (defence in depth):
 *  1. Dispatch only ever runs in the queue worker, one job per order (jobs are unique per (type,key)).
 *  2. Every read-check-write sequence runs inside BEGIN IMMEDIATE (single writer lock).
 *  3. Assignment is a compare-and-set:  UPDATE orders SET rider_id=? WHERE id=? AND rider_id IS NULL AND status='READY'
 *     and capacity is a compare-and-set:  UPDATE users SET load=load+1 WHERE id=? AND load<capacity.
 *  4. The database itself refuses violations: partial unique indexes allow only one PENDING and one ACCEPTED
 *     offer per order, and CHECK(load<=capacity) rejects an over-capacity rider.
 */
export class Dispatcher {
  constructor({ store, config, bus, queue, orders, locations }) {
    Object.assign(this, { store, config, bus, queue, orders, locations });
    this.onAssigned = () => {};
  }

  surgeFactor() {
    const pending = this.store.get(`SELECT COUNT(*) n FROM orders WHERE status='READY' AND rider_id IS NULL`).n;
    const online = Math.max(1, this.locations.onlineCount());
    return clamp(1 + Math.max(0, (pending - online) / online), 1, 2);
  }

  dispatchOrder(orderId) {
    const res = this.store.tx(() => {
      const o = this.orders.row(orderId);
      if (!o || o.status !== 'READY' || o.rider_id) return { skipped: true };
      if (this.store.get(`SELECT 1 x FROM offers WHERE order_id=? AND status='PENDING'`, orderId)) return { skipped: true, pending: true };
      const now = Date.now();
      const rest = this.store.get(`SELECT lat,lng FROM users WHERE id=?`, o.restaurant_id);
      const surge = this.surgeFactor();
      const radius = Math.min(this.config.dispatchMaxRadiusKm, this.config.dispatchRadiusKm * surge);

      const recent = new Set(this.store.all(`SELECT rider_id FROM offers WHERE order_id=? AND (resolved_at IS NULL OR resolved_at > ?)`, orderId, now - this.config.reofferCooldownMs).map((r) => r.rider_id));
      // riders already collecting from this restaurant -> batching candidates
      const batchSet = new Set(this.store.all(
        `SELECT DISTINCT rider_id FROM orders WHERE restaurant_id=? AND rider_id IS NOT NULL AND status IN ('ACCEPTED','READY')`, o.restaurant_id).map((r) => r.rider_id));

      const ranked = this.locations.nearby(rest.lat, rest.lng, radius)
        .filter((c) => !recent.has(c.id))
        .map((c) => ({ ...c, batched: batchSet.has(c.id), score: c.km * (batchSet.has(c.id) ? 0.5 : 1) }))
        .sort((a, b) => a.score - b.score);

      for (const c of ranked) {
        const r = this.store.get(`SELECT load, capacity FROM users WHERE id=? AND role='rider'`, c.id);
        if (!r) continue;
        const pend = this.store.get(`SELECT COUNT(*) n FROM offers WHERE rider_id=? AND status='PENDING'`, c.id).n;
        if (r.load + pend >= r.capacity) continue; // never offer beyond capacity
        const offerId = id('off'), expires = now + this.config.offerTtlMs;
        this.store.run(
          `INSERT INTO offers(id,order_id,rider_id,status,batched,distance_km,created_at,expires_at) VALUES(?,?,?,'PENDING',?,?,?,?)`,
          offerId, orderId, c.id, c.batched ? 1 : 0, c.km, now, expires);
        this.store.run(`UPDATE orders SET dispatch_attempts=dispatch_attempts+1, updated_at=? WHERE id=?`, now, orderId);
        this.orders.addEvent(orderId, 'offer.created', { offer_id: offerId, rider_id: c.id, km: +c.km.toFixed(3), batched: c.batched, radius_km: +radius.toFixed(2), surge: +surge.toFixed(2) });
        this.queue.enqueue('offer_expire', offerId, { offerId }, expires);
        return { offered: { offerId, riderId: c.id } };
      }
      // nobody eligible: retry shortly (backs off, capped)
      const attempts = o.dispatch_attempts;
      const delay = Math.min(this.config.dispatchRetryMs * (1 + Math.floor(attempts / 10)), 10_000);
      this.store.run(`UPDATE orders SET dispatch_attempts=dispatch_attempts+1 WHERE id=?`, orderId);
      if (attempts === 0 || attempts % 20 === 0) this.orders.addEvent(orderId, 'dispatch.no_rider', { radius_km: +radius.toFixed(2), candidates: ranked.length });
      this.queue.enqueue('dispatch', orderId, { orderId }, now + delay);
      return { noRider: true };
    });
    if (res.offered) this.bus.publish(orderId, 'dispatch', { state: 'offered_to_rider' });
    return res;
  }

  offersFor(riderId) {
    const now = Date.now();
    return this.store.all(
      `SELECT f.id offer_id, f.order_id, f.expires_at, f.distance_km, f.batched, o.restaurant_id, o.drop_lat, o.drop_lng, o.total,
              r.lat pickup_lat, r.lng pickup_lng
       FROM offers f JOIN orders o ON o.id=f.order_id JOIN users r ON r.id=o.restaurant_id
       WHERE f.rider_id=? AND f.status='PENDING' AND f.expires_at > ? AND o.status='READY' ORDER BY f.created_at`, riderId, now)
      .map((f) => ({
        offer_id: f.offer_id, order_id: f.order_id, expires_at: new Date(f.expires_at).toISOString(),
        expires_in_ms: f.expires_at - now, distance_km: +f.distance_km.toFixed(3), batched: !!f.batched,
        pickup: { lat: f.pickup_lat, lng: f.pickup_lng }, dropoff: { lat: f.drop_lat, lng: f.drop_lng }, order_total: f.total,
      }));
  }

  accept(riderId, offerId) {
    const out = this.store.tx(() => {
      const f = this.store.get(`SELECT * FROM offers WHERE id=?`, offerId);
      if (!f) throw notFound('Offer');
      if (f.rider_id !== riderId) throw forbidden('This offer belongs to another rider');
      if (f.status === 'ACCEPTED') return { order: this.orders.row(f.order_id), replay: true }; // idempotent accept
      const now = Date.now();
      if (f.status === 'PENDING' && f.expires_at <= now) {
        // Late accept: even if the expiry job has not run yet, the deadline is enforced here.
        this.store.run(`UPDATE offers SET status='EXPIRED', resolved_at=? WHERE id=?`, now, offerId);
        this.orders.addEvent(f.order_id, 'offer.expired', { offer_id: offerId, rider_id: riderId, late_accept: true });
        this.queue.enqueue('dispatch', f.order_id, { orderId: f.order_id });
        return { err: new AppError(410, 'OFFER_EXPIRED', 'Offer expired (30s window passed); the order was offered to another rider') };
      }
      if (f.status === 'EXPIRED') return { err: new AppError(410, 'OFFER_EXPIRED', 'Offer expired; the order was offered to another rider') };
      if (f.status !== 'PENDING') return { err: conflict('OFFER_NOT_PENDING', `Offer is ${f.status}`) };

      const o = this.orders.row(f.order_id);
      if (!o || o.status !== 'READY' || o.rider_id) {
        this.store.run(`UPDATE offers SET status='CANCELLED', resolved_at=? WHERE id=?`, now, offerId);
        return { err: conflict('ORDER_NOT_AVAILABLE', 'Order is no longer available for assignment') };
      }
      const r = this.store.get(`SELECT load, capacity FROM users WHERE id=?`, riderId);
      if (!r || r.load >= r.capacity) {
        this.store.run(`UPDATE offers SET status='REJECTED', resolved_at=? WHERE id=?`, now, offerId);
        this.queue.enqueue('dispatch', f.order_id, { orderId: f.order_id });
        return { err: conflict('CAPACITY_EXCEEDED', 'Rider is at full capacity') };
      }
      // compare-and-set assignment + capacity; both must succeed or the whole tx rolls back
      const a = this.store.run(`UPDATE orders SET rider_id=?, assigned_at=?, updated_at=? WHERE id=? AND rider_id IS NULL AND status='READY'`, riderId, now, now, f.order_id);
      const c = this.store.run(`UPDATE users SET load=load+1 WHERE id=? AND load<capacity`, riderId);
      if (a.changes !== 1 || c.changes !== 1) throw conflict('ASSIGNMENT_RACE', 'Assignment lost a race');
      this.store.run(`UPDATE offers SET status='ACCEPTED', resolved_at=? WHERE id=?`, now, offerId);
      this.orders.addEvent(f.order_id, 'order.assigned', { rider_id: riderId, offer_id: offerId, latency_ms: now - o.ready_at });
      return { order: this.orders.row(f.order_id) };
    });
    if (out.err) throw out.err;
    if (!out.replay) {
      this.bus.publish(out.order.id, 'assigned', { rider_id: riderId });
      this.onAssigned(out.order.id);
    }
    return out.order;
  }

  reject(riderId, offerId) {
    const done = this.store.tx(() => {
      const f = this.store.get(`SELECT * FROM offers WHERE id=?`, offerId);
      if (!f) throw notFound('Offer');
      if (f.rider_id !== riderId) throw forbidden('This offer belongs to another rider');
      if (f.status !== 'PENDING') throw conflict('OFFER_NOT_PENDING', `Offer is ${f.status}`);
      this.store.run(`UPDATE offers SET status='REJECTED', resolved_at=? WHERE id=?`, Date.now(), offerId);
      this.orders.addEvent(f.order_id, 'offer.rejected', { offer_id: offerId, rider_id: riderId });
      this.queue.enqueue('dispatch', f.order_id, { orderId: f.order_id });
      return true;
    });
    return done;
  }

  // queue job: offer TTL elapsed
  expireOffer(offerId, force = false) {
    this.store.tx(() => {
      const f = this.store.get(`SELECT * FROM offers WHERE id=?`, offerId);
      if (!f || f.status !== 'PENDING') return;
      const now = Date.now();
      if (!force && f.expires_at > now) { this.queue.enqueue('offer_expire', offerId, { offerId }, f.expires_at); return; }
      this.store.run(`UPDATE offers SET status='EXPIRED', resolved_at=? WHERE id=?`, now, offerId);
      this.orders.addEvent(f.order_id, 'offer.expired', { offer_id: offerId, rider_id: f.rider_id, forced: force });
      this.queue.enqueue('dispatch', f.order_id, { orderId: f.order_id });
    });
  }

  // rider went silent: their open offers move on immediately
  onRiderOffline(riderId) {
    const ids = this.store.all(`SELECT id FROM offers WHERE rider_id=? AND status='PENDING'`, riderId);
    for (const f of ids) this.expireOffer(f.id, true);
  }

  invariants() {
    const s = this.store;
    const doubleAccepted = s.all(`SELECT order_id, COUNT(*) n FROM offers WHERE status='ACCEPTED' GROUP BY order_id HAVING n>1`);
    const overCapacity = s.all(`SELECT id, load, capacity FROM users WHERE role='rider' AND load>capacity`);
    const loadMismatch = s.all(
      `SELECT u.id, u.load, (SELECT COUNT(*) FROM orders o WHERE o.rider_id=u.id AND o.status IN ('ACCEPTED','READY','PICKED_UP')) actual
       FROM users u WHERE u.role='rider' AND u.load != (SELECT COUNT(*) FROM orders o WHERE o.rider_id=u.id AND o.status IN ('ACCEPTED','READY','PICKED_UP'))`);
    const assignedWithoutAccepted = s.all(
      `SELECT o.id FROM orders o WHERE o.rider_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id=o.id AND f.status='ACCEPTED' AND f.rider_id=o.rider_id)`);
    const ok = !doubleAccepted.length && !overCapacity.length && !loadMismatch.length && !assignedWithoutAccepted.length;
    return { ok, double_accepted_orders: doubleAccepted, over_capacity_riders: overCapacity, load_mismatch: loadMismatch, assigned_without_accepted_offer: assignedWithoutAccepted };
  }
}
