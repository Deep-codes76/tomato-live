import { useEffect, useMemo, useRef, useState } from 'react';
import { get, post, friendly } from '../api.js';
import { ago, fmtClock, money, shortId, usePoll, useNow } from '../lib.js';
import { Empty, Pill, Spinner, StatusPill, useToast } from '../ui.jsx';

const COLS = [
  { id: 'new', title: 'New', status: 'PLACED', hint: 'Waiting for you to accept' },
  { id: 'prep', title: 'Preparing', status: 'ACCEPTED', hint: 'On the stove' },
  { id: 'ready', title: 'Ready for pickup', status: 'READY', hint: 'A rider is being found' },
  { id: 'out', title: 'Out for delivery', status: 'PICKED_UP', hint: 'With the rider' },
];

function Card({ o, fresh, now, busy, onMove }) {
  const since = o.status === 'PLACED' ? o.created_at : o.timestamps.accepted_at && o.status === 'ACCEPTED' ? o.timestamps.accepted_at : o.status === 'READY' ? o.timestamps.ready_at : o.timestamps.picked_up_at || o.updated_at;
  const paid = o.payment_status === 'PAID';
  return (
    <article className={`kcard ${fresh ? 'fresh' : ''}`}>
      <header><strong>#{shortId(o.id)}</strong>{fresh && <Pill tone="tomato">New</Pill>}<span className="muted tiny">{ago(since, now)}</span></header>
      <ul className="k-items">{o.items.map((i, n) => <li key={n}><b>{i.quantity}×</b> {i.name}</li>)}</ul>
      <div className="k-meta"><strong>{money(o.total)}</strong>{o.status === 'PLACED' && (paid ? <Pill tone="leaf">Paid</Pill> : <Pill tone="saffron">Awaiting payment</Pill>)}</div>
      {o.status === 'PLACED' && (
        <div className="k-actions">
          <button className="btn btn-primary" disabled={!paid || busy} onClick={() => onMove(o, 'ACCEPTED')} title={paid ? '' : 'The customer has not paid yet'}>Accept</button>
          <button className="btn" disabled={busy} onClick={() => onMove(o, 'CANCELLED', 'Declined by restaurant')}>Decline</button>
        </div>
      )}
      {o.status === 'ACCEPTED' && (
        <div className="k-actions">
          <button className="btn btn-primary" disabled={busy} onClick={() => onMove(o, 'READY')}>Mark ready</button>
          <button className="btn btn-quiet" disabled={busy} onClick={() => onMove(o, 'CANCELLED', 'Cancelled by restaurant')}>Cancel</button>
        </div>
      )}
      {o.status === 'READY' && <p className="k-note">{o.rider_id ? 'A rider has accepted and is on the way to you. Hand the order over when they arrive.' : 'Finding the nearest free rider. Offers last 30 seconds each.'}</p>}
      {o.status === 'PICKED_UP' && <p className="k-note">Picked up {fmtClock(o.timestamps.picked_up_at)}.</p>}
    </article>
  );
}

export default function Restaurant({ account }) {
  const toast = useToast();
  const now = useNow(1000);
  const { data, loading, error } = usePoll(() => get('/api/orders?limit=100').then((r) => r.orders), 2500);
  const [patch, setPatch] = useState({});
  const [busy, setBusy] = useState(null);
  const [fresh, setFresh] = useState({});
  const seen = useRef(null);

  useEffect(() => { setPatch({}); }, [data]);
  useEffect(() => {
    if (!data) return;
    const ids = new Set(data.map((o) => o.id));
    if (seen.current) {
      const added = data.filter((o) => !seen.current.has(o.id) && o.status === 'PLACED');
      if (added.length) {
        toast(`${added.length === 1 ? 'New order' : `${added.length} new orders`} received`, 'ok');
        setFresh((f) => ({ ...f, ...Object.fromEntries(added.map((o) => [o.id, Date.now() + 12000])) }));
      }
    }
    seen.current = ids;
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const orders = useMemo(() => (data || []).map((o) => patch[o.id] || o), [data, patch]);
  const by = (s) => orders.filter((o) => o.status === s).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  const history = orders.filter((o) => o.status === 'DELIVERED' || o.status === 'CANCELLED').slice(0, 8);
  const earned = orders.filter((o) => o.status === 'DELIVERED').reduce((s, o) => s + o.total, 0);

  const move = async (o, status, reason) => {
    setBusy(o.id);
    try {
      const upd = await post(`/api/orders/${o.id}/status`, { status, ...(reason ? { reason } : {}) });
      setPatch((p) => ({ ...p, [o.id]: { ...o, ...upd } }));
    } catch (e) { toast(friendly(e), 'error'); }
    setBusy(null);
  };

  if (loading) return <Spinner />;
  return (
    <>
      <header className="dash-head">
        <div><p className="eyebrow">Kitchen</p><h1 className="h-page">{account.name || 'Your restaurant'}</h1></div>
        <dl className="kpis">
          <div><dt>Open orders</dt><dd>{COLS.reduce((n, c) => n + by(c.status).length, 0)}</dd></div>
          <div><dt>Delivered</dt><dd>{orders.filter((o) => o.status === 'DELIVERED').length}</dd></div>
          <div><dt>Sales delivered</dt><dd>{money(earned)}</dd></div>
        </dl>
      </header>
      {error && !data && <p className="form-error">{friendly(error)}</p>}
      <div className="board">
        {COLS.map((c) => {
          const list = by(c.status);
          return (
            <section key={c.id} className="col" aria-label={c.title}>
              <h2>{c.title}<span className="count">{list.length}</span></h2>
              {list.length === 0 && <p className="col-empty">{c.hint}</p>}
              {list.map((o) => <Card key={o.id} o={o} now={now} busy={busy === o.id} fresh={(fresh[o.id] || 0) > now} onMove={move} />)}
            </section>
          );
        })}
      </div>
      <section className="card pad history">
        <h3>Recent</h3>
        {history.length === 0 ? <p className="muted">Delivered and cancelled orders show up here.</p> : (
          <table className="tbl"><thead><tr><th>Order</th><th>Items</th><th>Total</th><th>Status</th></tr></thead>
            <tbody>{history.map((o) => <tr key={o.id}><td>#{shortId(o.id)}</td><td>{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</td><td>{money(o.total)}</td><td><StatusPill status={o.status} /></td></tr>)}</tbody></table>
        )}
      </section>
      {orders.length === 0 && <Empty title="No orders yet">Open the customer demo in another tab and place one.</Empty>}
    </>
  );
}
