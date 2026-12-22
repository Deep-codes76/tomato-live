import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { STATUS, STEPS, fmtClock } from './lib.js';

const ICONS = {
  bag: <><path d="M6 8h12l-1 12H7L6 8z" /><path d="M9 8a3 3 0 016 0" /></>,
  pin: <><path d="M12 21s-7-6.2-7-11a7 7 0 0114 0c0 4.8-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  bike: <><circle cx="6" cy="17" r="3" /><circle cx="18" cy="17" r="3" /><path d="M6 17l3-7h5l4 7M9 10L8 7H6M14 10l-2 7" /></>,
  store: <path d="M4 9l1.5-5h13L20 9M4 9h16M4 9v11h16V9M9 20v-6h6v6" />,
  home: <path d="M4 11l8-7 8 7v9H4zM10 20v-6h4v6" />,
  chat: <path d="M4 5h16v11H9l-5 4V5z" />,
  send: <path d="M4 12l16-8-6 16-3-7-7-1z" />,
  logout: <path d="M9 4H5v16h4M15 8l4 4-4 4M19 12H9" />,
  down: <path d="M6 9l6 6 6-6" />,
  alert: <path d="M12 4l9 16H3L12 4zM12 10v4M12 17v.5" />,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0116 0" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  lock: <><rect x="5" y="11" width="14" height="9" rx="1.5" /><path d="M8 11V8a4 4 0 018 0v3" /></>,
};
export const Icon = ({ name, size = 18, className = '' }) => (
  <svg className={`icon ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>
);

export const Pill = ({ tone = 'slate', children }) => <span className={`pill pill-${tone}`}>{children}</span>;
export const StatusPill = ({ status }) => <Pill tone={STATUS[status]?.tone}>{STATUS[status]?.label ?? status}</Pill>;
export const Spinner = ({ label = 'Loading' }) => <div className="spinner" role="status" aria-label={label}><span /><span /><span /></div>;
export const Empty = ({ title, children }) => (<div className="empty"><strong>{title}</strong>{children && <p>{children}</p>}</div>);
export const LiveDot = ({ on, label }) => (<span className={`live ${on ? 'on' : ''}`}><i />{label ?? (on ? 'Live' : 'Reconnecting')}</span>);

// ---- toasts
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const seq = useRef(0);
  const push = useCallback((text, kind = 'info') => {
    const id = ++seq.current;
    setItems((l) => [...l.slice(-3), { id, text, kind }]);
    setTimeout(() => setItems((l) => l.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3800);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">{items.map((t) => <div key={t.id} className={`toast toast-${t.kind}`}>{t.text}</div>)}</div>
    </ToastCtx.Provider>
  );
}

export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const f = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <header><h3>{title}</h3><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button></header>
        {children}
      </div>
    </div>
  );
}

const STEP_LABEL = { PLACED: 'Order placed', ACCEPTED: 'Preparing', READY: 'Ready for pickup', PICKED_UP: 'On the way', DELIVERED: 'Delivered' };
const STEP_TS = { PLACED: 'created_at', ACCEPTED: 'accepted_at', READY: 'ready_at', PICKED_UP: 'picked_up_at', DELIVERED: 'delivered_at' };
export function Stepper({ order }) {
  const idx = STEPS.indexOf(order.status);
  return (
    <ol className="stepper">
      {STEPS.map((s, i) => {
        const at = s === 'PLACED' ? order.created_at : order.timestamps?.[STEP_TS[s]];
        const state = order.status === 'CANCELLED' ? (at ? 'done' : 'off') : i < idx ? 'done' : i === idx ? 'now' : 'off';
        return (
          <li key={s} className={state}>
            <span className="dot">{state === 'done' ? <Icon name="check" size={12} /> : null}</span>
            <span className="lbl">{STEP_LABEL[s]}</span>
            <span className="ts">{at ? fmtClock(at) : ''}</span>
          </li>
        );
      })}
    </ol>
  );
}
