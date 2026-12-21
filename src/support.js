import { forbidden, notFound } from './errors.js';
import { haversineKm } from './geo.js';

const MIN = 60_000;
const mins = (ms) => Math.round(ms / MIN * 10) / 10;

/**
 * Deterministic delay classifier (used by ops and by the support bot).
 * Splits an order's life into stages and flags every stage that breached its threshold.
 * Reasons: PAYMENT_DELAY, RESTAURANT_PREP_DELAY, NO_RIDER_AVAILABLE, RIDER_NOT_RESPONDING,
 *          DISPATCH_DELAY, RIDER_PICKUP_DELAY, TRANSIT_DELAY, RIDER_OFFLINE
 */
export function classifyDelay({ order: o, events, offers, restaurant, config, riderOnline = true, now = Date.now() }) {
  const t = config.delay, reasons = [], end = (v) => v ?? now;
  const stages = {};
  stages.payment_ms = end(o.paid_at ?? (o.status === 'CANCELLED' ? o.cancelled_at : null)) - o.created_at;
  if (o.accepted_at) stages.prep_ms = end(o.ready_at) - o.accepted_at;
  if (o.ready_at) stages.dispatch_ms = end(o.assigned_at) - o.ready_at;
  if (o.assigned_at) stages.pickup_ms = end(o.picked_up_at) - o.assigned_at;
  if (o.picked_up_at) stages.transit_ms = end(o.delivered_at) - o.picked_up_at;
  const active = !['DELIVERED', 'CANCELLED'].includes(o.status);

  if (o.status !== 'CANCELLED') {
    if (stages.payment_ms > t.paymentMs && (!o.paid_at || o.paid_at - o.created_at > t.paymentMs))
      reasons.push({ code: 'PAYMENT_DELAY', minutes: mins(stages.payment_ms), detail: o.paid_at ? 'Payment confirmation took long' : 'Payment still not confirmed' });
    if (stages.prep_ms > t.prepMs)
      reasons.push({ code: 'RESTAURANT_PREP_DELAY', minutes: mins(stages.prep_ms), detail: 'Restaurant took long to mark the food ready' });
    if (stages.dispatch_ms > t.dispatchMs) {
      const expired = offers.filter((f) => f.status === 'EXPIRED' || f.status === 'REJECTED').length;
      const noRider = events.some((e) => e.type === 'dispatch.no_rider');
      if (noRider && offers.length === 0) reasons.push({ code: 'NO_RIDER_AVAILABLE', minutes: mins(stages.dispatch_ms), detail: 'No rider was available near the restaurant' });
      else if (expired > 0) reasons.push({ code: 'RIDER_NOT_RESPONDING', minutes: mins(stages.dispatch_ms), detail: `${expired} rider offer(s) timed out or were declined before one accepted` });
      else reasons.push({ code: 'DISPATCH_DELAY', minutes: mins(stages.dispatch_ms), detail: 'Rider assignment took longer than expected' });
    }
    if (stages.pickup_ms > t.pickupMs)
      reasons.push({ code: 'RIDER_PICKUP_DELAY', minutes: mins(stages.pickup_ms), detail: 'Rider took long to reach/collect from the restaurant' });
    if (stages.transit_ms != null && restaurant) {
      const expected = (haversineKm(restaurant.lat, restaurant.lng, o.drop_lat, o.drop_lng) * config.detourFactor / config.avgSpeedKmh) * 3600_000;
      const limit = expected * t.transitSlack + 5 * MIN;
      if (stages.transit_ms > limit) reasons.push({ code: 'TRANSIT_DELAY', minutes: mins(stages.transit_ms), detail: `Delivery leg took ${mins(stages.transit_ms)} min vs ~${mins(expected)} min expected` });
    }
    if (active && o.rider_id && !riderOnline) reasons.push({ code: 'RIDER_OFFLINE', minutes: null, detail: 'Assigned rider has stopped sending location updates' });
  }
  reasons.sort((a, b) => (b.minutes ?? 0) - (a.minutes ?? 0));
  return { late: reasons.length > 0, primary_reason: reasons[0]?.code ?? null, reasons, stage_durations_minutes: Object.fromEntries(Object.entries(stages).map(([k, v]) => [k.replace('_ms', ''), mins(v)])) };
}

const TOOL_DEFS = [
  { name: 'get_order_status', description: 'Get the real, current status of an order: status, payment status, timestamps, whether a rider is assigned. Omit order_id to use the customer\'s most recent order.', input_schema: { type: 'object', properties: { order_id: { type: 'string' } } } },
  { name: 'get_live_tracking', description: 'Get the rider\'s last known position, whether the rider is online, and the current ETA for an order.', input_schema: { type: 'object', properties: { order_id: { type: 'string' } } } },
  { name: 'get_order_timeline', description: 'Get the chronological event log of an order (payment, accept, ready, offers, assignment, pickup...).', input_schema: { type: 'object', properties: { order_id: { type: 'string' } } } },
  { name: 'analyze_delay', description: 'Run the delay classifier on an order. Returns whether it is late, the primary reason code and per-stage durations.', input_schema: { type: 'object', properties: { order_id: { type: 'string' } } } },
];

export class SupportService {
  constructor({ store, config, orders, tracking, locations }) { Object.assign(this, { store, config, orders, tracking, locations }); }

  resolveOrder(actor, orderId) {
    let o;
    if (orderId) o = this.orders.row(orderId);
    else if (actor.role === 'customer') o = this.store.get(`SELECT * FROM orders WHERE customer_id=? ORDER BY created_at DESC LIMIT 1`, actor.id);
    if (!o) throw notFound('Order');
    if (!this.orders.canView(actor, o)) throw o.customer_id ? notFound('Order') : forbidden();
    return o;
  }
  classify(o, now = Date.now()) {
    const events = this.store.all(`SELECT type,data,ts FROM order_events WHERE order_id=? ORDER BY id`, o.id);
    const offers = this.store.all(`SELECT status FROM offers WHERE order_id=?`, o.id);
    const restaurant = this.store.get(`SELECT lat,lng FROM users WHERE id=?`, o.restaurant_id);
    return classifyDelay({ order: o, events, offers, restaurant, config: this.config, riderOnline: o.rider_id ? this.locations.isOnline(o.rider_id) : true, now });
  }

  // Tool implementations read live data; the model/rules may only talk about what these return.
  runTool(actor, name, input = {}) {
    const o = this.resolveOrder(actor, input.order_id);
    switch (name) {
      case 'get_order_status':
        return { order_id: o.id, status: o.status, payment_status: o.payment_status, total: o.total, rider_assigned: !!o.rider_id,
          created_at: new Date(o.created_at).toISOString(), updated_at: new Date(o.updated_at).toISOString(),
          cancel_reason: o.cancel_reason, timestamps: this.orders.toJSON(o).timestamps };
      case 'get_live_tracking': {
        const s = this.tracking.state(o.id);
        return { order_id: o.id, status: o.status, rider: s.rider, eta_seconds: s.eta.seconds, eta_basis: s.eta.basis, arrival_at: s.eta.arrival_at };
      }
      case 'get_order_timeline':
        return { order_id: o.id, events: this.store.all(`SELECT type,ts FROM order_events WHERE order_id=? ORDER BY id`, o.id).map((e) => ({ type: e.type, at: new Date(e.ts).toISOString() })) };
      case 'analyze_delay':
        return { order_id: o.id, status: o.status, ...this.classify(o) };
      default: throw new Error(`unknown tool ${name}`);
    }
  }

  async ask(actor, question, orderId) {
    const calls = [];
    const exec = (name, input) => {
      let out;
      try { out = this.runTool(actor, name, input); } catch (e) { out = { error: e.message }; }
      calls.push({ tool: name, input, output: out });
      return out;
    };
    let answer, mode = 'rules';
    if (this.config.anthropicApiKey) {
      try { answer = await this.askLLM(question, orderId, exec); mode = 'llm'; } catch (e) {
        if (this.config.log) console.error('[support llm failed, using rules]', e.message);
      }
    }
    if (!answer) answer = this.askRules(question, orderId, exec);
    const last = [...calls].reverse().find((c) => c.output?.order_id);
    return { answer, mode, order_id: last?.output.order_id ?? orderId ?? null, grounded_on: calls.map((c) => ({ tool: c.tool, input: c.input, output: c.output })) };
  }

  askRules(question, orderId, exec) {
    const q = question.toLowerCase();
    const wantsDelay = /(late|delay|why|slow|taking (so )?long|kyun|kyu|der|deri|abhi tak)/.test(q);
    const status = exec('get_order_status', { order_id: orderId });
    if (status.error) return `I couldn't find that order, so I can't tell you anything about it. (${status.error})`;
    const track = exec('get_live_tracking', { order_id: orderId });
    const id = status.order_id, eta = track.eta_seconds != null ? Math.max(1, Math.round(track.eta_seconds / 60)) : null;
    const where = {
      PLACED: status.payment_status === 'PAID' ? 'is placed and paid; waiting for the restaurant to accept' : 'is placed but payment has not been confirmed yet',
      ACCEPTED: 'has been accepted and the restaurant is preparing it',
      READY: status.rider_assigned ? 'is ready and a rider has been assigned to collect it' : 'is ready for pickup and we are assigning a rider',
      PICKED_UP: 'has been picked up and is on its way to you',
      DELIVERED: 'was delivered',
      CANCELLED: `was cancelled${status.cancel_reason ? ` (${status.cancel_reason})` : ''}`,
    }[status.status];
    let a = `Order ${id} ${where}.`;
    if (track.rider?.lat != null && ['READY', 'PICKED_UP'].includes(status.status) && status.rider_assigned)
      a += ` Your rider was last seen at ${track.rider.lat.toFixed(4)}, ${track.rider.lng.toFixed(4)} at ${track.rider.updated_at}${track.rider.online ? '' : ' (rider currently offline)'}.`;
    if (eta != null && !['DELIVERED', 'CANCELLED'].includes(status.status)) a += ` Estimated arrival: about ${eta} min (${track.eta_basis}).`;
    if (wantsDelay) {
      const d = exec('analyze_delay', { order_id: orderId });
      if (!d.late) a += ' I don\'t see any delay on this order so far; every stage is within its normal time.';
      else a += ` It is running late. Main reason: ${d.primary_reason}. ` + d.reasons.map((r) => r.detail + (r.minutes != null ? ` (${r.minutes} min)` : '')).join('; ') + '.';
    }
    return a;
  }

  async askLLM(question, orderId, exec) {
    const system = 'You are the Tomato customer support assistant. Answer ONLY from tool results. Never guess or invent an order status, ETA, rider location or reason. ' +
      'If the tools return an error or no data, say you could not find it. Always call a tool before answering about an order. Keep answers short and in the customer\'s language.' +
      (orderId ? ` The customer is asking about order ${orderId}.` : ' If no order id is given, tools default to the customer\'s latest order.');
    const messages = [{ role: 'user', content: question }];
    for (let i = 0; i < 6; i++) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': this.config.anthropicApiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: this.config.supportModel, max_tokens: 600, system, tools: TOOL_DEFS, messages }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!r.ok) throw new Error(`LLM HTTP ${r.status}`);
      const j = await r.json();
      messages.push({ role: 'assistant', content: j.content });
      const uses = j.content.filter((b) => b.type === 'tool_use');
      if (j.stop_reason !== 'tool_use' || uses.length === 0) {
        if (!messages.some((m) => m.role === 'user' && Array.isArray(m.content))) throw new Error('model answered without calling tools');
        return j.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      }
      messages.push({ role: 'user', content: uses.map((u) => ({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(exec(u.name, { ...u.input, ...(orderId && !u.input?.order_id ? { order_id: orderId } : {}) })) })) });
    }
    throw new Error('too many tool rounds');
  }

  // Ops view: classify recent orders and aggregate reasons.
  opsDelays(sinceMs) {
    const rows = this.store.all(`SELECT * FROM orders WHERE created_at >= ? AND status != 'CANCELLED' ORDER BY created_at DESC LIMIT 2000`, Date.now() - sinceMs);
    const counts = {}, late = [];
    for (const o of rows) {
      const c = this.classify(o);
      if (c.late) { counts[c.primary_reason] = (counts[c.primary_reason] || 0) + 1; late.push({ order_id: o.id, status: o.status, primary_reason: c.primary_reason, reasons: c.reasons }); }
    }
    return { window_minutes: Math.round(sinceMs / MIN), orders_examined: rows.length, late_orders: late.length, by_primary_reason: counts, orders: late.slice(0, 200) };
  }
}
