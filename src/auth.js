import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { AppError, unauthorized, forbidden, conflict } from './errors.js';
import { id } from './util.js';

const scrypt = (pw, salt) => new Promise((res, rej) => crypto.scrypt(pw, salt, 32, (e, k) => (e ? rej(e) : res(k))));
export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(pw, salt)).toString('hex')}`;
}
export async function verifyPassword(pw, stored) {
  if (!stored) return false;
  const [s, h] = stored.split(':');
  const k = await scrypt(pw, Buffer.from(s, 'hex'));
  const b = Buffer.from(h, 'hex');
  return b.length === k.length && crypto.timingSafeEqual(b, k);
}

export class AuthService {
  constructor(store, config) { this.store = store; this.config = config; }
  sign(user, expiresIn = '7d') {
    return jwt.sign({ role: user.role }, this.config.jwtSecret, { subject: user.id, expiresIn, algorithm: 'HS256' });
  }
  verify(token) {
    try {
      const p = jwt.verify(token, this.config.jwtSecret, { algorithms: ['HS256'] });
      return { id: p.sub, role: p.role };
    } catch { return null; }
  }
  createUser({ role, email = null, passwordHash = null, name = null, lat = null, lng = null, capacity = 2 }) {
    const u = { id: id({ customer: 'cus', restaurant: 'res', rider: 'rid', admin: 'adm' }[role]), role, email, name, lat, lng, capacity };
    this.store.run(
      `INSERT INTO users(id,role,email,password_hash,name,lat,lng,capacity,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
      u.id, role, email, passwordHash, name, lat, lng, role === 'rider' ? capacity : 0, Date.now());
    return u;
  }
  async seedAdmin() {
    const { adminEmail: e, adminPassword: p } = this.config;
    if (!e || !p) return;
    if (this.store.get(`SELECT id FROM users WHERE email=?`, e)) return;
    this.createUser({ role: 'admin', email: e, passwordHash: await hashPassword(p), name: 'Admin' });
  }
}

const coord = { lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) };
export const registerSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8).max(100),
  role: z.enum(['customer', 'restaurant', 'rider']),
  name: z.string().min(1).max(100).optional(),
  ...Object.fromEntries(Object.entries(coord).map(([k, v]) => [k, v.optional()])),
  capacity: z.number().int().min(1).max(10).optional(),
});
export const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });

export function authRoutes(router, { auth, store, validate, locations }) {
  router.post('/api/auth/register', validate(registerSchema), async (req, res) => {
    const b = req.body;
    if (store.get(`SELECT 1 x FROM users WHERE email=?`, b.email.toLowerCase())) throw conflict('EMAIL_TAKEN', 'Email already registered');
    const u = auth.createUser({ ...b, email: b.email.toLowerCase(), passwordHash: await hashPassword(b.password) });
    if (u.role === 'rider' && b.lat != null) locations.ping(u.id, { lat: b.lat, lng: b.lng });
    res.status(201).json({ id: u.id, role: u.role, token: auth.sign(u) });
  });
  router.post('/api/auth/login', validate(loginSchema), async (req, res) => {
    const u = store.get(`SELECT * FROM users WHERE email=?`, req.body.email.toLowerCase());
    if (!u || !(await verifyPassword(req.body.password, u.password_hash))) throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    res.json({ id: u.id, role: u.role, token: auth.sign(u) });
  });
}

// Soft auth: attaches req.auth when a valid token is present. SSE clients (EventSource) cannot set headers,
// so /track also accepts ?access_token=.
export function softAuth(auth) {
  return (req, _res, next) => {
    const h = req.headers.authorization || '';
    let token = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!token && req.path.endsWith('/track') && typeof req.query.access_token === 'string') token = req.query.access_token;
    req.auth = token ? auth.verify(token) : null;
    next();
  };
}
export const requireAuth = (...roles) => (req, _res, next) => {
  if (!req.auth) return next(unauthorized());
  if (roles.length && !roles.includes(req.auth.role)) return next(forbidden(`Requires role: ${roles.join(' or ')}`));
  next();
};
