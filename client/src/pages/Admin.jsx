import { get, friendly } from '../api.js';
import { fmtDay, money, shortId, usePoll } from '../lib.js';
import { Empty, Icon, Pill, Spinner, StatusPill } from '../ui.jsx';

const REASON = {
  PAYMENT_DELAY: 'Payment took long', RESTAURANT_PREP_DELAY: 'Restaurant prep', NO_RIDER_AVAILABLE: 'No rider available', RIDER_NOT_RESPONDING: 'Riders not responding',
  DISPATCH_DELAY: 'Assignment took long', RIDER_PICKUP_DELAY: 'Rider slow to pick up', TRANSIT_DELAY: 'Slow delivery leg', RIDER_OFFLINE: 'Rider went offline',
};
const STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];

export default function Admin() {
  const stats = usePoll(() => get('/api/admin/stats'), 3000);
  const inv = usePoll(() => get('/api/admin/invariants'), 4000);
  const delays = usePoll(() => get('/api/ops/delays?minutes=180'), 5000);
  const orders = usePoll(() => get('/api/orders?limit=30').then((r) => r.orders), 4000);
  if (stats.loading) return <Spinner />;
  if (stats.error && !stats.data) return <Empty title="Could not load ops data">{friendly(stats.error)}</Empty>;
  const s = stats.data, by = s.orders_by_status || {};
  const max = Math.max(1, ...STATUSES.map((k) => by[k] || 0));
  const dl = delays.data, reasons = Object.entries(dl?.by_primary_reason || {}).sort((a, b) => b[1] - a[1]);
  const okInv = inv.data?.ok;

  return (
    <>
      <header className="dash-head"><div><p className="eyebrow">Operations</p><h1 className="h-page">Live overview</h1></div>
        <Pill tone={okInv === false ? 'tomato' : 'leaf'}>{okInv === false ? 'Dispatch check failing' : 'Dispatch healthy'}</Pill></header>
      <dl className="kpis wide">
        <div><dt>Riders online</dt><dd>{s.riders_online}</dd></div>
        <div><dt>Jobs queued</dt><dd>{s.queue_depth}</dd></div>
        <div><dt>Customers watching</dt><dd>{s.sse_subscribers}</dd></div>
        <div><dt>Location pings</dt><dd>{s.pings_total.toLocaleString('en-IN')}</dd></div>
        <div><dt>Surge factor</dt><dd>{s.surge_factor}×</dd></div>
      </dl>
      <div className="two-col even">
        <section className="card pad">
          <h3>Orders by status</h3>
          <ul className="bars">{STATUSES.map((k) => (<li key={k}><span>{k === 'PICKED_UP' ? 'On the way' : k[0] + k.slice(1).toLowerCase()}</span><div><i style={{ width: `${((by[k] || 0) / max) * 100}%` }} className={`b-${k.toLowerCase()}`} /></div><b>{by[k] || 0}</b></li>))}</ul>
        </section>
        <section className="card pad">
          <h3>Assignment safety</h3>
          {inv.data ? (
            <ul className="checks">
              <Check ok={!inv.data.double_accepted_orders.length} text="No order has two riders" />
              <Check ok={!inv.data.over_capacity_riders.length} text="No rider is over capacity" />
              <Check ok={!inv.data.load_mismatch.length} text="Rider loads match their open orders" />
              <Check ok={!inv.data.assigned_without_accepted_offer.length} text="Every assignment has an accepted offer" />
            </ul>
          ) : <Spinner />}
        </section>
      </div>
      <section className="card pad">
        <div className="between"><h3>Why orders are late</h3><span className="muted tiny">Last {dl?.window_minutes ?? 180} min · {dl?.orders_examined ?? 0} orders checked · {dl?.late_orders ?? 0} late</span></div>
        {reasons.length === 0 ? <p className="muted">Nothing is running late.</p> : (
          <ul className="bars">{reasons.map(([k, n]) => <li key={k}><span>{REASON[k] || k}</span><div><i className="b-late" style={{ width: `${(n / reasons[0][1]) * 100}%` }} /></div><b>{n}</b></li>)}</ul>
        )}
        {dl?.orders?.length > 0 && (
          <table className="tbl"><thead><tr><th>Order</th><th>Status</th><th>Main reason</th><th>Detail</th></tr></thead>
            <tbody>{dl.orders.slice(0, 8).map((o) => <tr key={o.order_id}><td>#{shortId(o.order_id)}</td><td><StatusPill status={o.status} /></td><td>{REASON[o.primary_reason] || o.primary_reason}</td><td className="muted">{o.reasons[0]?.detail}</td></tr>)}</tbody></table>
        )}
      </section>
      <section className="card pad">
        <h3>Latest orders</h3>
        {!orders.data?.length ? <p className="muted">No orders yet.</p> : (
          <div className="scroll-x"><table className="tbl"><thead><tr><th>Order</th><th>Restaurant</th><th>Placed</th><th>Rider</th><th>Total</th><th>Payment</th><th>Status</th></tr></thead>
            <tbody>{orders.data.map((o) => <tr key={o.id}><td>#{shortId(o.id)}</td><td>{o.restaurant_name}</td><td>{fmtDay(o.created_at)}</td><td>{o.rider_id ? shortId(o.rider_id) : <span className="muted">none</span>}</td><td>{money(o.total)}</td><td>{o.payment_status.toLowerCase().replace('_', ' ')}</td><td><StatusPill status={o.status} /></td></tr>)}</tbody></table></div>
        )}
      </section>
    </>
  );
}

const Check = ({ ok, text }) => <li className={ok ? 'ok' : 'bad'}><Icon name={ok ? 'check' : 'alert'} size={16} />{text}</li>;
