import { GeoIndex } from './geo.js';

// Rider location ingestion.
//  * Hot path (ping) touches only memory: Map + grid index, O(1), no DB round trip.
//  * Durability is write-behind: dirty riders are flushed to SQLite in ONE transaction every flushIntervalMs,
//    so 100 riders pinging every 5s become ~1 batched write/sec instead of 20 writes/sec (50k orders/day
//    scale: 10k riders -> 2k pings/s -> still 1 batch/s).
//  * Riders silent for offlineAfterMs are marked offline and removed from the index.
export class LocationService {
  constructor({ store, config, bus }) {
    this.store = store; this.config = config; this.bus = bus;
    this.geo = new GeoIndex(0.01);
    this.presence = new Map(); // riderId -> {lat,lng,ts,speedKmh,heading,online}
    this.dirty = new Set();
    this.onOffline = () => {}; this.onPing = () => {}; this.onOnline = () => {};
    this.timers = [];
    this.pings = 0;
  }
  start() {
    const t1 = setInterval(() => this.flush(), this.config.flushIntervalMs);
    const t2 = setInterval(() => this.sweep(), this.config.sweepIntervalMs);
    t1.unref?.(); t2.unref?.();
    this.timers.push(t1, t2);
    // rehydrate recently seen riders after a restart
    const cut = Date.now() - this.config.offlineAfterMs;
    for (const r of this.store.all(`SELECT id,lat,lng,last_seen FROM users WHERE role='rider' AND last_seen > ? AND lat IS NOT NULL`, cut)) {
      this.presence.set(r.id, { lat: r.lat, lng: r.lng, ts: r.last_seen, online: true });
      this.geo.upsert(r.id, r.lat, r.lng);
    }
  }
  stop() { this.timers.forEach(clearInterval); this.flush(); }
  ping(riderId, { lat, lng, speed_kmh, heading, ts }) {
    const now = Date.now();
    const prev = this.presence.get(riderId);
    const wasOnline = !!prev?.online && now - prev.ts <= this.config.offlineAfterMs;
    this.presence.set(riderId, { lat, lng, ts: now, speedKmh: speed_kmh, heading, clientTs: ts, online: true });
    this.geo.upsert(riderId, lat, lng);
    this.dirty.add(riderId);
    this.pings++;
    if (!wasOnline) this.onOnline(riderId);
    this.onPing(riderId);
  }
  isOnline(riderId, now = Date.now()) {
    const p = this.presence.get(riderId);
    return !!p && p.online && now - p.ts <= this.config.offlineAfterMs;
  }
  get(riderId) { return this.presence.get(riderId); }
  nearby(lat, lng, radiusKm) {
    const now = Date.now();
    return this.geo.within(lat, lng, radiusKm).filter((c) => this.isOnline(c.id, now));
  }
  flush() {
    if (this.dirty.size === 0) return 0;
    const ids = [...this.dirty]; this.dirty.clear();
    this.store.tx(() => {
      for (const id of ids) {
        const p = this.presence.get(id);
        if (p) this.store.run(`UPDATE users SET lat=?, lng=?, last_seen=? WHERE id=?`, p.lat, p.lng, p.ts, id);
      }
    });
    return ids.length;
  }
  sweep() {
    const now = Date.now(), gone = [];
    for (const [id, p] of this.presence) {
      if (p.online && now - p.ts > this.config.offlineAfterMs) { p.online = false; this.geo.remove(id); gone.push(id); }
    }
    for (const id of gone) this.onOffline(id);
    return gone;
  }
  onlineCount() { let n = 0; const now = Date.now(); for (const id of this.presence.keys()) if (this.isOnline(id, now)) n++; return n; }
}
