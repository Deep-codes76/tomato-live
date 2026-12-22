import { useEffect, useRef, useState } from 'react';

export const DEFAULT_CENTER = { lat: 12.9716, lng: 77.5946 };

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const inr2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const money = (n) => (n == null ? '' : Number.isInteger(n) ? inr.format(n) : inr2.format(n));

export function haversineKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180, R = 6371;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

export const fmtMinutes = (sec) => {
  if (sec == null) return '–';
  if (sec < 45) return 'Arriving';
  const m = Math.max(1, Math.round(sec / 60));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
export const fmtClock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '');
export const fmtDay = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export function ago(iso, now = Date.now()) {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

export const STATUS = {
  PLACED: { label: 'Placed', tone: 'slate' },
  ACCEPTED: { label: 'Preparing', tone: 'saffron' },
  READY: { label: 'Ready', tone: 'saffron' },
  PICKED_UP: { label: 'On the way', tone: 'leaf' },
  DELIVERED: { label: 'Delivered', tone: 'leaf' },
  CANCELLED: { label: 'Cancelled', tone: 'tomato' },
};
export const ACTIVE = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP'];
export const STEPS = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];

export const shortId = (id) => (id ? id.split('_').pop().slice(0, 6).toUpperCase() : '');

// Polls an async loader. Keeps the last good value while a refresh is in flight or fails.
export function usePoll(load, ms, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const ref = useRef(load);
  ref.current = load;
  useEffect(() => {
    let alive = true, timer;
    const tick = async () => {
      try { const data = await ref.current(); if (alive) setState({ data, error: null, loading: false }); }
      catch (error) { if (alive) setState((s) => ({ ...s, error, loading: false })); }
      if (alive) timer = setTimeout(tick, ms);
    };
    tick();
    return () => { alive = false; clearTimeout(timer); };
  }, [ms, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

// Re-renders every `ms` so countdowns and "x s ago" labels stay fresh.
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

export const loadJson = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
export const saveJson = (key, value) => localStorage.setItem(key, JSON.stringify(value));
