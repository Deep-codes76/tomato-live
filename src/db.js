import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('customer','restaurant','rider','admin')),
  email TEXT UNIQUE,
  password_hash TEXT,
  name TEXT,
  lat REAL, lng REAL,
  capacity INTEGER NOT NULL DEFAULT 2,
  load INTEGER NOT NULL DEFAULT 0 CHECK (load >= 0),
  last_seen INTEGER,
  created_at INTEGER NOT NULL,
  -- DB-level guard: a rider can never carry more than capacity, even if app code is buggy
  CHECK (role != 'rider' OR load <= capacity)
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  rider_id TEXT,
  status TEXT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'PENDING',
  total REAL NOT NULL,
  items TEXT NOT NULL,
  drop_lat REAL NOT NULL, drop_lng REAL NOT NULL, drop_address TEXT,
  cancel_reason TEXT, cancelled_by TEXT,
  dispatch_attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  paid_at INTEGER, accepted_at INTEGER, ready_at INTEGER, assigned_at INTEGER,
  picked_up_at INTEGER, delivered_at INTEGER, cancelled_at INTEGER
);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS orders_customer ON orders(customer_id, created_at);
CREATE INDEX IF NOT EXISTS orders_rider ON orders(rider_id);
CREATE TABLE IF NOT EXISTS idempotency (
  user_id TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL, order_id TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS offers (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL, rider_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','ACCEPTED','EXPIRED','REJECTED','CANCELLED')),
  batched INTEGER NOT NULL DEFAULT 0,
  distance_km REAL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, resolved_at INTEGER
);
-- Hard invariants: at most ONE open offer and at most ONE accepted offer per order.
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_offer_per_order ON offers(order_id) WHERE status='PENDING';
CREATE UNIQUE INDEX IF NOT EXISTS one_accepted_offer_per_order ON offers(order_id) WHERE status='ACCEPTED';
CREATE INDEX IF NOT EXISTS offers_rider ON offers(rider_id, status);
CREATE INDEX IF NOT EXISTS offers_order ON offers(order_id);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL, key TEXT NOT NULL, payload TEXT NOT NULL,
  run_at INTEGER NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER, created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS jobs_unique_queued ON jobs(type, key) WHERE status='queued';
CREATE INDEX IF NOT EXISTS jobs_due ON jobs(status, run_at);
CREATE TABLE IF NOT EXISTS payment_events (
  event_id TEXT PRIMARY KEY, order_id TEXT, amount REAL, outcome TEXT, received_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT, ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events(order_id, id);
`;

export class Store {
  constructor(dbPath) {
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;');
    this.db.exec(SCHEMA);
    this.cache = new Map();
    this.depth = 0;
  }
  stmt(sql) {
    let s = this.cache.get(sql);
    if (!s) { s = this.db.prepare(sql); this.cache.set(sql, s); }
    return s;
  }
  get(sql, ...p) { return this.stmt(sql).get(...p); }
  all(sql, ...p) { return this.stmt(sql).all(...p); }
  run(sql, ...p) { return this.stmt(sql).run(...p); }
  // Serialised write transaction. BEGIN IMMEDIATE takes the write lock up front so the
  // read-check-write sequences inside are atomic w.r.t. every other writer (even other processes).
  tx(fn) {
    if (this.depth > 0) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const r = fn();
      if (r && typeof r.then === 'function') throw new Error('tx callback must be synchronous');
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw e;
    } finally { this.depth = 0; }
  }
  close() { this.db.close(); }
}
