#!/usr/bin/env node
// Load simulator: N riders ping + move, M orders flow through pay -> ready -> offer -> accept -> pickup -> deliver.
// Usage: BASE_URL=http://localhost:3000 node scripts/simulate.js --riders 100 --orders 200 --duration 60 --speedup 30
// Needs the target to run with ENABLE_EVAL=true. Optional ADMIN_EMAIL/ADMIN_PASSWORD -> also checks server invariants.
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const RIDERS = arg('riders', 100), ORDERS = arg('orders', 200), DURATION = arg('duration', 60) * 1000;
const SPEEDUP = arg('speedup', 30), PING_MS = arg('ping', 5000), IGNORE = arg('ignore', 0.08), CAP = arg('capacity', 2);
const RESTS = arg('restaurants', 20), CUSTS = arg('customers', 50), MAX_WAIT = arg('maxwait', 240) * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);

async function api(method, path, token, body, headers = {}) {
  const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  return { status: res.status, body: j };
}
const km = (a, b) => { const R = 6371, r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r; const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };

const stats = { created: 0, paid: 0, delivered: 0, accepts200: 0, late410: 0, conflict409: 0, offersIgnored: 0, dispatchMs: [], errors: 0, double: 0, overCap: 0, p429: 0 };
const acceptedBy = new Map();  // order -> Set(rider)

async function main() {
  const near = { lat: 12.9716, lng: 77.5946 };
  const a = (await api('POST', '/api/eval/actors', null, { riders: RIDERS, restaurants: RESTS, customers: CUSTS, near, rider_capacity: CAP })).body;
  if (!a.riders) throw new Error('eval hook unavailable (start server with ENABLE_EVAL=true)');
  const rests = (await api('GET', '/api/restaurants', a.customers[0].token)).body.restaurants.filter((r) => a.restaurants.some((x) => x.id === r.id));
  const restTok = Object.fromEntries(a.restaurants.map((r) => [r.id, r.token]));
  console.log(`simulating ${RIDERS} riders, ${ORDERS} orders over ${DURATION / 1000}s against ${BASE} (speedup x${SPEEDUP})`);

  const riders = a.riders.map((r) => ({ ...r, pos: { lat: near.lat + rnd(-0.012, 0.012), lng: near.lng + rnd(-0.012, 0.012) }, tasks: [], carrying: 0, seen: new Set() }));
  let stop = false;

  // rider agent: ping loop + offer polling + movement
  const rider = async (R) => {
    let last = Date.now(), lastPing = 0;
    while (!stop) {
      const now = Date.now(), dt = (now - last) / 1000; last = now;
      const t = R.tasks[0];
      if (t) {
        const target = t.phase === 'to_rest' ? t.pickup : t.dropoff;
        const d = km(R.pos, target), step = (28 * SPEEDUP * dt) / 3600;
        if (d <= step + 0.02) {
          R.pos = { ...target };
          if (t.phase === 'to_rest') {
            const r = await api('POST', `/api/orders/${t.order_id}/status`, R.token, { status: 'PICKED_UP' });
            if (r.status === 200) t.phase = 'to_drop'; else if (r.status !== 409) stats.errors++; // 409: still not READY? retry
          } else {
            const r = await api('POST', `/api/orders/${t.order_id}/status`, R.token, { status: 'DELIVERED' });
            if (r.status === 200) { stats.delivered++; R.tasks.shift(); R.carrying--; } else stats.errors++;
          }
        } else R.pos = { lat: R.pos.lat + ((target.lat - R.pos.lat) * step) / d, lng: R.pos.lng + ((target.lng - R.pos.lng) * step) / d };
      }
      if (now - lastPing >= PING_MS) {
        lastPing = now;
        const r = await api('POST', `/api/riders/${R.id}/location`, R.token, { ...R.pos, speed_kmh: t ? 28 : 0 });
        if (r.status === 429) stats.p429++;
      }
      const offers = (await api('GET', `/api/riders/${R.id}/offers`, R.token)).body.offers || [];
      for (const o of offers) {
        if (R.seen.has(o.offer_id)) continue;
        R.seen.add(o.offer_id);
        if (Math.random() < IGNORE) { stats.offersIgnored++; continue; } // rider "doesn't respond" -> offer times out
        const r = await api('POST', `/api/riders/${R.id}/offers/${o.offer_id}/accept`, R.token);
        if (r.status === 200) {
          stats.accepts200++;
          const set = acceptedBy.get(o.order_id) ?? new Set(); set.add(R.id); acceptedBy.set(o.order_id, set);
          if (set.size > 1) stats.double++;
          R.carrying++; if (R.carrying > CAP) stats.overCap++;
          const readyAt = readyTimes.get(o.order_id); if (readyAt) stats.dispatchMs.push(Date.now() - readyAt);
          R.tasks.push({ order_id: o.order_id, pickup: o.pickup, dropoff: o.dropoff, phase: 'to_rest' });
        } else if (r.status === 410) stats.late410++; else if (r.status === 409) stats.conflict409++; else stats.errors++;
      }
      await sleep(500);
    }
  };
  const readyTimes = new Map();
  const loops = riders.map((R) => rider(R));

  // order flow
  const flows = [];
  for (let i = 0; i < ORDERS; i++) {
    flows.push((async () => {
      await sleep((i / ORDERS) * DURATION + rnd(0, 300));
      const cust = a.customers[i % CUSTS], rest = rests[i % rests.length];
      const body = { restaurant_id: rest.id, items: [{ name: 'Biryani', quantity: 1 + (i % 3), price: 120 }], delivery: { lat: near.lat + rnd(-0.025, 0.025), lng: near.lng + rnd(-0.025, 0.025) } };
      const c = await api('POST', '/api/orders', cust.token, body, { 'Idempotency-Key': `sim-${Date.now()}-${i}` });
      if (c.status !== 201) { stats.errors++; return; }
      stats.created++;
      const p = await api('POST', '/api/payments/mock/pay', cust.token, { order_id: c.body.id });
      if (p.status === 200) stats.paid++; else { stats.errors++; return; }
      await sleep(rnd(1000, 4000) ); // food prep
      const r = await api('POST', `/api/orders/${c.body.id}/status`, restTok[rest.id], { status: 'READY' });
      if (r.status === 200) readyTimes.set(c.body.id, Date.now()); else stats.errors++;
    })());
  }
  await Promise.all(flows);
  const t0 = Date.now();
  while (stats.delivered < stats.created && Date.now() - t0 < MAX_WAIT) { process.stdout.write(`\rdelivered ${stats.delivered}/${stats.created}   `); await sleep(1000); }
  stop = true; await Promise.all(loops); console.log();

  const d = stats.dispatchMs.sort((x, y) => x - y), pct = (p) => d.length ? d[Math.min(d.length - 1, Math.floor(d.length * p))] : null;
  console.log('--- result ---');
  console.log({ created: stats.created, paid: stats.paid, delivered: stats.delivered, accepts: stats.accepts200, offers_ignored: stats.offersIgnored, late_accept_rejected_410: stats.late410, conflicts_409: stats.conflict409, rate_limited: stats.p429, errors: stats.errors });
  console.log({ dispatch_ms_p50: pct(0.5), p95: pct(0.95), max: d.at(-1) ?? null });
  console.log({ double_assignments: stats.double, over_capacity_events: stats.overCap });
  let ok = stats.double === 0 && stats.overCap === 0 && stats.delivered === stats.created && stats.errors === 0;
  if (process.env.ADMIN_EMAIL) {
    const l = await api('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
    const inv = (await api('GET', '/api/admin/invariants', l.body.token)).body;
    console.log('server invariants:', JSON.stringify(inv)); ok = ok && inv.ok;
  }
  console.log(ok ? 'PASS: zero double assignment, zero over-capacity, all orders delivered' : 'FAIL');
  process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
