import crypto from 'node:crypto';
import { AppError, notFound } from './errors.js';
import { id } from './util.js';

export function signPayload(secret, rawBody, t = Math.floor(Date.now() / 1000)) {
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

export function verifySignature(secret, rawBody, header, toleranceSec, nowSec = Math.floor(Date.now() / 1000)) {
  if (!header || typeof header !== 'string') throw new AppError(401, 'INVALID_SIGNATURE', 'Missing X-Signature header');
  const parts = Object.fromEntries(header.split(',').map((kv) => { const i = kv.indexOf('='); return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()]; }));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1) throw new AppError(401, 'INVALID_SIGNATURE', 'Malformed X-Signature header');
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  const given = /^[0-9a-f]{64}$/i.test(parts.v1) ? Buffer.from(parts.v1, 'hex') : Buffer.alloc(0);
  // constant-time compare; signature is checked BEFORE the timestamp so forged requests learn nothing
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw new AppError(401, 'INVALID_SIGNATURE', 'Signature mismatch');
  if (Math.abs(nowSec - t) > toleranceSec) throw new AppError(400, 'TIMESTAMP_OUT_OF_TOLERANCE', 'Webhook timestamp outside tolerance (possible replay)');
}

export class PaymentService {
  constructor({ store, config, orders }) { Object.assign(this, { store, config, orders }); }

  // rawBody: string exactly as received; header: X-Signature
  handleWebhook(rawBody, header) {
    verifySignature(this.config.webhookSecret, rawBody, header, this.config.webhookToleranceSec);
    let ev;
    try { ev = JSON.parse(rawBody); } catch { throw new AppError(400, 'INVALID_JSON', 'Body is not valid JSON'); }
    if (!ev || typeof ev.id !== 'string' || typeof ev.type !== 'string') throw new AppError(400, 'VALIDATION_ERROR', 'Event needs string id and type');

    const result = this.store.tx(() => {
      if (this.store.get(`SELECT 1 x FROM payment_events WHERE event_id=?`, ev.id)) return { duplicate: true };
      if (ev.type !== 'payment.succeeded') {
        this.store.run(`INSERT INTO payment_events(event_id,order_id,amount,outcome,received_at) VALUES(?,?,?,?,?)`, ev.id, null, null, 'ignored', Date.now());
        return { ignored: true };
      }
      const orderId = ev.data?.order_id, amount = Number(ev.data?.amount);
      if (typeof orderId !== 'string' || !Number.isFinite(amount)) throw new AppError(400, 'VALIDATION_ERROR', 'data.order_id and numeric data.amount are required');
      const o = this.store.get(`SELECT * FROM orders WHERE id=?`, orderId);
      if (!o) throw notFound('Order');
      if (Math.abs(amount - o.total) > 0.005) throw new AppError(422, 'AMOUNT_MISMATCH', `Paid amount ${amount} does not match order total ${o.total}`);

      let outcome = 'applied';
      const now = Date.now();
      if (o.payment_status === 'PAID' || o.payment_status === 'REFUND_PENDING') outcome = 'already_paid';
      else if (o.status === 'CANCELLED') {
        this.store.run(`UPDATE orders SET payment_status='REFUND_PENDING', paid_at=?, updated_at=? WHERE id=?`, now, now, orderId);
        this.orders.addEvent(orderId, 'payment.after_cancel', { event_id: ev.id });
        outcome = 'refund_pending';
      } else {
        this.store.run(`UPDATE orders SET payment_status='PAID', paid_at=?, updated_at=? WHERE id=?`, now, now, orderId);
        this.orders.addEvent(orderId, 'payment.succeeded', { event_id: ev.id, amount });
      }
      this.store.run(`INSERT INTO payment_events(event_id,order_id,amount,outcome,received_at) VALUES(?,?,?,?,?)`, ev.id, orderId, amount, outcome, now);
      return { orderId, outcome };
    });

    if (result.outcome === 'applied') {
      // The order is only ACCEPTED after payment succeeded (restaurant accept is rejected with 402 until then).
      if (this.config.autoAcceptOnPayment) {
        try { this.orders.transition({ role: 'system' }, result.orderId, 'ACCEPTED'); } catch (e) { if (this.config.log) console.error('[auto-accept]', e.message); }
      }
      this.orders.bus.publish(result.orderId, 'payment', { payment_status: 'PAID' });
    }
    const order = result.orderId ? this.orders.row(result.orderId) : null;
    return { received: true, duplicate: !!result.duplicate, ignored: !!result.ignored, outcome: result.outcome ?? (result.duplicate ? 'duplicate' : 'ignored'),
      order_id: order?.id ?? ev.data?.order_id ?? null, status: order?.status ?? null, payment_status: order?.payment_status ?? null };
  }

  // "Mock payment provider": builds a signed payment.succeeded event and delivers it to our own webhook handler.
  mockCharge(orderId) {
    const o = this.orders.must(orderId);
    const body = JSON.stringify({ id: id('evt'), type: 'payment.succeeded', data: { order_id: o.id, amount: o.total } });
    return this.handleWebhook(body, signPayload(this.config.webhookSecret, body));
  }
}
