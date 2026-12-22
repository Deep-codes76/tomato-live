import express from 'express';
import { z } from 'zod';
import { loadConfig } from './config.js';
import { Store } from './db.js';
import { EventBus } from './bus.js';
import { JobQueue } from './queue.js';
import { LocationService } from './locations.js';
import { OrderService, statusSchema } from './orders.js';
import { Dispatcher } from './dispatch.js';
import { PaymentService } from './payments.js';
import { Tracking } from './tracking.js';
import { SupportService } from './support.js';
import { AuthService, authRoutes, softAuth, requireAuth } from './auth.js';
import { RateLimiter } from './ratelimit.js';
import { AppError, errorHandler, forbidden, notFound } from './errors.js';
import { buildOpenApi, docsHtml } from './openapi.js';
import { randomPointNear } from './geo.js';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const validate = (schema) => (req, _res, next) => { try { req.body = schema.parse(req.body ?? {}); next(); } catch (e) { next(e); } };

export function createApp(overrides = {}) {
  const config = loadConfig(overrides);
  const store = new Store(config.dbPath);
  const bus = new EventBus();
  const queue = new JobQueue(store, config);
  const locations = new LocationService({ store, config, bus });
  const orders = new OrderService({ store, config, bus, queue });
  const dispatcher = new Dispatcher({ store, config, bus, queue, orders, locations });
  const payments = new PaymentService({ store, config, orders });
  const tracking = new Tracking({ store, config, bus, orders, locations });
  const support = new SupportService({ store, config, orders, tracking, locations });
  const auth = new AuthService(store, config);
  const limiter = new RateLimiter();

  // wiring: queue handlers (dispatch runs ONLY here), realtime hooks
  queue.register('dispatch', ({ orderId }) => dispatcher.dispatchOrder(orderId));
  queue.register('offer_expire', ({ offerId }) => dispatcher.expireOffer(offerId));
  locations.onPing = (riderId) => tracking.pushRider(riderId);
  locations.onOffline = (riderId) => dispatcher.onRiderOffline(riderId);
  dispatcher.onAssigned = (orderId) => tracking.pushOrder(orderId);

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => { req.id = req.headers['x-request-id']?.toString().slice(0, 64) || crypto.randomUUID(); res.set('X-Request-Id', req.id); next(); });
  app.use('/api/payments/webhook', express.raw({ type: () => true, limit: '256kb' }));
  app.use(express.json({ limit: '256kb' }));

  // Web client (built from client/ into public/). Browsers get the app; API clients (Accept: json or */*) still get the JSON at GET /.
  const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
  if (existsSync(path.join(publicDir, 'index.html'))) {
    app.use(express.static(publicDir, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || /^\/(api|docs|openapi\.json|health)(\/|$)/.test(req.path)) return next();
      if (req.accepts(['json', 'html']) !== 'html') return next();
      res.sendFile(path.join(publicDir, 'index.html'));
    });
  }
  app.use(softAuth(auth));
  const exempt = (req) => req.path === '/api/payments/webhook' || req.path.startsWith('/api/eval') || req.path === '/health';
  app.use(limiter.middleware('api', config.rateLimitPerMin, { skip: exempt }));

  const r = express.Router();
  const any = requireAuth();
  const ownerOrAdmin = (req, riderId) => { if (!(req.auth.role === 'admin' || (req.auth.role === 'rider' && req.auth.id === riderId))) throw forbidden('Not your rider account'); };

  r.get('/health', (_q, res) => res.json({ ok: true, uptime_s: Math.round(process.uptime()) }));
  r.get('/', (_q, res) => res.json({ service: 'tomato-live', docs: '/docs', openapi: '/openapi.json' }));
  const spec = buildOpenApi();
  r.get('/openapi.json', (_q, res) => res.json(spec));
  r.get('/docs', (_q, res) => res.type('html').send(docsHtml));

  authRoutes(r, { auth, store, validate, locations });

  r.get('/api/restaurants', any, (_q, res) => {
    res.json({ restaurants: store.all(`SELECT id,name,lat,lng FROM users WHERE role='restaurant' ORDER BY created_at LIMIT 500`) });
  });

  // ---- orders
  r.get('/api/orders', any, (req, res) => {
    const names = new Map();
    const nameOf = (id) => { if (!names.has(id)) names.set(id, store.get(`SELECT name FROM users WHERE id=?`, id)?.name ?? null); return names.get(id); };
    const rows = orders.list(req.auth, { status: req.query.status, limit: req.query.limit });
    res.json({ orders: rows.map((o) => orders.toJSON(o, { restaurant_name: nameOf(o.restaurant_id), customer_name: nameOf(o.customer_id) })) });
  });
  r.post('/api/orders', requireAuth('customer'), (req, res) => {
    const key = req.get('Idempotency-Key')?.trim() || null;
    const { order, replayed } = orders.create(req.auth, req.body, key);
    if (replayed) res.set('Idempotent-Replayed', 'true');
    res.status(replayed ? 200 : 201).json(orders.toJSON(order, { eta: tracking.state(order.id).eta }));
  });
  r.get('/api/orders/:id', any, (req, res) => {
    const o = orders.getFor(req.auth, req.params.id);
    const s = tracking.state(o.id);
    res.json(orders.toJSON(o, { eta: s.eta, rider: s.rider }));
  });
  r.post('/api/orders/:id/status', any, validate(statusSchema), (req, res) => {
    const out = orders.transition(req.auth, req.params.id, req.body.status, req.body.reason);
    res.json(orders.toJSON(out.order, { eta: tracking.state(out.order.id).eta }));
  });
  r.get('/api/orders/:id/track', any, (req, res) => {
    const o = orders.getFor(req.auth, req.params.id);
    tracking.sse(req, res, o.id);
  });

  // ---- riders
  const locSchema = z.object({
    lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
    speed_kmh: z.number().min(0).max(200).optional(), heading: z.number().min(0).max(360).optional(), ts: z.union([z.number(), z.string()]).optional(),
  });
  r.post('/api/riders/:id/location', requireAuth('rider'), limiter.middleware('loc', config.locationRateLimitPerMin), validate(locSchema), (req, res) => {
    ownerOrAdmin(req, req.params.id);
    locations.ping(req.params.id, req.body);
    res.status(202).json({ ok: true });
  });
  r.get('/api/riders/:id', requireAuth('rider', 'admin'), (req, res) => {
    ownerOrAdmin(req, req.params.id);
    const u = store.get(`SELECT id,capacity,load FROM users WHERE id=? AND role='rider'`, req.params.id);
    if (!u) throw notFound('Rider');
    const p = locations.get(u.id);
    res.json({ ...u, online: locations.isOnline(u.id), location: p ? { lat: p.lat, lng: p.lng, updated_at: new Date(p.ts).toISOString() } : null });
  });
  r.get('/api/riders/:id/offers', requireAuth('rider', 'admin'), (req, res) => {
    ownerOrAdmin(req, req.params.id);
    res.json({ offers: dispatcher.offersFor(req.params.id) });
  });
  r.post('/api/riders/:id/offers/:offerId/accept', requireAuth('rider'), (req, res) => {
    ownerOrAdmin(req, req.params.id);
    const o = dispatcher.accept(req.params.id, req.params.offerId);
    res.json(orders.toJSON(o));
  });
  r.post('/api/riders/:id/offers/:offerId/reject', requireAuth('rider'), (req, res) => {
    ownerOrAdmin(req, req.params.id);
    dispatcher.reject(req.params.id, req.params.offerId);
    res.json({ ok: true });
  });

  // ---- payments
  r.post('/api/payments/webhook', (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    res.json(payments.handleWebhook(raw, req.get('X-Signature')));
  });
  r.post('/api/payments/mock/pay', requireAuth('customer', 'admin'), validate(z.object({ order_id: z.string() })), (req, res) => {
    orders.getFor(req.auth, req.body.order_id);
    res.json(payments.mockCharge(req.body.order_id));
  });

  // ---- support + ops
  r.post('/api/support/ask', requireAuth('customer', 'admin'), validate(z.object({ question: z.string().min(1).max(1000), order_id: z.string().optional() })), async (req, res) => {
    res.json(await support.ask(req.auth, req.body.question, req.body.order_id));
  });
  r.get('/api/ops/delays', requireAuth('admin'), (req, res) => res.json(support.opsDelays((Number(req.query.minutes) || 120) * 60_000)));
  r.get('/api/admin/stats', requireAuth('admin'), (_q, res) => {
    const by = Object.fromEntries(store.all(`SELECT status, COUNT(*) n FROM orders GROUP BY status`).map((x) => [x.status, x.n]));
    res.json({ orders_by_status: by, riders_online: locations.onlineCount(), queue_depth: queue.depth(), sse_subscribers: bus.count, pings_total: locations.pings, surge_factor: +dispatcher.surgeFactor().toFixed(2) });
  });
  r.get('/api/admin/invariants', requireAuth('admin'), (_q, res) => res.json(dispatcher.invariants()));

  // ---- evaluation test hook (only when ENABLE_EVAL=true)
  const evalSchema = z.object({
    riders: z.number().int().min(0).max(5000).default(0), restaurants: z.number().int().min(0).max(2000).default(0), customers: z.number().int().min(0).max(5000).default(0),
    near: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).default({ lat: 12.9716, lng: 77.5946 }),
    rider_capacity: z.number().int().min(1).max(10).default(2),
  });
  r.post('/api/eval/actors', (req, res, next) => {
    if (!config.enableEval) return next(notFound('Route'));
    try {
      const b = evalSchema.parse(req.body ?? {});
      const out = { riders: [], restaurants: [], customers: [] };
      store.tx(() => {
        for (let i = 0; i < b.riders; i++) {
          const p = randomPointNear(b.near.lat, b.near.lng, 1.5);
          const u = auth.createUser({ role: 'rider', name: `Rider ${i + 1}`, ...p, capacity: b.rider_capacity });
          out.riders.push({ id: u.id, token: auth.sign(u), capacity: b.rider_capacity, _p: p });
        }
        for (let i = 0; i < b.restaurants; i++) {
          const u = auth.createUser({ role: 'restaurant', name: `Restaurant ${i + 1}`, ...randomPointNear(b.near.lat, b.near.lng, 0.8) });
          out.restaurants.push({ id: u.id, token: auth.sign(u) });
        }
        for (let i = 0; i < b.customers; i++) {
          const u = auth.createUser({ role: 'customer', name: `Customer ${i + 1}`, ...randomPointNear(b.near.lat, b.near.lng, 2) });
          out.customers.push({ id: u.id, token: auth.sign(u) });
        }
      });
      for (const x of out.riders) { locations.ping(x.id, x._p); delete x._p; } // eval riders start online near `near`
      res.status(201).json(out);
    } catch (e) { next(e); }
  });

  app.use(r);
  app.use((req, _res, next) => next(notFound('Route')));
  app.use(errorHandler(config.log));

  let server = null;
  return {
    app, config, store, bus, queue, locations, orders, dispatcher, payments, tracking, support, auth,
    async start(port = config.port) {
      await auth.seedAdmin();
      locations.start(); queue.start();
      const sweep = setInterval(() => queue.cleanup(), 60_000); sweep.unref?.();
      this._sweep = sweep;
      return new Promise((resolve) => { server = app.listen(port, () => resolve(server)); });
    },
    async stop() {
      clearInterval(this._sweep); queue.stop(); locations.stop(); limiter.stop();
      if (server) { server.closeAllConnections?.(); await new Promise((res) => server.close(res)); }
      store.close();
    },
  };
}
