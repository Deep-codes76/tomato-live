import { useEffect, useRef, useState } from 'react';
import { signOut, switchTo, useSession } from './session.js';
import { usePath } from './router.js';
import { Icon, ToastProvider } from './ui.jsx';
import Landing from './pages/Landing.jsx';
import Customer from './pages/Customer.jsx';
import Restaurant from './pages/Restaurant.jsx';
import Rider from './pages/Rider.jsx';
import Admin from './pages/Admin.jsx';

const ROLE_LABEL = { customer: 'Customer', restaurant: 'Restaurant', rider: 'Rider', admin: 'Admin' };
const VIEW = { customer: Customer, restaurant: Restaurant, rider: Rider, admin: Admin };

export const Wordmark = () => (
  <a className="wordmark" href="#/" aria-label="Tomato Live home">
    <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="18" r="11" fill="#D63A2B" /><path d="M16 8c-1-3-4-4-6-3 2 0 3 1 4 3-3-1-5 0-6 2 3-1 5 0 8 0 3 0 5-1 8 0-1-2-3-3-6-2 1-2 2-3 4-3-2-1-5 0-6 3z" fill="#2E6B47" /></svg>
    <span>tomato</span><em>live</em>
  </a>
);

function AccountMenu({ account, accounts }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    const f = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', f);
    return () => document.removeEventListener('mousedown', f);
  }, []);
  const others = Object.values(accounts).filter((a) => a.role !== account.role);
  return (
    <div className="acct" ref={box}>
      <button className="acct-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="avatar">{(account.name || account.email || '?').slice(0, 1).toUpperCase()}</span>
        <span className="acct-name">{account.name || account.email}<small>{ROLE_LABEL[account.role]}</small></span>
        <Icon name="down" size={16} />
      </button>
      {open && (
        <div className="menu" role="menu">
          {others.length > 0 && <div className="menu-label">Switch in this tab</div>}
          {others.map((a) => (
            <button key={a.role} role="menuitem" onClick={() => { setOpen(false); switchTo(a.role); }}>
              <span className="avatar sm">{(a.name || a.email || '?').slice(0, 1).toUpperCase()}</span>{a.name || a.email}<small>{ROLE_LABEL[a.role]}</small>
            </button>
          ))}
          <button role="menuitem" className="danger" onClick={() => { setOpen(false); signOut(); }}><Icon name="logout" size={16} />Sign out</button>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const { account, accounts } = useSession();
  const path = usePath();
  const View = account ? VIEW[account.role] : null;
  return (
    <ToastProvider>
      <header className="topbar">
        <div className="wrap topbar-in">
          <Wordmark />
          {account && account.role === 'customer' && (
            <nav className="nav" aria-label="Main">
              <a href="#/" className={path === '/' || path.startsWith('/r/') ? 'on' : ''}>Restaurants</a>
              <a href="#/orders" className={path.startsWith('/orders') ? 'on' : ''}>My orders</a>
            </nav>
          )}
          <div className="grow" />
          {account && <AccountMenu account={account} accounts={accounts} />}
        </div>
      </header>
      <main className="wrap page">{View ? <View path={path} account={account} /> : <Landing />}</main>
    </ToastProvider>
  );
}
