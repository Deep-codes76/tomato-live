import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { DEFAULT_CENTER } from './lib.js';

const SVG = {
  store: '<path d="M4 9l1.5-5h13L20 9M4 9h16M4 9v11h16V9M9 20v-6h6v6"/>',
  home: '<path d="M4 11l8-7 8 7v9H4zM10 20v-6h4v6"/>',
  bike: '<circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="M6 17l3-7h5l4 7M9 10L8 7H6M14 10l-2 7"/>',
  me: '<circle cx="12" cy="12" r="3"/>',
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function iconFor(m) {
  const glyph = SVG[m.icon] || SVG.me;
  const html = `<span class="pin-body"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${glyph}</svg></span>${m.label ? `<span class="pin-label">${esc(m.label)}</span>` : ''}`;
  return L.divIcon({ className: `pin pin-${m.kind}`, html, iconSize: [0, 0] });
}

// markers: [{ id, lat, lng, kind: 'restaurant'|'drop'|'rider'|'pick', icon, label }]
// The view refits only when the set of marker ids changes, so a moving rider never yanks the map around.
export default function MapView({ markers, onPick, height = 340, className = '', hint }) {
  const el = useRef(null), map = useRef(null), layer = useRef(new Map()), fitKey = useRef(''), pickRef = useRef(onPick);
  pickRef.current = onPick;

  useEffect(() => {
    const m = L.map(el.current, { zoomControl: true, scrollWheelZoom: false, attributionControl: true }).setView([DEFAULT_CENTER.lat, DEFAULT_CENTER.lng], 13);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
      subdomains: 'abcd', maxZoom: 19, attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
    }).addTo(m);
    m.on('click', (e) => pickRef.current?.(e.latlng.lat, e.latlng.lng));
    m.on('focus', () => m.scrollWheelZoom.enable());
    m.on('blur', () => m.scrollWheelZoom.disable());
    map.current = m;
    const t = setTimeout(() => m.invalidateSize(), 60);
    return () => { clearTimeout(t); m.remove(); map.current = null; layer.current.clear(); fitKey.current = ''; };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const want = new Map(markers.filter((x) => x.lat != null && x.lng != null).map((x) => [x.id, x]));
    for (const [id, mk] of layer.current) if (!want.has(id)) { m.removeLayer(mk.marker); layer.current.delete(id); }
    for (const [id, d] of want) {
      const sig = `${d.kind}|${d.icon}|${d.label}`;
      const have = layer.current.get(id);
      if (!have) layer.current.set(id, { marker: L.marker([d.lat, d.lng], { icon: iconFor(d), interactive: false, keyboard: false }).addTo(m), sig });
      else {
        have.marker.setLatLng([d.lat, d.lng]);
        if (have.sig !== sig) { have.marker.setIcon(iconFor(d)); have.sig = sig; }
      }
    }
    const key = [...want.keys()].sort().join(',');
    if (key && key !== fitKey.current) {
      fitKey.current = key;
      const pts = [...want.values()].map((d) => [d.lat, d.lng]);
      if (pts.length === 1) m.setView(pts[0], Math.max(m.getZoom(), 15));
      else m.fitBounds(pts, { padding: [48, 48], maxZoom: 16 });
    }
  }, [markers]);

  return (
    <div className={`map-wrap ${className}`} style={{ height }}>
      <div ref={el} className="map" tabIndex={0} aria-label="Map" />
      {hint && <div className="map-hint">{hint}</div>}
    </div>
  );
}
