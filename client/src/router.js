import { useEffect, useState } from 'react';

const read = () => (location.hash.replace(/^#/, '') || '/').split('?')[0];
export const navigate = (path) => { location.hash = path; };

export function usePath() {
  const [path, setPath] = useState(read);
  useEffect(() => {
    const f = () => { setPath(read()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return path;
}

// match('/orders/:id', '/orders/ord_1') -> { id: 'ord_1' } | null
export function match(pattern, path) {
  const a = pattern.split('/').filter(Boolean), b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}
