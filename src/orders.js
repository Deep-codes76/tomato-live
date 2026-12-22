import { z } from 'zod';
import { AppError, badRequest, conflict, forbidden, notFound } from './errors.js';
import { id, iso, round2, sha256, stableStringify } from './util.js';

export const STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];
// Legal transitions (everything else is rejected with 409 INVALID_TRANSITION).
export const TRANSITIONS = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED', 'CANCELLED'], // cancel after pickup: admin only
  DELIVERED: [],
  CANCELLED: [],
};

const coord = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), address: z.string().max(300).optional() });
export const createOrderSchema = z.object({
  restaurant_id: z.string().min(1),
  items: z.array(z.object({
    name: z.string().min(1).max(100),
    quantity: z.number().int().min(1).max(50),
    price: z.number().min(0).max(100000),
  })).max(100),
  delivery: coord.optional(),
  total: z.number().min(0).optional(),
});
export const statusSchema = z.object({ status: z.enum(STATUSES), reason: z.string().max(300).optional() });

// Accept common aliases so differently-shaped clients still work.
export function normalizeOrderBody(b = {}) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b;
  const items = Array.isArray(b.items) ? b.items.map((i) => ({
    name: i?.name ?? i?.item ?? 'item',
    quantity: i?.quantity ?? i?.qty ?? 1,
    price: i?.price ?? i?.unit_price ?? i?.unitPrice,
  })) : b.items;
  const d = b.delivery ?? b.drop ?? b.delivery_location ?? b.location ?? (b.lat != null ? { lat: b.lat, lng: b.lng } : undefined);
  return { restaurant_id: b.restaurant_id ?? b.restaurantId, items, delivery: d, total: b.total ?? b.amount };
}

export class OrderService {
  constructor({ store, config, bus, queue }) { Object.assign(this, { store, config, bus, queue }); }

  addEvent(orderId, type, data = {}) {
    this.store.run(`INSERT INTO order_events(order_id,type,data,ts) VALUES(?,?,?,?)`, orderId, type, JSON.stringify(data), Date.now());
  }
  row(orderId) { return this.store.get(`SELECT * FROM orders WHERE id=?`, orderId); }
  must(orderId) { const o = this.row(orderId); if (!o) throw notFound('Order'); return o; }

  toJSON(o, extra = {}) {
    return {
      id: o.id, status: o.status, total: o.total, currency: 'INR', payment_status: o.payment_status,
      customer_id: o.customer_id, restaurant_id: o.restaurant_id, rider_id: o.rider_id,
      items: JSON.parse(o.items),
      delivery: { lat: o.drop_lat, lng: o.drop_lng, address: o.drop_address },
      cancel_reason: o.cancel_reason,
      created_at: iso(o.created_at), updated_at: iso(o.updated_at),
      timestamps: {
        paid_at: iso(o.paid_at), accepted_at: iso(o.accepted_at), ready_at: iso(o.ready_at), assigned_at: iso(o.assigned_at),
        picked_up_at: iso(o.picked_up_at), delivered_at: iso(o.delivered_at), cancelled_at: iso(o.cancelled_at),
      },
      ...extra,
    };
  }

  canView(actor, o) {
    return actor.role === 'admin' || o.customer_id === actor.id || o.restaurant_id === actor.id || o.rider_id === actor.id;
  }
  // Orders visible to `actor`, newest first. Optional `status` is a comma-separated filter.
  list(actor, { status, limit } = {}) {
    const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const where = [], params = [];
    if (actor.role === 'customer') { where.push('customer_id=?'); params.push(actor.id); }
    else if (actor.role === 'restaurant') { where.push('restaurant_id=?'); params.push(actor.id); }
    else if (actor.role === 'rider') { where.push('rider_id=?'); params.push(actor.id); }
    const wanted = String(status ?? '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => STATUSES.includes(s));
    if (wanted.length) { where.push(`status IN (${wanted.map(() => '?').join(',')})`); params.push(...wanted); }
    return this.store.all(`SELECT * FROM orders ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ${lim}`, ...params);
  }
  getFor(actor, orderId) {
    const o = this.must(orderId);
    if (!this.canView(actor, o)) throw notFound('Order'); // do not leak existence
    return o;
  }

  create(customer, rawBody, idemKey) {
    const body = createOrderSchema.parse(normalizeOrderBody(rawBody));
    if (idemKey && idemKey.length > 255) throw badRequest('Idempotency-Key too long (max 255)');
    const hash = sha256(stableStringify(body));
    const result = this.store.tx(() => {
      if (idemKey) {
        const prev = this.store.get(`SELECT request_hash, order_id FROM idempotency WHERE user_id=? AND key=?`, customer.id, idemKey);
        if (prev) {
          if (prev.request_hash !== hash) throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was already used with a different request body');
          return { order: this.row(prev.order_id), replayed: true };
        }
      }
      const rest = this.store.get(`SELECT id,lat,lng FROM users WHERE id=? AND role='restaurant'`, body.restaurant_id);
      if (!rest) throw notFound('Restaurant');
      let total = round2(body.items.reduce((s, i) => s + i.quantity * i.price, 0));
      if (body.items.length === 0) {
        if (body.total == null) throw badRequest('Provide items or total');
        total = round2(body.total);
      }
      const cust = this.store.get(`SELECT lat,lng FROM users WHERE id=?`, customer.id);
      const d = body.delivery ?? (cust?.lat != null ? { lat: cust.lat, lng: cust.lng } : null);
      if (!d) throw badRequest('delivery location required', [{ path: 'delivery', message: 'Required' }]);
      const oid = id('ord'), now = Date.now();
      this.store.run(
        `INSERT INTO orders(id,customer_id,restaurant_id,status,payment_status,total,items,drop_lat,drop_lng,drop_address,created_at,updated_at)
         VALUES(?,?,?,'PLACED','PENDING',?,?,?,?,?,?,?)`,
        oid, customer.id, rest.id, total, JSON.stringify(body.items), d.lat, d.lng, d.address ?? null, now, now);
      if (idemKey) this.store.run(`INSERT INTO idempotency(user_id,key,request_hash,order_id) VALUES(?,?,?,?)`, customer.id, idemKey, hash, oid);
      this.addEvent(oid, 'order.placed', { total });
      return { order: this.row(oid), replayed: false };
    });
    return result;
  }

  // Role-aware state machine. `actor` may be {role:'system'} for internal transitions (payment -> accept).
  transition(actor, orderId, to, reason) {
    const out = this.store.tx(() => {
      const o = this.must(orderId);
      if (actor.role !== 'system' && actor.role !== 'admin' && !this.canView(actor, o)) throw notFound('Order');
      const from = o.status;
      const isOwnerRest = actor.role === 'restaurant' && o.restaurant_id === actor.id;
      const isRider = actor.role === 'rider' && o.rider_id === actor.id;
      const isCust = actor.role === 'customer' && o.customer_id === actor.id;
      const priv = actor.role === 'admin' || actor.role === 'system';

      // idempotent re-accept (payment may already have auto-accepted it)
      if (from === 'ACCEPTED' && to === 'ACCEPTED' && (isOwnerRest || priv)) return { order: o, changed: false };

      if (!TRANSITIONS[from].includes(to)) {
        throw conflict('INVALID_TRANSITION', `Cannot move order from ${from} to ${to}`, { from, to, allowed: TRANSITIONS[from] });
      }
      const deny = () => { throw forbidden(`Role '${actor.role}' cannot set status ${to} on an order in ${from}`); };
      switch (to) {
        case 'ACCEPTED':
          if (!(isOwnerRest || priv)) deny();
          if (o.payment_status !== 'PAID') throw new AppError(402, 'PAYMENT_REQUIRED', 'Order cannot be accepted before payment succeeds');
          break;
        case 'READY': if (!(isOwnerRest || priv)) deny(); break;
        case 'PICKED_UP':
          if (!(isRider || priv)) deny();
          if (!o.rider_id) throw conflict('NO_RIDER_ASSIGNED', 'No rider has accepted this order yet');
          break;
        case 'DELIVERED': if (!(isRider || priv)) deny(); break;
        case 'CANCELLED':
          if (isCust) { if (!['PLACED', 'ACCEPTED'].includes(from)) throw conflict('CANCELLATION_NOT_ALLOWED', 'Customers can cancel only before the order is ready'); }
          else if (isOwnerRest) { if (from === 'PICKED_UP') throw conflict('CANCELLATION_NOT_ALLOWED', 'Order already picked up'); }
          else if (!priv) deny();
          break;
      }
      const now = Date.now();
      const col = { ACCEPTED: 'accepted_at', READY: 'ready_at', PICKED_UP: 'picked_up_at', DELIVERED: 'delivered_at', CANCELLED: 'cancelled_at' }[to];
      let sql = `UPDATE orders SET status=?, updated_at=?, ${col}=?`;
      const params = [to, now, now];
      if (to === 'CANCELLED') {
        sql += `, cancel_reason=?, cancelled_by=?`; params.push(reason ?? null, actor.role);
        if (o.payment_status === 'PAID') sql += `, payment_status='REFUND_PENDING'`;
      }
      // optimistic guard: the row must still be in `from`
      const r = this.store.run(`${sql} WHERE id=? AND status=?`, ...params, orderId, from);
      if (r.changes !== 1) throw conflict('CONCURRENT_UPDATE', 'Order changed concurrently, retry');

      if (to === 'DELIVERED' || to === 'CANCELLED') {
        if (o.rider_id) this.store.run(`UPDATE users SET load = load - 1 WHERE id=? AND load > 0`, o.rider_id);
        const open = this.store.all(`SELECT id FROM offers WHERE order_id=? AND status='PENDING'`, orderId);
        for (const f of open) this.store.run(`UPDATE offers SET status='CANCELLED', resolved_at=? WHERE id=?`, now, f.id);
      }
      this.addEvent(orderId, `order.${to.toLowerCase()}`, { from, by: actor.role, actor_id: actor.id ?? null, reason: reason ?? null });
      if (to === 'READY') this.queue.enqueue('dispatch', orderId, { orderId });
      return { order: this.row(orderId), changed: true, from };
    });
    if (out.changed) this.bus.publish(orderId, 'status', { status: out.order.status, from: out.from, order: this.toJSON(out.order) });
    return out;
  }
}
