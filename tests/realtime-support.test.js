import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { classifyDelay } from '../src/support.js';
import { loadConfig } from '../src/config.js';

async function sse(h, orderId, token) {
  const res = await fetch(`${h.base}/api/orders/${orderId}/track?access_token=${token}`);
  assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const events = []; const dec = new TextDecoder(); let buf = '';
  (async () => { try { for await (const chunk of res.body) { buf += dec.decode(chunk); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const m = /event: (\w+)\ndata: (.*)/.exec(buf.slice(0, i)); buf = buf.slice(i + 2); if (m) events.push({ type: m[1], data: JSON.parse(m[2]) }); } } } catch { /* closed */ } })();
  return { events, close: () => res.body.cancel().catch(() => {}) };
}

test('live tracking: snapshot, status, assignment, rider location + shrinking ETA', async (t) => {
  const h = await boot({ offerTtlMs: 5000 }); t.after(h.close);
  const a = await h.actors({ riders: 1, restaurants: 1, customers: 1 });
  const [rest, cust, rider] = [a.restaurants[0], a.customers[0], a.riders[0]];
  const { lat, lng } = h.svc.store.get(`SELECT lat,lng FROM users WHERE id=?`, rest.id);
  const o = await h.newOrder(cust, rest);
  const stream = await sse(h, o.id, cust.token); t.after(stream.close);
  assert.equal((await fetch(`${h.base}/api/orders/${o.id}/track`)).status, 401);
  await h.pay(o);
  await h.api('POST', `/api/orders/${o.id}/status`, { token: rest.token, body: { status: 'READY' } });
  await h.api('POST', `/api/riders/${rider.id}/location`, { token: rider.token, body: { lat: lat + 0.05, lng } });
  const offer = await h.until(async () => (await h.api('GET', `/api/riders/${rider.id}/offers`, { token: rider.token })).body.offers[0]);
  await h.api('POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, { token: rider.token });
  await h.api('POST', `/api/orders/${o.id}/status`, { token: rider.token, body: { status: 'PICKED_UP' } });
  const etas = [];
  for (const d of [0.04, 0.02, 0.005]) {   // rider approaches the customer
    const c = h.svc.orders.row(o.id);
    await h.api('POST', `/api/riders/${rider.id}/location`, { token: rider.token, body: { lat: c.drop_lat + d, lng: c.drop_lng } });
    await h.sleep(60);
    etas.push(stream.events.filter((e) => e.type === 'location').at(-1).data.eta.seconds);
  }
  await h.until(() => stream.events.some((e) => e.type === 'assigned'));
  const types = new Set(stream.events.map((e) => e.type));
  for (const x of ['snapshot', 'status', 'payment', 'assigned', 'location', 'eta']) assert.ok(types.has(x), `missing ${x}`);
  assert.ok(etas[0] > etas[1] && etas[1] > etas[2] && etas[2] > 0, `ETA should shrink: ${etas}`);
  assert.ok(etas[0] < 3600, 'ETA sensible (< 1h for ~5km)');
  const got = (await h.api('GET', `/api/orders/${o.id}`, { token: cust.token })).body;
  assert.equal(got.rider.id, rider.id); assert.ok(got.eta.seconds > 0);
});

test('AI support answers from real data, never invents', async (t) => {
  const h = await boot(); t.after(h.close);
  const a = await h.actors({ restaurants: 1, customers: 2 });
  const [cust, other] = a.customers;
  const ask = (tok, q, order_id) => h.api('POST', '/api/support/ask', { token: tok, body: { question: q, order_id } });
  const o = await h.newOrder(cust, a.restaurants[0]);
  let r = await ask(cust.token, 'Where is my order?');
  assert.equal(r.status, 200); assert.match(r.body.answer, /payment has not been confirmed/); assert.equal(r.body.order_id, o.id);
  assert.ok(r.body.grounded_on.some((c) => c.tool === 'get_order_status'));
  await h.pay(o);
  r = await ask(cust.token, 'where is my order?', o.id);
  assert.match(r.body.answer, /accepted/); assert.doesNotMatch(r.body.answer, /picked up|delivered/);
  assert.match((await ask(cust.token, 'why is it late?', o.id)).body.answer, /don't see any delay/);
  assert.match((await ask(cust.token, 'status?', 'ord_doesnotexist')).body.answer, /couldn't find/);
  assert.match((await ask(other.token, 'where is my order?')).body.answer, /couldn't find/);   // no orders for this customer
  assert.match((await ask(other.token, 'where?', o.id)).body.answer, /couldn't find/);          // cannot read someone else's order
});

test('delay classifier + ops report', async () => {
  const config = loadConfig({ log: false });
  const M = 60_000, now = 10_000_000_000, rest = { lat: 12.97, lng: 77.59 };
  const base = { id: 'o', status: 'READY', rider_id: null, drop_lat: 12.98, drop_lng: 77.6, created_at: now - 16 * M, paid_at: now - 16 * M, accepted_at: now - 15 * M, ready_at: now - 10 * M };
  const run = (o, extra = {}) => classifyDelay({ order: o, events: [], offers: [], restaurant: rest, config, now, ...extra });
  assert.equal(run(base).primary_reason, 'DISPATCH_DELAY');
  assert.equal(run(base, { events: [{ type: 'dispatch.no_rider' }] }).primary_reason, 'NO_RIDER_AVAILABLE');
  assert.equal(run(base, { offers: [{ status: 'EXPIRED' }, { status: 'EXPIRED' }] }).primary_reason, 'RIDER_NOT_RESPONDING');
  assert.equal(run({ ...base, ready_at: now - 1 * M, accepted_at: now - 35 * M }).primary_reason, 'RESTAURANT_PREP_DELAY');
  assert.equal(run({ ...base, status: 'PLACED', paid_at: null, accepted_at: null, ready_at: null }).primary_reason, 'PAYMENT_DELAY');
  assert.equal(run({ ...base, status: 'PICKED_UP', rider_id: 'r', assigned_at: now - 9 * M, picked_up_at: now - 1 * M, ready_at: now - 9.5 * M, accepted_at: now - 12 * M, paid_at: now - 12 * M, created_at: now - 12 * M }, { riderOnline: false }).primary_reason, 'RIDER_OFFLINE');
  assert.equal(run({ ...base, ready_at: now - 9 * M, assigned_at: now - 8.9 * M, accepted_at: now - 12 * M, paid_at: now - 12 * M, created_at: now - 12 * M, rider_id: 'r' }).late, false);
  const slow = run({ ...base, status: 'DELIVERED', rider_id: 'r', created_at: now - 60 * M, paid_at: now - 60 * M, accepted_at: now - 59 * M, ready_at: now - 50 * M, assigned_at: now - 49 * M, picked_up_at: now - 45 * M, delivered_at: now - 1 * M });
  assert.ok(slow.reasons.some((r) => r.code === 'TRANSIT_DELAY'));
  const h = await boot(); 
  try {
    const adm = await h.adminToken();
    const r = await h.api('GET', '/api/ops/delays', { token: adm });
    assert.equal(r.status, 200); assert.ok('by_primary_reason' in r.body);
    assert.equal((await h.api('GET', '/api/ops/delays', { token: (await h.actors({ customers: 1 })).customers[0].token })).status, 403);
    assert.equal((await h.api('GET', '/api/admin/invariants', { token: adm })).body.ok, true);
  } finally { await h.close(); }
});

test('eval hook is off unless enabled', async () => {
  const h = await boot({ enableEval: false });
  try { assert.equal((await h.api('POST', '/api/eval/actors', { body: { riders: 1 } })).status, 404); } finally { await h.close(); }
});
