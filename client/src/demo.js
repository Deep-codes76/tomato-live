import { api, post } from './api.js';
import { DEMO_RESTAURANTS } from './menus.js';

// Demo accounts are ordinary accounts created through /api/auth/register on whichever server serves this page.
const PASSWORD = 'tomato-demo-123';

async function ensure({ email, role, name, lat, lng, capacity }) {
  try {
    const r = await post('/api/auth/login', { email, password: PASSWORD });
    return { ...r, email, name };
  } catch (e) {
    if (e.code !== 'INVALID_CREDENTIALS') throw e;
    const r = await post('/api/auth/register', { email, password: PASSWORD, role, name, lat, lng, ...(capacity ? { capacity } : {}) });
    return { ...r, email, name };
  }
}

export const demoCustomer = () => ensure({ email: 'customer@demo.tomato.live', role: 'customer', name: 'Demo Customer', lat: 12.9784, lng: 77.6008 });
export const demoRider = () => ensure({ email: 'rider@demo.tomato.live', role: 'rider', name: 'Demo Rider', lat: 12.9724, lng: 77.5951, capacity: 2 });
export const demoRider2 = () => ensure({ email: 'rider2@demo.tomato.live', role: 'rider', name: 'Demo Rider 2', lat: 12.9745, lng: 77.5995, capacity: 2 });
export const demoRestaurant = (i = 0) => { const d = DEMO_RESTAURANTS[i]; return ensure({ email: d.email, role: 'restaurant', name: d.name, lat: d.lat, lng: d.lng }); };

// Registers every demo kitchen that does not exist yet. Runs in parallel; each one is a cheap login or register.
export async function seedKitchens() {
  await Promise.all(DEMO_RESTAURANTS.map((_, i) => demoRestaurant(i)));
}
