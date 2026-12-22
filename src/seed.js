// Demo data for first-time visitors (SEED_DEMO=true). Idempotent: only creates accounts that do not exist yet.
// Same accounts the web client's one-click demo buttons use, so they log in instead of re-registering.
import { hashPassword } from './auth.js';

export const DEMO_PASSWORD = 'tomato-demo-123';
const DEMO_USERS = [
  { role: 'customer', email: 'customer@demo.tomato.live', name: 'Demo Customer', lat: 12.9784, lng: 77.6008 },
  { role: 'rider', email: 'rider@demo.tomato.live', name: 'Demo Rider', lat: 12.9724, lng: 77.5951, capacity: 2 },
  { role: 'rider', email: 'rider2@demo.tomato.live', name: 'Demo Rider 2', lat: 12.9745, lng: 77.5995, capacity: 2 },
  { role: 'restaurant', email: 'nawabi@demo.tomato.live', name: 'Nawabi Biryani House', lat: 12.9738, lng: 77.5981 },
  { role: 'restaurant', email: 'udupi@demo.tomato.live', name: 'Udupi Tiffin Room', lat: 12.9689, lng: 77.5912 },
  { role: 'restaurant', email: 'tandoor@demo.tomato.live', name: 'Tandoor & Co.', lat: 12.9765, lng: 77.6024 },
  { role: 'restaurant', email: 'wok@demo.tomato.live', name: 'Wok Station', lat: 12.9702, lng: 77.5871 },
  { role: 'restaurant', email: 'napoli@demo.tomato.live', name: 'Slice of Napoli', lat: 12.9791, lng: 77.5958 },
  { role: 'restaurant', email: 'greenbowl@demo.tomato.live', name: 'Green Bowl Kitchen', lat: 12.9667, lng: 77.6001 },
];

export async function seedDemo({ auth, store, locations }) {
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  for (const d of DEMO_USERS) {
    if (store.get(`SELECT id FROM users WHERE email=?`, d.email)) continue;
    const u = auth.createUser({ ...d, passwordHash });
    if (u.role === 'rider') locations.ping(u.id, { lat: d.lat, lng: d.lng });
  }
}
