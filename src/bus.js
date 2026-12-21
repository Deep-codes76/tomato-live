// Tiny in-process pub/sub keyed by order id; the SSE gateway subscribes here.
export class EventBus {
  constructor() { this.subs = new Map(); }
  subscribe(orderId, fn) {
    let s = this.subs.get(orderId);
    if (!s) { s = new Set(); this.subs.set(orderId, s); }
    s.add(fn);
    return () => { s.delete(fn); if (s.size === 0) this.subs.delete(orderId); };
  }
  hasSubscribers(orderId) { return this.subs.has(orderId); }
  publish(orderId, type, data) {
    const s = this.subs.get(orderId);
    if (!s) return;
    for (const fn of [...s]) { try { fn({ type, data, ts: Date.now() }); } catch { /* subscriber gone */ } }
  }
  get count() { let n = 0; for (const s of this.subs.values()) n += s.size; return n; }
}
