import { useState } from 'react';
import { post, friendly } from '../api.js';
import { signIn } from '../session.js';
import { demoCustomer, demoRestaurant, demoRider, seedKitchens } from '../demo.js';
import { DEFAULT_CENTER } from '../lib.js';
import MapView from '../MapView.jsx';
import { Icon, Spinner } from '../ui.jsx';

const ROLES = [
  { id: 'customer', label: 'Customer', note: 'Order food' },
  { id: 'restaurant', label: 'Restaurant', note: 'Run a kitchen' },
  { id: 'rider', label: 'Rider', note: 'Deliver orders' },
];

function DemoPanel() {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const go = async (key, make) => {
    setBusy(key); setError('');
    try { await seedKitchens(); signIn(await make()); }
    catch (e) { setError(friendly(e)); setBusy(null); }
  };
  const rows = [
    { key: 'c', icon: 'bag', title: 'Order as a customer', text: 'Browse six sample kitchens, place an order, pay, and follow the rider on the map.', make: demoCustomer },
    { key: 'r', icon: 'store', title: 'Run a restaurant', text: 'Nawabi Biryani House. Accept orders and mark them ready.', make: () => demoRestaurant(0) },
    { key: 'd', icon: 'bike', title: 'Ride as a courier', text: 'Go online, take an offer within 30 seconds, then pick up and deliver.', make: demoRider },
  ];
  return (
    <section className="demo" aria-labelledby="demo-h">
      <h2 id="demo-h">See it end to end</h2>
      <p className="muted">Open each role in its own browser tab and place one order. The accounts are created on this server the first time you click.</p>
      <ul>
        {rows.map((r) => (
          <li key={r.key}>
            <button className="demo-row" disabled={!!busy} onClick={() => go(r.key, r.make)}>
              <span className="demo-ic"><Icon name={r.icon} size={20} /></span>
              <span className="demo-tx"><strong>{r.title}</strong><span>{r.text}</span></span>
              {busy === r.key ? <Spinner /> : <span className="demo-go">Open</span>}
            </button>
          </li>
        ))}
      </ul>
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  );
}

function AuthCard() {
  const [mode, setMode] = useState('login');
  const [role, setRole] = useState('customer');
  const [f, setF] = useState({ name: '', email: '', password: '', capacity: 2 });
  const [pos, setPos] = useState(DEFAULT_CENTER);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));
  const needsPlace = mode === 'register' && (role === 'restaurant' || role === 'rider');

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const email = f.email.trim();
      if (mode === 'login') {
        const r = await post('/api/auth/login', { email, password: f.password });
        signIn({ ...r, email, name: email.split('@')[0] });
      } else {
        const body = { email, password: f.password, role, name: f.name.trim() || undefined, ...(needsPlace ? { lat: pos.lat, lng: pos.lng } : {}), ...(role === 'rider' ? { capacity: Number(f.capacity) || 2 } : {}) };
        const r = await post('/api/auth/register', body);
        signIn({ ...r, email, name: f.name.trim() || email.split('@')[0] });
      }
    } catch (err) {
      const first = err.details?.[0];
      setError(first ? `${first.path ? `${first.path}: ` : ''}${first.message}` : friendly(err));
      setBusy(false);
    }
  };

  return (
    <section className="card auth" aria-label="Account">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''} onClick={() => { setMode('login'); setError(''); }}>Sign in</button>
        <button role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'on' : ''} onClick={() => { setMode('register'); setError(''); }}>Create account</button>
      </div>
      <form onSubmit={submit} noValidate>
        {mode === 'register' && (
          <fieldset className="seg">
            <legend>I am a</legend>
            {ROLES.map((r) => (
              <label key={r.id} className={role === r.id ? 'on' : ''}>
                <input type="radio" name="role" value={r.id} checked={role === r.id} onChange={() => setRole(r.id)} />
                <strong>{r.label}</strong><span>{r.note}</span>
              </label>
            ))}
          </fieldset>
        )}
        {mode === 'register' && (
          <div className="field"><label htmlFor="name">{role === 'restaurant' ? 'Restaurant name' : 'Your name'}</label><input id="name" value={f.name} onChange={set('name')} autoComplete="name" maxLength={100} /></div>
        )}
        <div className="field"><label htmlFor="email">Email</label><input id="email" type="email" value={f.email} onChange={set('email')} autoComplete="email" required /></div>
        <div className="field"><label htmlFor="pw">Password</label><input id="pw" type="password" value={f.password} onChange={set('password')} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={mode === 'register' ? 8 : undefined} />{mode === 'register' && <small className="muted">At least 8 characters.</small>}</div>
        {role === 'rider' && mode === 'register' && (
          <div className="field narrow"><label htmlFor="cap">Orders you can carry at once</label><input id="cap" type="number" min="1" max="10" value={f.capacity} onChange={set('capacity')} /></div>
        )}
        {needsPlace && (
          <div className="field">
            <label>{role === 'restaurant' ? 'Where is your kitchen?' : 'Where do you start your shift?'}</label>
            <MapView height={190} onPick={(lat, lng) => setPos({ lat, lng })} hint="Click the map to place the pin" markers={[{ id: 'me', ...pos, kind: role === 'restaurant' ? 'restaurant' : 'rider', icon: role === 'restaurant' ? 'store' : 'bike' }]} />
          </div>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'One moment' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
        {mode === 'login' && <p className="muted tiny">Admin accounts are created by whoever runs the server.</p>}
      </form>
    </section>
  );
}

export default function Landing() {
  return (
    <div className="landing">
      <div className="landing-copy">
        <p className="eyebrow">Order dispatch and live tracking</p>
        <h1>Food from nearby kitchens, tracked to your door.</h1>
        <p className="lead">The nearest free rider is offered each order the moment it is ready. You watch them move, with an arrival time that keeps updating.</p>
        <DemoPanel />
      </div>
      <AuthCard />
    </div>
  );
}
