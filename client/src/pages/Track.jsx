import { useEffect, useRef, useState } from 'react';
import { friendly, post } from '../api.js';
import { fmtClock, fmtDay, fmtMinutes, ago, money, shortId, useNow } from '../lib.js';
import { useOrderStream } from '../useOrderStream.js';
import MapView from '../MapView.jsx';
import { Empty, Icon, LiveDot, Modal, Spinner, Stepper, StatusPill, useToast } from '../ui.jsx';

function headline(o, rider) {
  const unpaid = o.payment_status === 'PENDING' && o.status === 'PLACED';
  if (o.status === 'CANCELLED') return ['This order was cancelled', o.cancel_reason || (o.payment_status === 'REFUND_PENDING' ? 'Your payment will be refunded.' : '')];
  if (unpaid) return ['Complete your payment', 'The restaurant sees your order as soon as it is paid.'];
  switch (o.status) {
    case 'PLACED': return ['Waiting for the restaurant', 'They will confirm in a moment.'];
    case 'ACCEPTED': return ['The kitchen is preparing your food', 'We look for a rider as soon as it is ready.'];
    case 'READY': return rider ? ['Your rider is heading to the restaurant', 'They will pick up your food and bring it over.'] : ['Looking for a rider nearby', 'Riders get 30 seconds to accept each order.'];
    case 'PICKED_UP': return ['Your food is on the way', 'Your rider is moving towards you.'];
    case 'DELIVERED': return ['Delivered', 'Enjoy your meal.'];
    default: return [o.status, ''];
  }
}

function SupportChat({ orderId }) {
  const [msgs, setMsgs] = useState([{ from: 'bot', text: 'Ask about this order. I answer only from its live status, tracking and history.' }]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [msgs]);
  const ask = async (q) => {
    const question = q.trim();
    if (!question || busy) return;
    setMsgs((m) => [...m, { from: 'me', text: question }]);
    setText(''); setBusy(true);
    try {
      const r = await post('/api/support/ask', { question, order_id: orderId });
      setMsgs((m) => [...m, { from: 'bot', text: r.answer, sources: (r.grounded_on || []).map((g) => g.tool.replace(/_/g, ' ')) }]);
    } catch (e) { setMsgs((m) => [...m, { from: 'bot', text: friendly(e), error: true }]); }
    setBusy(false);
  };
  return (
    <section className="card chat" aria-label="Order support">
      <h3><Icon name="chat" size={18} />Need help with this order?</h3>
      <div className="chat-log" role="log">
        {msgs.map((m, i) => (
          <div key={i} className={`bubble ${m.from} ${m.error ? 'err' : ''}`}>
            <p>{m.text}</p>
            {m.sources?.length > 0 && <small>Checked: {[...new Set(m.sources)].join(', ')}</small>}
          </div>
        ))}
        {busy && <div className="bubble bot"><p className="typing"><i /><i /><i /></p></div>}
        <div ref={end} />
      </div>
      <div className="chips">
        <button onClick={() => ask('Where is my order?')} disabled={busy}>Where is my order?</button>
        <button onClick={() => ask('Why is it late?')} disabled={busy}>Why is it late?</button>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); ask(text); }} className="chat-form">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a question" maxLength={1000} aria-label="Your question" />
        <button className="btn btn-dark" disabled={busy || !text.trim()} aria-label="Send"><Icon name="send" size={16} /></button>
      </form>
    </section>
  );
}

export default function Track({ id, restaurants }) {
  const { order, restaurant, rider, eta, live, error } = useOrderStream(id);
  const now = useNow(1000);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  if (error === 'closed' && !order) return <Empty title="We could not open this order"><a href="#/orders">Back to my orders</a></Empty>;
  if (!order) return <Spinner label="Loading your order" />;

  const rName = restaurants?.find((r) => r.id === order.restaurant_id)?.name || 'Restaurant';
  const [title, sub] = headline(order, rider?.id && order.rider_id);
  const done = order.status === 'DELIVERED' || order.status === 'CANCELLED';
  const unpaid = order.payment_status === 'PENDING' && order.status === 'PLACED';
  const remaining = eta?.arrival_at ? Math.max(0, (new Date(eta.arrival_at).getTime() - now) / 1000) : eta?.seconds;
  const riderSeen = rider?.updated_at ? ago(rider.updated_at, now) : null;

  const pay = async () => {
    setBusy(true);
    try { await post('/api/payments/mock/pay', { order_id: id }); toast('Payment received', 'ok'); }
    catch (e) { toast(friendly(e), 'error'); }
    setBusy(false);
  };
  const cancel = async () => {
    setBusy(true);
    try { await post(`/api/orders/${id}/status`, { status: 'CANCELLED', reason: 'Cancelled by customer' }); toast('Order cancelled'); }
    catch (e) { toast(friendly(e), 'error'); }
    setConfirmCancel(false); setBusy(false);
  };

  const markers = [];
  if (restaurant?.lat != null) markers.push({ id: 'rest', lat: restaurant.lat, lng: restaurant.lng, kind: 'restaurant', icon: 'store', label: rName });
  markers.push({ id: 'drop', lat: order.delivery.lat, lng: order.delivery.lng, kind: 'drop', icon: 'home', label: 'You' });
  if (!done && rider?.lat != null) markers.push({ id: 'rider', lat: rider.lat, lng: rider.lng, kind: 'rider', icon: 'bike', label: 'Rider' });

  return (
    <>
      <a className="back" href="#/orders">My orders</a>
      <header className="track-head">
        <div>
          <p className="eyebrow">Order #{shortId(order.id)} · {rName}</p>
          <h1 className="h-page">{title}</h1>
          {sub && <p className="lead sm">{sub}</p>}
        </div>
        {!done && !unpaid && (
          <div className="eta-box" aria-live="polite">
            <span className="eta-k">{eta?.basis === 'live' ? 'Live estimate' : 'Estimate'}</span>
            <strong>{fmtMinutes(remaining)}</strong>
            {eta?.arrival_at && <span className="eta-t">by {fmtClock(eta.arrival_at)}</span>}
          </div>
        )}
      </header>

      {unpaid && (
        <section className="pay-card">
          <div><strong>Pay {money(order.total)} to confirm your order</strong><p>Mock payment provider. It signs a webhook to this server, the same way a real one would.</p></div>
          <button className="btn btn-primary" onClick={pay} disabled={busy}>{busy ? 'Paying' : `Pay ${money(order.total)}`}</button>
        </section>
      )}

      <div className="two-col track-cols">
        <div className="stack">
          <section className="card pad"><Stepper order={order} /></section>
          <section className="card map-card">
            <div className="map-top"><h3>Live map</h3><LiveDot on={live} label={done ? 'Finished' : undefined} /></div>
            <MapView height={380} markers={markers} />
            {order.rider_id && (
              <div className="rider-line">
                <span className="avatar"><Icon name="bike" size={16} /></span>
                <div><strong>Your rider</strong><p className="muted tiny">{rider?.online === false ? 'Not sending location right now' : riderSeen ? `Location updated ${riderSeen}` : 'Waiting for first location'}</p></div>
              </div>
            )}
          </section>
        </div>
        <div className="stack">
          <section className="card pad">
            <div className="between"><h3>Your order</h3><StatusPill status={order.status} /></div>
            <ul className="lines ro">{order.items.map((i, n) => <li key={n}><span>{i.quantity} × {i.name}</span><span>{money(i.quantity * i.price)}</span></li>)}</ul>
            <div className="total"><span>Total</span><strong>{money(order.total)}</strong></div>
            <p className="muted tiny">Placed {fmtDay(order.created_at)}{order.delivery.address ? ` · ${order.delivery.address}` : ''}</p>
            <p className="muted tiny">Payment: {({ PAID: 'paid', PENDING: 'waiting', REFUND_PENDING: 'refund pending', REFUNDED: 'refunded' })[order.payment_status] || order.payment_status.toLowerCase()}</p>
            {['PLACED', 'ACCEPTED'].includes(order.status) && <button className="btn btn-danger-quiet btn-block" onClick={() => setConfirmCancel(true)}>Cancel order</button>}
          </section>
          <SupportChat orderId={id} />
        </div>
      </div>

      {confirmCancel && (
        <Modal title="Cancel this order?" onClose={() => setConfirmCancel(false)}>
          <div className="modal-body"><p>{order.payment_status === 'PAID' ? 'You have paid for this order. A refund will be started.' : 'You have not paid yet, so nothing will be charged.'}</p></div>
          <footer className="modal-foot"><button className="btn" onClick={() => setConfirmCancel(false)}>Keep order</button><button className="btn btn-primary" onClick={cancel} disabled={busy}>Cancel order</button></footer>
        </Modal>
      )}
    </>
  );
}
