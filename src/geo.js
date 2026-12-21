const R = 6371;
const rad = (d) => (d * Math.PI) / 180;
export function haversineKm(lat1, lng1, lat2, lng2) {
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// In-memory uniform-grid spatial index (same idea as Redis GEO / geohash buckets).
// upsert/remove are O(1); a radius query only touches the cells that overlap the circle,
// so nearest-rider lookup cost depends on local density, not on total riders.
export class GeoIndex {
  constructor(cellDeg = 0.01) { this.cell = cellDeg; this.cells = new Map(); this.pos = new Map(); }
  key(lat, lng) { return `${Math.floor(lat / this.cell)}:${Math.floor(lng / this.cell)}`; }
  upsert(id, lat, lng) {
    const k = this.key(lat, lng), p = this.pos.get(id);
    if (p && p.k !== k) this.cells.get(p.k)?.delete(id);
    if (!p || p.k !== k) {
      let s = this.cells.get(k);
      if (!s) { s = new Set(); this.cells.set(k, s); }
      s.add(id);
    }
    this.pos.set(id, { k, lat, lng });
  }
  remove(id) {
    const p = this.pos.get(id);
    if (!p) return;
    const s = this.cells.get(p.k);
    s?.delete(id);
    if (s && s.size === 0) this.cells.delete(p.k);
    this.pos.delete(id);
  }
  get size() { return this.pos.size; }
  // returns [{id, km, lat, lng}] sorted by distance
  within(lat, lng, radiusKm) {
    const dLat = radiusKm / 111;
    const dLng = radiusKm / (111 * Math.max(0.05, Math.cos(rad(lat))));
    const r0 = Math.floor((lat - dLat) / this.cell), r1 = Math.floor((lat + dLat) / this.cell);
    const c0 = Math.floor((lng - dLng) / this.cell), c1 = Math.floor((lng + dLng) / this.cell);
    const out = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const s = this.cells.get(`${r}:${c}`);
      if (!s) continue;
      for (const id of s) {
        const p = this.pos.get(id);
        const km = haversineKm(lat, lng, p.lat, p.lng);
        if (km <= radiusKm) out.push({ id, km, lat: p.lat, lng: p.lng });
      }
    }
    return out.sort((a, b) => a.km - b.km);
  }
}

export function randomPointNear(lat, lng, radiusKm) {
  const ang = Math.random() * 2 * Math.PI, d = Math.sqrt(Math.random()) * radiusKm;
  return { lat: lat + (d * Math.cos(ang)) / 111, lng: lng + (d * Math.sin(ang)) / (111 * Math.cos(rad(lat))) };
}
