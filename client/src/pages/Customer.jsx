import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { get, post, friendly } from '../api.js';
import { match, navigate } from '../router.js';
import { DEFAULT_CENTER, STATUS, fmtDay, haversineKm, loadJson, money, saveJson, shortId, usePoll, uuid } from '../lib.js';
import { CUISINES, cuisineFor, groupMenu } from '../menus.js';
import MapView from '../MapView.jsx';
import { Empty, Icon, Modal, Spinner, StatusPill, useToast } from '../ui.jsx';
import Track from './Track.jsx';

const DELIVERY_KEY = 'tomato.delivery';
const CART_KEY = 'tomato.cart';
const Ctx = createContext(null);
const useShop = () => useContext(Ctx);
const emptyCart = { restaurantId: null, restaurantName: '', lines: [] };

const cartTotal = (c) => c.lines.reduce((s, l) => s + l.price * l.qty, 0);
const cartCount = (c) => c.lines.reduce((s, l) => s + l.qty, 0);

function Shop({ children }) {
  const [delivery, setDelivery] = useState(() => loadJson(DELIVERY_KEY, { lat: 12.9784, lng: 77.6008, address: '' }));
  const [cart, setCart] = useState(() => { try { return JSON.parse(sessionStorage.getItem(CART_KEY)) || emptyCart; } catch { return emptyCart; } });
  const [placeOpen, setPlaceOpen] = useState(false);
  const rest = usePoll(() => get('/api/restaurants').then((r) => r.restaurants), 30000);
  useEffect(() => sessionStorage.setItem(CART_KEY, JSON.stringify(cart)), [cart]);
  const saveDelivery = (d) => { setDelivery(d); saveJson(DELIVERY_KEY, d); };

  const setQty = (restaurant, item, qty) => setCart((c) => {
    const base = c.restaurantId === restaurant.id ? c : { restaurantId: restaurant.id, restaurantName: restaurant.name, lines: [] };
    const lines = base.lines.filter((l) => l.name !== item.name);
    if (qty > 0) lines.push({ name: item.name, price: item.price, qty, veg: item.veg });
    return lines.length ? { ...base, lines } : emptyCart;
  });
  const value = { delivery, saveDelivery, cart, setCart, setQty, restaurants: rest.data, restaurantsLoading: rest.loading, openPlace: () => setPlaceOpen(true) };
  return (
    <Ctx.Provider value={value}>
      {children}
      {placeOpen && <PlaceModal onClose={() => setPlaceOpen(false)} />}
    </Ctx.Provider>
  );
}

function PlaceModal({ onClose }) {
  const { delivery, saveDelivery } = useShop();
  const [d, setD] = useState(delivery);
  return (
    <Modal title="Where should we deliver?" onClose={onClose} wide>
      <div className="modal-body">
        <MapView height={300} onPick={(lat, lng) => setD((p) => ({ ...p, lat, lng }))} hint="Click the map to move the pin" markers={[{ id: 'drop', lat: d.lat, lng: d.lng, kind: 'drop', icon: 'home', label: 'Deliver here' }]} />
        <div className="field"><label htmlFor="addr">Flat, street or landmark</label><input id="addr" value={d.address || ''} maxLength={300} onChange={(e) => setD({ ...d, address: e.target.value })} placeholder="12, 3rd Cross, near the bakery" /></div>
      </div>
      <footer className="modal-foot"><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={() => { saveDelivery(d); onClose(); }}>Save location</button></footer>
    </Modal>
  );
}

const kmTo = (r, delivery) => haversineKm(delivery, r);
const etaRange = (km) => { const base = Math.round(14 + km * 3.5); return `${base}-${base + 10} min`; };

function Tile({ r, size = 'md' }) {
  const c = cuisineFor(r);
  return <div className={`tile tile-${size}`} style={{ background: c.tone, color: c.color }} aria-hidden="true"><span>{r.name.replace(/^The\s+/i, '').slice(0, 1)}</span><i /></div>;
}

function Home() {
  const { restaurants, restaurantsLoading, delivery, openPlace } = useShop();
  const [q, setQ] = useState('');
  const active = usePoll(() => get('/api/orders?status=PLACED,ACCEPTED,READY,PICKED_UP').then((r) => r.orders), 5000);
  const list = useMemo(() => (restaurants || []).map((r) => ({ ...r, km: kmTo(r, delivery) })).filter((r) => r.name?.toLowerCase().includes(q.trim().toLowerCase()) || cuisineFor(r).label.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => a.km - b.km), [restaurants, delivery, q]);
  const nameOf = (id) => restaurants?.find((r) => r.id === id)?.name ?? 'Restaurant';

  return (
    <>
      <section className="home-head">
        <div>
          <h1 className="h-page">What are you in the mood for?</h1>
          <button className="where" onClick={openPlace}><Icon name="pin" size={16} />Delivering to <strong>{delivery.address || 'your pinned location'}</strong><span className="link">Change</span></button>
        </div>
        <label className="search"><Icon name="search" size={18} /><span className="sr">Search restaurants</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search kitchens or cuisines" /></label>
      </section>

      {active.data?.length > 0 && (
        <section className="strip" aria-label="Orders in progress">
          {active.data.map((o) => (
            <a key={o.id} className="strip-item" href={`#/orders/${o.id}`}>
              <span><strong>{o.restaurant_name || nameOf(o.restaurant_id)}</strong> <StatusPill status={o.status} /></span>
              <span className="link">Track order</span>
            </a>
          ))}
        </section>
      )}

      {restaurantsLoading && <Spinner />}
      {!restaurantsLoading && list.length === 0 && (
        <Empty title={q ? 'Nothing matches that search' : 'No restaurants yet'}>{q ? 'Try a cuisine or a shorter name.' : 'Sign in as a restaurant, or use the demo on the sign-in page, to add kitchens.'}</Empty>
      )}
      <ul className="grid-rest">
        {list.map((r) => {
          const c = cuisineFor(r);
          return (
            <li key={r.id}>
              <a className="rest-card" href={`#/r/${r.id}`}>
                <Tile r={r} />
                <div className="rest-body">
                  <h3>{r.name}</h3>
                  <p className="muted">{c.label}</p>
                  <p className="meta"><span><Icon name="clock" size={14} />{etaRange(r.km)}</span><span><Icon name="pin" size={14} />{r.km < 1 ? `${Math.round(r.km * 1000)} m` : `${r.km.toFixed(1)} km`}</span></p>
                </div>
              </a>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function CartPanel({ onCheckout, compact }) {
  const { cart, setCart, setQty, restaurants } = useShop();
  const r = restaurants?.find((x) => x.id === cart.restaurantId);
  const total = cartTotal(cart);
  if (!cart.lines.length) return (<aside className="card cart"><h3>Your basket</h3><p className="muted">Nothing here yet. Add a dish to start an order.</p></aside>);
  return (
    <aside className="card cart">
      <h3>Your basket</h3>
      <p className="muted from">{cart.restaurantName}</p>
      <ul className="lines">
        {cart.lines.map((l) => (
          <li key={l.name}>
            <span className="l-name">{l.name}</span>
            <span className="qty"><button aria-label={`Remove one ${l.name}`} onClick={() => r && setQty(r, l, l.qty - 1)}><Icon name="minus" size={14} /></button><b>{l.qty}</b><button aria-label={`Add one ${l.name}`} onClick={() => r && setQty(r, l, l.qty + 1)}><Icon name="plus" size={14} /></button></span>
            <span className="l-price">{money(l.price * l.qty)}</span>
          </li>
        ))}
      </ul>
      <div className="total"><span>Total</span><strong>{money(total)}</strong></div>
      {!compact && <button className="btn btn-primary btn-block" onClick={onCheckout}>Go to checkout</button>}
      <button className="btn-quiet clear" onClick={() => setCart(emptyCart)}>Clear basket</button>
    </aside>
  );
}

function Menu({ id }) {
  const { restaurants, restaurantsLoading, cart, setQty, setCart, delivery } = useShop();
  const [swap, setSwap] = useState(null);
  const r = restaurants?.find((x) => x.id === id);
  if (restaurantsLoading && !r) return <Spinner />;
  if (!r) return <Empty title="We could not find that restaurant"><a href="#/">Back to restaurants</a></Empty>;
  const c = cuisineFor(r), km = kmTo(r, delivery);
  const qtyOf = (name) => (cart.restaurantId === r.id ? cart.lines.find((l) => l.name === name)?.qty ?? 0 : 0);
  const add = (it) => {
    if (cart.restaurantId && cart.restaurantId !== r.id && cart.lines.length) setSwap(it);
    else setQty(r, it, qtyOf(it.name) + 1);
  };
  return (
    <>
      <a className="back" href="#/">All restaurants</a>
      <header className="rest-head">
        <Tile r={r} size="lg" />
        <div><h1 className="h-page">{r.name}</h1><p className="muted">{c.label}</p><p className="meta"><span><Icon name="clock" size={14} />{etaRange(km)}</span><span><Icon name="pin" size={14} />{km.toFixed(1)} km from you</span></p></div>
      </header>
      <div className="two-col">
        <div>
          {groupMenu(c).map((g) => (
            <section key={g.section} className="menu-sec">
              <h2>{g.section}</h2>
              <ul>
                {g.items.map((it) => {
                  const n = qtyOf(it.name);
                  return (
                    <li key={it.name} className="dish">
                      <div className="dish-tx">
                        <span className={`veg ${it.veg ? 'v' : 'n'}`} title={it.veg ? 'Vegetarian' : 'Non-vegetarian'}><i /></span>
                        <h4>{it.name}</h4><p className="muted">{it.desc}</p><p className="price">{money(it.price)}</p>
                      </div>
                      {n === 0 ? <button className="btn btn-add" onClick={() => add(it)}>Add</button> : (
                        <span className="qty qty-lg"><button aria-label={`Remove one ${it.name}`} onClick={() => setQty(r, it, n - 1)}><Icon name="minus" size={16} /></button><b>{n}</b><button aria-label={`Add one ${it.name}`} onClick={() => setQty(r, it, n + 1)}><Icon name="plus" size={16} /></button></span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
        <div className="sticky"><CartPanel onCheckout={() => navigate('/checkout')} /></div>
      </div>
      {cartCount(cart) > 0 && <button className="cart-bar" onClick={() => navigate('/checkout')}><span>{cartCount(cart)} item{cartCount(cart) > 1 ? 's' : ''}</span><strong>View basket · {money(cartTotal(cart))}</strong></button>}
      {swap && (
        <Modal title="Start a new basket?" onClose={() => setSwap(null)}>
          <div className="modal-body"><p>Your basket has items from <strong>{cart.restaurantName}</strong>. Orders go to one restaurant at a time.</p></div>
          <footer className="modal-foot"><button className="btn" onClick={() => setSwap(null)}>Keep my basket</button><button className="btn btn-primary" onClick={() => { setCart(emptyCart); setQty(r, swap, 1); setSwap(null); }}>Start new basket</button></footer>
        </Modal>
      )}
    </>
  );
}

function Checkout() {
  const { cart, setCart, delivery, saveDelivery } = useShop();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const key = useRef(uuid());
  const sig = JSON.stringify([cart.lines, cart.restaurantId, delivery]);
  useEffect(() => { key.current = uuid(); }, [sig]);

  if (!cart.lines.length) return <Empty title="Your basket is empty"><a href="#/">Pick a restaurant</a></Empty>;

  const place = async () => {
    setBusy(true); setErr('');
    try {
      const order = await post('/api/orders', {
        restaurant_id: cart.restaurantId,
        items: cart.lines.map((l) => ({ name: l.name, quantity: l.qty, price: l.price })),
        delivery: { lat: delivery.lat, lng: delivery.lng, ...(delivery.address ? { address: delivery.address } : {}) },
      }, { headers: { 'Idempotency-Key': key.current } });
      setCart(emptyCart);
      toast('Order placed. Pay to send it to the kitchen.', 'ok');
      navigate(`/orders/${order.id}`);
    } catch (e) { setErr(friendly(e)); setBusy(false); }
  };

  return (
    <>
      <a className="back" href={`#/r/${cart.restaurantId}`}>Back to menu</a>
      <h1 className="h-page">Checkout</h1>
      <div className="two-col">
        <section className="card pad">
          <h3>Delivery location</h3>
          <p className="muted">Click the map to move the pin to where the rider should arrive.</p>
          <MapView height={280} onPick={(lat, lng) => saveDelivery({ ...delivery, lat, lng })} markers={[{ id: 'drop', lat: delivery.lat, lng: delivery.lng, kind: 'drop', icon: 'home', label: 'Deliver here' }]} />
          <div className="field"><label htmlFor="addr2">Flat, street or landmark</label><input id="addr2" value={delivery.address || ''} maxLength={300} onChange={(e) => saveDelivery({ ...delivery, address: e.target.value })} placeholder="12, 3rd Cross, near the bakery" /></div>
        </section>
        <div className="sticky">
          <CartPanel compact />
          <div className="card pad pay-note">
            <p>You pay on the next screen. This demo uses a mock payment provider, so no real money moves.</p>
            {err && <p className="form-error" role="alert">{err}</p>}
            <button className="btn btn-primary btn-block" disabled={busy} onClick={place}>{busy ? 'Placing order' : `Place order · ${money(cartTotal(cart))}`}</button>
          </div>
        </div>
      </div>
    </>
  );
}

function Orders() {
  const { restaurants } = useShop();
  const { data, loading } = usePoll(() => get('/api/orders?limit=50').then((r) => r.orders), 5000);
  if (loading) return <Spinner />;
  return (
    <>
      <h1 className="h-page">My orders</h1>
      {!data?.length ? <Empty title="No orders yet"><a href="#/">Find something to eat</a></Empty> : (
        <ul className="order-list">
          {data.map((o) => (
            <li key={o.id}>
              <a href={`#/orders/${o.id}`} className="order-row">
                <Tile r={restaurants?.find((x) => x.id === o.restaurant_id) || { id: o.restaurant_id, name: o.restaurant_name || '?' }} size="sm" />
                <div className="grow"><strong>{o.restaurant_name || 'Restaurant'}</strong><p className="muted">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p><p className="muted tiny">{fmtDay(o.created_at)} · #{shortId(o.id)}</p></div>
                <div className="right"><StatusPill status={o.status} /><strong>{money(o.total)}</strong></div>
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export default function Customer({ path }) {
  let m;
  let view = <Home />;
  if ((m = match('/r/:id', path))) view = <Menu id={m.id} />;
  else if (path === '/checkout') view = <Checkout />;
  else if (path === '/orders') view = <Orders />;
  else if ((m = match('/orders/:id', path))) view = <TrackWrap id={m.id} />;
  return <Shop>{view}</Shop>;
}

function TrackWrap({ id }) {
  const { restaurants } = useShop();
  return <Track id={id} restaurants={restaurants} />;
}
