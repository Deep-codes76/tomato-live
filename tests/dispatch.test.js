import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

const ping = (h, r, lat, lng) => h.api('POST', `/api/riders/${r.id}/location`, { token: r.token, body: { lat, lng } });
const offersOf = async (h, r) => (await h.api('GET', `/api/riders/${r.id}/offers`, { token: r.token })).body.offers;
const accept = (h, r, offerId) => h.api('POST', `/api/riders/${r.id}/offers/${offerId}/accept`, { token: r.token });

test('offers go to the NEAREST rider; timeout moves to the next; late accept is rejected', async (t) => {
  const h = await boot({ offerTtlMs: 500 }); t.after(h.close);
  const a = await h.actors({ riders: 3, restaurants: 1, customers: 1 });
  const rest = a.restaurants[0];
  const { lat, lng } = h.svc.store.get(`SELECT lat,lng FROM users WHERE id=?`, rest.id);
  const [near, mid, far] = a.riders;
  await ping(h, far, lat + 0.03, lng); await ping(h, mid, lat + 0.01, lng); await ping(h, near, lat + 0.001, lng);
  const o = await h.readyOrder(a.customers[0], rest);
  const first = await h.until(async () => (await offersOf(h, near))[0]);
  assert.equal(first.order_id, o.id);
  assert.equal((await offersOf(h, mid)).length, 0);              // only ONE rider holds the offer at a time
  assert.equal((await offersOf(h, far)).length, 0);
  // near rider sits on it past 30s (here 500ms) -> moves to next nearest
  const second = await h.until(async () => (await offersOf(h, mid))[0], 4000);
  assert.equal(second.order_id, o.id);
  const late = await accept(h, near, first.offer_id);            // accept after timeout
  assert.equal(late.status, 410); assert.equal(late.body.error.code, 'OFFER_EXPIRED');
  assert.equal(h.svc.orders.row(o.id).rider_id, null);
  const ok = await accept(h, mid, second.offer_id);
  assert.equal(ok.status, 200); assert.equal(ok.body.rider_id, mid.id);
  assert.equal((await accept(h, mid, second.offer_id)).status, 200); // idempotent
  assert.equal((await accept(h, far, second.offer_id)).status, 403);
  assert.ok(h.svc.dispatcher.invariants().ok);
});

test('riders respect capacity and never receive more offers than free slots', async (t) => {
  const h = await boot({ offerTtlMs: 5000 }); t.after(h.close);
  const a = await h.actors({ riders: 1, restaurants: 1, customers: 4 }); // capacity 2
  const rider = a.riders[0];
  const orders = []; for (const c of a.customers) orders.push(await h.readyOrder(c, a.restaurants[0]));
  const both = await h.until(async () => { const x = await offersOf(h, rider); return x.length === 2 ? x : null; });
  await h.sleep(200);
  assert.equal((await offersOf(h, rider)).length, 2);            // free slots = 2 -> at most 2 open offers
  for (const f of both) assert.equal((await accept(h, rider, f.offer_id)).status, 200);
  await h.sleep(300);
  assert.equal((await offersOf(h, rider)).length, 0);            // full: 2 orders carried, nothing more offered
  assert.equal(h.svc.store.get(`SELECT load FROM users WHERE id=?`, rider.id).load, 2);
  // deliver one -> capacity frees -> next order is offered
  const mine = orders.filter((o) => h.svc.orders.row(o.id).rider_id === rider.id)[0];
  await h.api('POST', `/api/orders/${mine.id}/status`, { token: rider.token, body: { status: 'PICKED_UP' } });
  await h.api('POST', `/api/orders/${mine.id}/status`, { token: rider.token, body: { status: 'DELIVERED' } });
  await h.until(async () => (await offersOf(h, rider))[0]);
  // the database itself refuses an over-capacity rider
  assert.throws(() => h.svc.store.run(`UPDATE users SET load=5 WHERE id=?`, rider.id));
  assert.ok(h.svc.dispatcher.invariants().ok);
});

test('RACE: 40 riders, 120 orders, parallel accepts/duplicate accepts -> zero double assignment', async (t) => {
  const h = await boot({ offerTtlMs: 3000, rateLimitPerMin: 1e9 }); t.after(h.close);
  const a = await h.actors({ riders: 40, restaurants: 5, customers: 20 });
  const orders = [];
  await Promise.all(Array.from({ length: 120 }, async (_, i) => {
    orders.push(await h.readyOrder(a.customers[i % 20], a.restaurants[i % 5]));
  }));
  const accepted = new Map(); // order -> riders whose accept returned 200
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    await Promise.all(a.riders.map(async (r) => {
      const offers = await offersOf(h, r);
      // each offer is accepted by the owner 3x in parallel, plus a different rider tries to steal it
      await Promise.all(offers.flatMap((o) => {
        const thief = a.riders[(a.riders.indexOf(r) + 1) % a.riders.length];
        return [accept(h, r, o.offer_id), accept(h, r, o.offer_id), accept(h, r, o.offer_id), accept(h, thief, o.offer_id)].map(async (p) => {
          const res = await p; if (res.status === 200) { const s = accepted.get(o.order_id) ?? new Set(); s.add(res.body.rider_id); accepted.set(o.order_id, s); }
        });
      }));
      // free capacity by completing deliveries so all 120 can be placed
      for (const [oid] of accepted) {
        const row = h.svc.orders.row(oid);
        if (row.rider_id === r.id && row.status === 'READY') {
          await h.api('POST', `/api/orders/${oid}/status`, { token: r.token, body: { status: 'PICKED_UP' } });
          await h.api('POST', `/api/orders/${oid}/status`, { token: r.token, body: { status: 'DELIVERED' } });
        }
      }
    }));
    if (orders.every((o) => h.svc.orders.row(o.id).status === 'DELIVERED')) break;
  }
  for (const s of accepted.values()) assert.equal(s.size, 1, 'an order was accepted by two riders');
  const delivered = orders.filter((o) => h.svc.orders.row(o.id).status === 'DELIVERED').length;
  assert.equal(delivered, 120);
  const inv = h.svc.dispatcher.invariants(); assert.ok(inv.ok, JSON.stringify(inv));
});

test('riders silent for the offline window drop out; their offer moves on', async (t) => {
  const h = await boot({ offlineAfterMs: 400, offerTtlMs: 5000 }); t.after(h.close);
  const a = await h.actors({ riders: 2, restaurants: 1, customers: 1 });
  const { lat, lng } = h.svc.store.get(`SELECT lat,lng FROM users WHERE id=?`, a.restaurants[0].id);
  const [r1, r2] = a.riders;
  await ping(h, r1, lat + 0.001, lng); await ping(h, r2, lat + 0.02, lng);
  assert.equal((await h.api('GET', `/api/riders/${r1.id}`, { token: r1.token })).body.online, true);
  await h.readyOrder(a.customers[0], a.restaurants[0]);
  await h.until(async () => (await offersOf(h, r1))[0]);
  // r2 keeps pinging, r1 goes silent
  const keep = setInterval(() => ping(h, r2, lat + 0.02, lng), 100);
  t.after(() => clearInterval(keep));
  const moved = await h.until(async () => (await offersOf(h, r2))[0], 4000);
  assert.ok(moved);
  const s1 = await h.api('GET', `/api/riders/${r1.id}`, { token: r1.token });
  assert.equal(s1.body.online, false);
  assert.equal(h.svc.locations.geo.pos.has(r1.id), false);
  await ping(h, r1, lat, lng);                                    // a ping brings the rider back
  assert.equal((await h.api('GET', `/api/riders/${r1.id}`, { token: r1.token })).body.online, true);
});

test('batching: second order from same restaurant prefers the rider already collecting there', async (t) => {
  const h = await boot({ offerTtlMs: 5000 }); t.after(h.close);
  const a = await h.actors({ riders: 2, restaurants: 1, customers: 2 });
  const { lat, lng } = h.svc.store.get(`SELECT lat,lng FROM users WHERE id=?`, a.restaurants[0].id);
  const [busy, idle] = a.riders;
  await ping(h, busy, lat + 0.006, lng); await ping(h, idle, lat + 0.004, lng); // idle is closer
  await h.readyOrder(a.customers[0], a.restaurants[0]);
  // first order: idle is nearer -> offered to idle; make busy take it instead by rejecting
  const f = await h.until(async () => (await offersOf(h, idle))[0]);
  await h.api('POST', `/api/riders/${idle.id}/offers/${f.offer_id}/reject`, { token: idle.token });
  const g = await h.until(async () => (await offersOf(h, busy))[0]);
  await accept(h, busy, g.offer_id);
  await h.sleep(150);
  await h.readyOrder(a.customers[1], a.restaurants[0]);
  const batched = await h.until(async () => (await offersOf(h, busy))[0], 3000);
  assert.equal(batched.batched, true);
  assert.equal((await offersOf(h, idle)).length, 0);
});
