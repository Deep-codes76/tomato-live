// Durable job queue stored in the same DB (transactional-outbox style).
// Dispatch work is ALWAYS enqueued here and executed by the worker loop, never inside an HTTP request.
export class JobQueue {
  constructor(store, config) {
    this.store = store; this.config = config;
    this.handlers = new Map(); this.timer = null; this.busy = false; this.kicking = false; this.stopped = false;
  }
  register(type, fn) { this.handlers.set(type, fn); }
  enqueue(type, key, payload = {}, runAt = Date.now()) {
    // (type,key) is unique among queued jobs: duplicates collapse, earliest run_at wins.
    this.store.run(
      `INSERT INTO jobs(type,key,payload,run_at,status,attempts,created_at) VALUES(?,?,?,?,'queued',0,?)
       ON CONFLICT(type,key) WHERE status='queued' DO UPDATE SET run_at=MIN(run_at, excluded.run_at)`,
      type, String(key), JSON.stringify(payload), runAt, Date.now());
    if (runAt <= Date.now() + 20) this.kick();
  }
  kick() {
    if (this.kicking || this.stopped) return;
    this.kicking = true;
    setImmediate(() => { this.kicking = false; this.tick(); });
  }
  start() {
    this.timer = setInterval(() => this.tick(), this.config.workerPollMs);
    this.timer.unref?.();
  }
  stop() { this.stopped = true; clearInterval(this.timer); }
  async tick() {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      const s = this.store, now = Date.now();
      s.run(`UPDATE jobs SET status='queued' WHERE status='running' AND locked_until < ?`, now); // crashed workers
      const due = s.all(`SELECT id,type,payload,attempts FROM jobs WHERE status='queued' AND run_at <= ? ORDER BY run_at LIMIT 100`, now);
      for (const job of due) {
        if (this.stopped) break;
        const claimed = s.run(`UPDATE jobs SET status='running', locked_until=?, attempts=attempts+1 WHERE id=? AND status='queued'`, now + 30_000, job.id).changes;
        if (!claimed) continue;
        try {
          await this.handlers.get(job.type)?.(JSON.parse(job.payload));
          s.run(`UPDATE jobs SET status='done' WHERE id=?`, job.id);
        } catch (e) {
          if (this.config.log) console.error('[job failed]', job.type, e.message);
          try {
            if (job.attempts + 1 < 5) s.run(`UPDATE jobs SET status='queued', run_at=? WHERE id=?`, Date.now() + 500 * (job.attempts + 1), job.id);
            else s.run(`UPDATE jobs SET status='failed' WHERE id=?`, job.id);
          } catch { s.run(`UPDATE jobs SET status='failed' WHERE id=?`, job.id); }
        }
      }
      if (due.length === 100) this.kick();
    } finally { this.busy = false; }
  }
  cleanup() { this.store.run(`DELETE FROM jobs WHERE status IN ('done','failed') AND created_at < ?`, Date.now() - 10 * 60_000); }
  depth() { return this.store.get(`SELECT COUNT(*) n FROM jobs WHERE status='queued'`).n; }
}
