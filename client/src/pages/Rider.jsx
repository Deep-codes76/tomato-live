import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { get, post, friendly } from '../api.js';
import { DEFAULT_CENTER, haversineKm, loadJson, money, saveJson, shortId, usePoll, useNow } from '../lib.js';
import MapView from '../MapView.jsx';
import { Empty, Icon, Pill, useToast } from '../ui.jsx';

const PING_MS = 3000;
const SPEEDS = { normal: { label: 'City traffic', kmh: 28 }, fast: { label: 'Demo speed', kmh: 90 } };
const OFFER_MS = 30000;

export default function Rider({ account }) {
  const toast = useToast();
  const now = useNow(250);
  const id = account.id;
  const prefs = loadJson(`tomato.rider.${id}`, { online: false, mode: 'sim', speed: 'normal', auto: true });
  const [online, setOnline] = useState(prefs.online);
  const [mode, setMode] = useState(prefs.mode);
  const [speed, setSpeed] = useState(prefs.speed);
  const [auto, setAuto] = useState(prefs.auto);
  useEffect(() => saveJson(`tomato.rider.${id}`, { online, mode, speed, auto }), [id, online, mode, speed, auto]);

  const [pos, setPos] = useState(null);
  const posRef = useRef(null);
  const setPosition = useCallback((p) => { posRef.current = p; setPos(p); }, []);
  const [gpsError, setGpsError] = useState('');

  const profile = usePoll(() => get(`/api/riders/${id}`), 4000, [id]);
  const restaurants = usePoll(() => get('/api/restaurants').then((r) => r.restaurants), 30000);
  const active = usePoll(() => get('/api/orders?status=ACCEPTED,READY,PICKED_UP').then((r) => r.orders), 2500);
  const offers = usePoll(() => (online ? get(`/api/riders/${id}/offers`).then((r) => r.offers) : Promise.resolve([])), 2000, [online, id]);

  // Start where the server last saw us, else near the city centre.
  useEffect(() => {
    if (posRef.current || !profile.data) return;
    const l = profile.data.location;
    setPosition(l ? { lat: l.lat, lng: l.lng } : DEFAULT_CENTER);
  }, [profile.data, setPosition]);

  const restById = useMemo(() => new Map((restaurants.data || []).map((r) => [r.id, r])), [restaurants.data]);

  // Where the simulated bike should head: drop-offs first, then pickups.
  const target = useMemo(() => {
    const list = active.data || [];
    const carrying = list.filter((o) => o.status === 'PICKED_UP');
    const from = posRef.current || DEFAULT_CENTER;
    const pts = carrying.length ? carrying.map((o) => ({ lat: o.delivery.lat, lng: o.delivery.lng }))
      : list.map((o) => restById.get(o.restaurant_id)).filter(Boolean).map((r) => ({ lat: r.lat, lng: r.lng }));
    return pts.sort((a, b) => haversineKm(from, a) - haversineKm(from, b))[0] || null;
  }, [active.data, restById]);
  const targetRef = useRef(null); targetRef.current = target;
  const cfg = useRef({}); cfg.current = { mode, speed, auto };

  // One ping loop. In simulated mode it also moves the bike a little each tick.
  useEffect(() => {
    if (!online || !posRef.current) return undefined;
    let last = Date.now();
    const tick = async () => {
      const dt = (Date.now() - last) / 1000; last = Date.now();
      let kmh = 0;
      const c = cfg.current, p = posRef.current, t = targetRef.current;
      if (c.mode === 'sim' && c.auto && t) {
        const dist = haversineKm(p, t), step = (SPEEDS[c.speed].kmh * dt) / 3600;
        if (dist > 0.01) {
          const k = Math.min(1, step / dist);
          setPosition({ lat: p.lat + (t.lat - p.lat) * k, lng: p.lng + (t.lng - p.lng) * k });
          kmh = SPEEDS[c.speed].kmh;
        }
      }
      const q = posRef.current;
      try { await post(`/api/riders/${id}/location`, { lat: q.lat, lng: q.lng, speed_kmh: kmh }); }
      catch (e) { if (e.status !== 429) toast(friendly(e), 'error'); }
    };
    tick();
    const timer = setInterval(tick, PING_MS);
    return () => clearInterval(timer);
  }, [online, id, pos === null]); // eslint-disable-line react-hooks/exhaustive-deps

  // Real GPS, when chosen.
  useEffect(() => {
    if (!online || mode !== 'gps') return undefined;
    if (!navigator.geolocation) { setGpsError('This browser has no location access.'); return undefined; }
    const w = navigator.geolocation.watchPosition(
      (g) => { setGpsError(''); setPosition({ lat: g.coords.latitude, lng: g.coords.longitude }); },
      (e) => setGpsError(e.message || 'Could not read your location.'), { enableHighAccuracy: true, maximumAge: 2000 });
    return () => navigator.geolocation.clearWatch(w);
  }, [online, mode, setPosition]);

  // Local countdown per offer, from the first time we see it.
  const deadlines = useRef(new Map());
  for (const o of offers.data || []) if (!deadlines.current.has(o.offer_id)) deadlines.current.set(o.offer_id, Date.now() + o.expires_in_ms);

  const [busy, setBusy] = useState(null);
  const answer = async (o, accept) => {
    setBusy(o.offer_id);
    try {
      await post(`/api/riders/${id}/offers/${o.offer_id}/${accept ? 'accept' : 'reject'}`);
      toast(accept ? 'Order accepted. Head to the restaurant.' : 'Offer declined', accept ? 'ok' : 'info');
    } catch (e) { toast(friendly(e), 'error'); }
    setBusy(null);
  };
  const move = async (o, status) => {
    setBusy(o.id);
    try { await post(`/api/orders/${o.id}/status`, { status }); toast(status === 'DELIVERED' ? 'Delivered. Nice work.' : 'Marked as picked up', 'ok'); }
    catch (e) { toast(friendly(e), 'error'); }
    setBusy(null);
  };

  const restFor = (offer) => [...restById.values()].find((r) => Math.abs(r.lat - offer.pickup.lat) < 1e-6 && Math.abs(r.lng - offer.pickup.lng) < 1e-6);
  const p = profile.data;
  const load = p?.load ?? 0, cap = p?.capacity ?? account.capacity ?? 2;
  const list = active.data || [];

  const markers = [];
  if (pos) markers.push({ id: 'me', ...pos, kind: 'rider', icon: 'bike', label: 'You' });
  for (const o of list) {
    const r = restById.get(o.restaurant_id);
    if (o.status !== 'PICKED_UP' && r) markers.push({ id: `p-${o.id}`, lat: r.lat, lng: r.lng, kind: 'restaurant', icon: 'store', label: r.name });
    if (o.status === 'PICKED_UP') markers.push({ id: `d-${o.id}`, lat: o.delivery.lat, lng: o.delivery.lng, kind: 'drop', icon: 'home', label: 'Drop' });
  }
  for (const f of offers.data || []) markers.push({ id: `o-${f.offer_id}`, lat: f.pickup.lat, lng: f.pickup.lng, kind: 'pick', icon: 'store', label: 'Offer' });

  return (
    <>
      <header className="dash-head">
        <div><p className="eyebrow">Courier</p><h1 className="h-page">{account.name || 'Rider'}</h1></div>
        <div className="shift">
          <dl className="kpis"><div><dt>Carrying</dt><dd>{load} of {cap}</dd></div></dl>
          <button className={`switch ${online ? 'on' : ''}`} role="switch" aria-checked={online} onClick={() => setOnline((o) => !o)}>
            <span className="knob" /><span className="sw-l">{online ? 'Online' : 'Offline'}</span>
          </button>
        </div>
      </header>

      <div className="two-col rider-cols">
        <div className="stack">
          <section className="card map-card">
            <div className="map-top">
              <h3>Your position</h3>
              <div className="ctrls">
                <label>Location<select value={mode} onChange={(e) => setMode(e.target.value)}><option value="sim">Simulated</option><option value="gps">This device (GPS)</option></select></label>
                {mode === 'sim' && <label>Speed<select value={speed} onChange={(e) => setSpeed(e.target.value)}>{Object.entries(SPEEDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>}
                {mode === 'sim' && <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />Drive to pickups and drops</label>}
              </div>
            </div>
            <MapView height={400} markers={markers} onPick={mode === 'sim' ? (lat, lng) => setPosition({ lat, lng }) : undefined} hint={mode === 'sim' ? 'Click the map to move your bike' : undefined} />
            <p className="muted tiny pad-x">{online ? `Sending your location every ${PING_MS / 1000} seconds.` : 'You are offline. Riders who stay silent for 60 seconds are treated as offline by the server.'}{gpsError && ` ${gpsError}`}</p>
          </section>
        </div>

        <div className="stack">
          <section className="card pad">
            <h3>Offers</h3>
            {!online ? <Empty title="You are offline">Go online to receive orders from nearby restaurants.</Empty>
              : (offers.data || []).length === 0 ? <Empty title="No offers right now">Stay online. Offers appear when an order near you is ready.</Empty>
              : (offers.data || []).map((o) => {
                const left = Math.max(0, (deadlines.current.get(o.offer_id) ?? 0) - now);
                const r = restFor(o);
                return (
                  <article className="offer" key={o.offer_id}>
                    <header><strong>{r?.name || 'New order'}</strong>{o.batched && <Pill tone="leaf">On your route</Pill>}<span className="secs" aria-label={`${Math.ceil(left / 1000)} seconds left`}>{Math.ceil(left / 1000)}s</span></header>
                    <p className="muted">{o.distance_km.toFixed(1)} km to pickup · order {money(o.order_total)}</p>
                    <div className="bar"><i style={{ width: `${Math.min(100, (left / OFFER_MS) * 100)}%` }} /></div>
                    <div className="k-actions"><button className="btn btn-primary" disabled={busy === o.offer_id || left === 0} onClick={() => answer(o, true)}>Accept</button><button className="btn" disabled={busy === o.offer_id} onClick={() => answer(o, false)}>Decline</button></div>
                  </article>
                );
              })}
          </section>

          <section className="card pad">
            <h3>Your deliveries</h3>
            {list.length === 0 ? <p className="muted">Nothing assigned. Accepted orders appear here.</p> : list.map((o) => {
              const r = restById.get(o.restaurant_id);
              const dest = o.status === 'PICKED_UP' ? { lat: o.delivery.lat, lng: o.delivery.lng } : r;
              const km = pos && dest ? haversineKm(pos, dest) : null;
              return (
                <article className="job" key={o.id}>
                  <header><strong>{r?.name || 'Restaurant'}</strong><span className="muted tiny">#{shortId(o.id)}</span></header>
                  <p className="muted">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>
                  <p className="job-step">
                    {o.status === 'ACCEPTED' && 'Head to the restaurant. They are still preparing it.'}
                    {o.status === 'READY' && 'The food is ready. Collect it from the counter.'}
                    {o.status === 'PICKED_UP' && `Deliver to ${o.delivery.address || 'the pinned location'}.`}
                    {km != null && <span className="muted"> {km < 1 ? `${Math.round(km * 1000)} m away` : `${km.toFixed(1)} km away`}</span>}
                  </p>
                  {o.status === 'PICKED_UP'
                    ? <button className="btn btn-primary btn-block" disabled={busy === o.id} onClick={() => move(o, 'DELIVERED')}>Mark delivered</button>
                    : <button className="btn btn-primary btn-block" disabled={busy === o.id || o.status !== 'READY'} onClick={() => move(o, 'PICKED_UP')}>{o.status === 'READY' ? 'Picked up' : 'Waiting for the kitchen'}</button>}
                </article>
              );
            })}
          </section>
        </div>
      </div>
    </>
  );
}
