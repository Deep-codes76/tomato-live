import { getToken, signOut } from './session.js';

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error?.code || 'ERROR';
    this.details = body?.error?.details;
    this.requestId = body?.error?.request_id;
  }
}

export async function api(method, path, { body, headers, token } = {}) {
  const t = token ?? getToken();
  const res = await fetch(path, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(t ? { authorization: `Bearer ${t}` } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  if (!res.ok) {
    if (res.status === 401 && t && !path.startsWith('/api/auth/')) signOut();
    throw new ApiError(res.status, json);
  }
  return json;
}
export const get = (path, o) => api('GET', path, o);
export const post = (path, body, o) => api('POST', path, { ...o, body: body ?? {} });

const FRIENDLY = {
  PAYMENT_REQUIRED: 'This order has not been paid yet.',
  INVALID_TRANSITION: 'That step is not available for this order right now.',
  CANCELLATION_NOT_ALLOWED: 'It is too late to cancel this order.',
  OFFER_EXPIRED: 'That offer has expired and moved to the next rider.',
  NO_RIDER_ASSIGNED: 'No rider has accepted this order yet.',
  RIDER_AT_CAPACITY: 'You are already carrying as many orders as you can.',
  INVALID_CREDENTIALS: 'Email or password is not right.',
  EMAIL_TAKEN: 'That email already has an account. Try signing in.',
  IDEMPOTENCY_KEY_REUSED: 'Your cart changed while ordering. Please try again.',
};
export const friendly = (e) => FRIENDLY[e?.code] || e?.message || 'Something went wrong. Please try again.';
