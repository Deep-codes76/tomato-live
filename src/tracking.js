import { haversineKm } from './geo.js';
import { clamp } from './util.js';

export class Tracking {
  constructor({ store, config, bus, orders, locations }) { Object.assign(this, { store, config, bus, orders, locations }); }

  // ETA in seconds with the basis it was computed from.
  eta(o, rest, rpos) {
    const c = this.config, km = (a, b, x, y) => haversineKm(a, b, x, y) * c.detourFactor;
    if (o.status === 'DELIVERED') return { seconds: 0, basis: 'delivered' };
    if (o.status === 'CANCELLED') return { seconds: null, basis: 'cancelled' };
    let speed = c.avgSpeedKmh;
    if (rpos?.speedKmh > 3) speed = clamp(0.5 * c.avgSpeedKmh + 0.5 * rpos.speedKmh, 8, 45); // blend measured speed
    const sec = (distKm) => (distKm / speed) * 3600;
    const transit = km(rest.lat, rest.lng, o.drop_lat, o.drop_lng);
    if (o.status === 'PICKED_UP' && rpos) return { seconds: Math.round(sec(km(rpos.lat, rpos.lng, o.drop_lat, o.drop_lng))), basis: 'live' };
    if (o.rider_id && rpos) {
      const toRest = km(rpos.lat, rpos.lng, rest.lat, rest.lng);
      return { seconds: Math.round(sec(toRest + transit) + c.pickupBufferSec), basis: 'live' };
    }
    const base = sec(transit) + c.pickupBufferSec;
    if (o.status === 'READY') return { seconds: Math.round(base + 180 + 300), basis: 'estimated' };
    return { seconds: Math.round(base + c.prepEstimateSec + 300), basis: 'estimated' };
  }

  state(orderId) {
    const o = this.orders.must(orderId);
    const rest = this.store.get(`SELECT lat,lng FROM users WHERE id=?`, o.restaurant_id);
    const p = o.rider_id ? this.locations.get(o.rider_id) : null;
    const e = this.eta(o, rest, p);
    return {
      order: this.orders.toJSON(o),
      restaurant: { id: o.restaurant_id, lat: rest.lat, lng: rest.lng },
      rider: o.rider_id ? { id: o.rider_id, online: this.locations.isOnline(o.rider_id), lat: p?.lat ?? null, lng: p?.lng ?? null, updated_at: p ? new Date(p.ts).toISOString() : null } : null,
      eta: { seconds: e.seconds, basis: e.basis, arrival_at: e.seconds == null ? null : new Date(Date.now() + e.seconds * 1000).toISOString() },
    };
  }

  // called on every rider ping and on assignment: pushes location + fresh ETA to subscribed customers
  pushRider(riderId) {
    const rows = this.store.all(`SELECT id FROM orders WHERE rider_id=? AND status IN ('ACCEPTED','READY','PICKED_UP')`, riderId);
    for (const r of rows) {
      if (!this.bus.hasSubscribers(r.id)) continue;
      const s = this.state(r.id);
      this.bus.publish(r.id, 'location', { rider_id: riderId, lat: s.rider.lat, lng: s.rider.lng, updated_at: s.rider.updated_at, eta: s.eta });
    }
  }
  pushOrder(orderId) {
    if (this.bus.hasSubscribers(orderId)) this.bus.publish(orderId, 'eta', this.state(orderId).eta);
  }

  sse(req, res, orderId) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    let seq = 0;
    const send = (type, data) => res.write(`id: ${++seq}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    res.write('retry: 3000\n\n');
    send('snapshot', this.state(orderId));
    const unsub = this.bus.subscribe(orderId, (ev) => {
      send(ev.type, ev.data);
      if (ev.type === 'status') send('eta', this.state(orderId).eta);
    });
    const hb = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
    const close = () => { clearInterval(hb); unsub(); };
    req.on('close', close);
    res.on('error', close);
  }
}
