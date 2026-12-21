import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { signPayload } from '../src/payments.js';

test('auth, validation and one consistent error format', async (t) => {
  const h = await boot(); t.after(h.close);
  const reg = await h.api('POST', '/api/auth/register', { body: { email: 'a@b.io', password: 'password1', role: 'customer' } });
  assert.equal(reg.status, 201);
  const dup = await h.api('POST', '/api/auth/register', { body: { email: 'a@b.io', password: 'password1', role: 'customer' } });
  assert.equal(dup.status, 409); assert.equal(dup.body.error.code, 'EMAIL_TAKEN');
  assert.equal((await h.api('POST', '/api/auth/register', { body: { email: 'x', password: '1', role: 'admin' } })).body.error.code, 'VALIDATION_ERROR');
  const login = await h.api('POST', '/api/auth/login', { body: { email: 'a@b.io', password: 'password1' } });
  assert.ok(login.body.token);
  assert.equal((await h.api('POST', '/api/auth/login', { body: { email: 'a@b.io', password: 'wrongwrong' } })).status, 401);
  const noAuth = await h.api('POST', '/api/orders', { body: {} });
  assert.equal(noAuth.status, 401); assert.ok(noAuth.body.error.request_id);
  const a = await h.actors({ riders: 1, restaurants: 1, customers: 1 });
  assert.equal((await h.api('POST', '/api/orders', { token: a.riders[0].token, body: {} })).status, 403);
  const bad = await h.api('POST', '/api/orders', { token: a.customers[0].token, body: { restaurant_id: a.restaurants[0].id, items: [{ name: 'x', quantity: 0, price: -1 }] } });
  assert.equal(bad.status, 400); assert.ok(bad.body.error.details.length);
  assert.equal((await h.api('POST', '/api/orders', { token: a.customers[0].token, raw: '{bad', headers: { 'content-type': 'application/json' } })).body.error.code, 'INVALID_JSON');
  assert.equal((await h.api('GET', '/nope')).body.error.code, 'NOT_FOUND');
  const docs = await h.api('GET', '/openapi.json'); assert.ok(docs.body.paths['/api/orders']);
  assert.equal((await h.api('GET', '/docs')).status, 200);
});

test('idempotent order creation, even under parallel duplicates', async (t) => {
  const h = await boot(); t.after(h.close);
  const a = await h.actors({ restaurants: 1, customers: 1 });
  const send = (key, qty = 1) => h.api('POST', '/api/orders', { token: a.customers[0].token, headers: { 'Idempotency-Key': key },
    body: { restaurant_id: a.restaurants[0].id, items: [{ name: 'Dosa', quantity: qty, price: 80 }] } });
  const results = await Promise.all(Array.from({ length: 20 }, () => send('same-key')));
  assert.equal(new Set(results.map((r) => r.body.id)).size, 1);
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results[0].body.total, 80);
  assert.equal((await send('same-key', 3)).status, 422);
  assert.notEqual((await send('other-key')).body.id, results[0].body.id);
});

test('state machine: only legal transitions, role rules, payment gate', async (t) => {
  const h = await boot(); t.after(h.close);
  const a = await h.actors({ riders: 1, restaurants: 1, customers: 1 });
  const [rest, cust, rider] = [a.restaurants[0], a.customers[0], a.riders[0]];
  const st = (tok, id, status) => h.api('POST', `/api/orders/${id}/status`, { token: tok, body: { status } });
  const o = await h.newOrder(cust, rest);
  assert.equal(o.status, 'PLACED'); assert.equal(o.total, 301);
  assert.equal((await st(rest.token, o.id, 'ACCEPTED')).status, 402); // unpaid
  assert.equal((await st(rest.token, o.id, 'READY')).body.error.code, 'INVALID_TRANSITION');
  assert.equal((await st(rest.token, o.id, 'DELIVERED')).status, 409);
  await h.pay(o);
  assert.equal((await h.api('GET', `/api/orders/${o.id}`, { token: cust.token })).body.status, 'ACCEPTED');
  assert.equal((await st(rest.token, o.id, 'ACCEPTED')).status, 200); // idempotent
  assert.equal((await st(cust.token, o.id, 'READY')).status, 403);
  assert.equal((await st(rest.token, o.id, 'READY')).status, 200);
  assert.equal((await st(rest.token, o.id, 'ACCEPTED')).body.error.code, 'INVALID_TRANSITION');
  assert.equal((await st(cust.token, o.id, 'CANCELLED')).body.error.code, 'CANCELLATION_NOT_ALLOWED');
  const offer = await h.until(async () => (await h.api('GET', `/api/riders/${rider.id}/offers`, { token: rider.token })).body.offers[0]);
  assert.equal((await st(rider.token, o.id, 'PICKED_UP')).status, 404); // not their order yet (existence not leaked)
  assert.equal((await h.api('POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, { token: rider.token })).status, 200);
  assert.equal((await st(rider.token, o.id, 'DELIVERED')).body.error.code, 'INVALID_TRANSITION');
  assert.equal((await st(rider.token, o.id, 'PICKED_UP')).status, 200);
  assert.equal((await st(rider.token, o.id, 'DELIVERED')).status, 200);
  assert.equal((await st(rest.token, o.id, 'CANCELLED')).body.error.code, 'INVALID_TRANSITION');
  assert.equal((await h.api('GET', `/api/riders/${rider.id}`, { token: rider.token })).body.load, 0);
  // customer can cancel a paid PLACED/ACCEPTED order -> refund pending, outsiders cannot see it
  const o2 = await h.newOrder(cust, rest); await h.pay(o2);
  const c = await st(cust.token, o2.id, 'CANCELLED'); assert.equal(c.status, 200); assert.equal(c.body.payment_status, 'REFUND_PENDING');
  const other = await h.actors({ customers: 1 });
  assert.equal((await h.api('GET', `/api/orders/${o2.id}`, { token: other.customers[0].token })).status, 404);
});

test('payment webhook: forged, stale, replayed, tampered amount', async (t) => {
  const h = await boot(); t.after(h.close);
  const a = await h.actors({ restaurants: 1, customers: 1 });
  const o = await h.newOrder(a.customers[0], a.restaurants[0]);
  const body = JSON.stringify({ id: 'evt_1', type: 'payment.succeeded', data: { order_id: o.id, amount: o.total } });
  const post = (raw, sig) => h.api('POST', '/api/payments/webhook', { raw, headers: { 'content-type': 'application/json', ...(sig ? { 'X-Signature': sig } : {}) } });
  assert.equal((await post(body)).status, 401);                                                          // no signature
  assert.equal((await post(body, signPayload('wrong-secret', body))).status, 401);                        // forged
  assert.equal((await post(body.replace('301', '1'), signPayload(h.secret, body))).status, 401);         // body tampered after signing
  assert.equal((await post(body, 't=abc,v1=zz')).status, 401);
  const old = Math.floor(Date.now() / 1000) - 3600;
  const stale = await post(body, signPayload(h.secret, body, old));
  assert.equal(stale.status, 400); assert.equal(stale.body.error.code, 'TIMESTAMP_OUT_OF_TOLERANCE');
  const bad = JSON.stringify({ id: 'evt_bad', type: 'payment.succeeded', data: { order_id: o.id, amount: 5 } });
  assert.equal((await post(bad, signPayload(h.secret, bad))).status, 422);                               // wrong amount
  assert.equal((await h.api('GET', `/api/orders/${o.id}`, { token: a.customers[0].token })).body.payment_status, 'PENDING');
  const ok = await post(body, signPayload(h.secret, body));
  assert.equal(ok.status, 200); assert.equal(ok.body.status, 'ACCEPTED'); assert.equal(ok.body.duplicate, false);
  const replay = await post(body, signPayload(h.secret, body));
  assert.equal(replay.status, 200); assert.equal(replay.body.duplicate, true);
  const ev = h.svc.store.all(`SELECT * FROM order_events WHERE order_id=? AND type='payment.succeeded'`, o.id);
  assert.equal(ev.length, 1);
});

test('rate limiting returns 429 with Retry-After', async (t) => {
  const h = await boot({ rateLimitPerMin: 5 }); t.after(h.close);
  const rs = []; for (let i = 0; i < 8; i++) rs.push(await h.api('GET', '/api/restaurants'));
  assert.ok(rs.some((r) => r.status === 429 && r.headers.get('retry-after')));
});
