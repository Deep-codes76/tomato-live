import crypto from 'node:crypto';
export const id = (prefix) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
export const round2 = (n) => Math.round(n * 100) / 100;
export const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
export const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
export function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
