import { createApp } from '../src/app.js';
import { signPayload } from '../src/payments.js';

export async function boot(over = {}) {
  const svc = createApp({ dbPath: ':memory:', log: false, enableEval: true, workerPollMs: 20, sweepIntervalMs: 50, flushIntervalMs: 50,
    offerTtlMs: 400, reofferCooldownMs: 100, dispatchRetryMs: 50, adminEmail: 'admin@test.io', adminPassword: 'admin-pass-123', ...over });
  const server = await svc.start(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, path, { token, body, headers = {}, raw } = {}) => {
    const res = await fetch(base + path, {
      method, headers: { ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json, headers: res.headers };
  };
  const actors = async (n = {}) => (await api('POST', '/api/eval/actors', { body: { near: { lat: 12.9716, lng: 77.5946 }, rider_capacity: 2, ...n } })).body;
  const adminToken = async () => (await api('POST', '/api/auth/login', { body: { email: 'admin@test.io', password: 'admin-pass-123' } })).body.token;
  const secret = svc.config.webhookSecret;
  const pay = (order, over = {}) => {
    const body = JSON.stringify({ id: `evt_${Math.random().toString(16).slice(2)}`, type: 'payment.succeeded', data: { order_id: order.id, amount: order.total }, ...over });
    return api('POST', '/api/payments/webhook', { raw: body, headers: { 'content-type': 'application/json', 'X-Signature': signPayload(secret, body) } });
  };
  const newOrder = async (cust, rest, key) => (await api('POST', '/api/orders', { token: cust.token, headers: { 'Idempotency-Key': key ?? `k-${Math.random()}` },
    body: { restaurant_id: rest.id, items: [{ name: 'Thali', quantity: 2, price: 150.5 }] } })).body;
  const readyOrder = async (cust, rest) => {
    const o = await newOrder(cust, rest); await pay(o);
    await api('POST', `/api/orders/${o.id}/status`, { token: rest.token, body: { status: 'READY' } });
    return o;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 3000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout waiting'); await sleep(20); } };
  return { svc, base, api, actors, adminToken, pay, newOrder, readyOrder, sleep, until, secret, close: () => svc.stop() };
}
