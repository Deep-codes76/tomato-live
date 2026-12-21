import { AppError } from './errors.js';

// Token bucket per identity (user id when authenticated, else IP).
export class RateLimiter {
  constructor() { this.buckets = new Map(); this.timer = setInterval(() => this.gc(), 60_000); this.timer.unref?.(); }
  gc() { const cut = Date.now() - 120_000; for (const [k, b] of this.buckets) if (b.ts < cut) this.buckets.delete(k); }
  stop() { clearInterval(this.timer); }
  middleware(name, perMin, { skip } = {}) {
    const rate = perMin / 60_000; // tokens per ms
    return (req, res, next) => {
      if (skip?.(req)) return next();
      const key = `${name}:${req.auth?.id || req.ip}`;
      const now = Date.now();
      let b = this.buckets.get(key);
      if (!b) { b = { tokens: perMin, ts: now }; this.buckets.set(key, b); }
      b.tokens = Math.min(perMin, b.tokens + (now - b.ts) * rate);
      b.ts = now;
      if (b.tokens < 1) {
        const wait = Math.ceil((1 - b.tokens) / rate / 1000);
        res.set('Retry-After', String(wait));
        return next(new AppError(429, 'RATE_LIMITED', 'Too many requests', { retry_after_seconds: wait }));
      }
      b.tokens -= 1;
      next();
    };
  }
}
