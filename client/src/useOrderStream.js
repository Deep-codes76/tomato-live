import { useEffect, useState } from 'react';
import { get } from './api.js';
import { getToken } from './session.js';

// Subscribes to GET /api/orders/:id/track (SSE). EventSource cannot send headers, so the token goes in the query string.
// Falls back to refetching the order on events that carry no payload we can use directly.
export function useOrderStream(orderId) {
  const [s, setS] = useState({ order: null, restaurant: null, rider: null, eta: null, live: false, error: null });

  useEffect(() => {
    if (!orderId) return undefined;
    setS({ order: null, restaurant: null, rider: null, eta: null, live: false, error: null });
    const es = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/track?access_token=${encodeURIComponent(getToken() || '')}`);
    const json = (e) => JSON.parse(e.data);
    const refetch = async () => {
      try {
        const o = await get(`/api/orders/${encodeURIComponent(orderId)}`);
        const { eta, rider, ...order } = o;
        setS((p) => ({ ...p, order, eta: eta ?? p.eta, rider: rider ?? p.rider }));
      } catch { /* the stream will bring the next update */ }
    };
    es.onopen = () => setS((p) => ({ ...p, live: true, error: null }));
    es.onerror = () => setS((p) => ({ ...p, live: false, error: es.readyState === EventSource.CLOSED ? 'closed' : p.error }));
    es.addEventListener('snapshot', (e) => { const d = json(e); setS((p) => ({ ...p, order: d.order, restaurant: d.restaurant, rider: d.rider, eta: d.eta, live: true })); });
    es.addEventListener('status', (e) => { const d = json(e); setS((p) => ({ ...p, order: d.order })); });
    es.addEventListener('eta', (e) => setS((p) => ({ ...p, eta: json(e) })));
    es.addEventListener('location', (e) => {
      const d = json(e);
      setS((p) => ({ ...p, eta: d.eta, rider: { ...(p.rider || {}), id: d.rider_id, lat: d.lat, lng: d.lng, updated_at: d.updated_at, online: true } }));
    });
    for (const t of ['payment', 'assigned', 'dispatch']) es.addEventListener(t, refetch);
    return () => es.close();
  }, [orderId]);

  return s;
}
