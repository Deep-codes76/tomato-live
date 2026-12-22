import { useMemo, useSyncExternalStore } from 'react';

// Accounts are shared by every tab (localStorage). Which one a tab uses is per tab (sessionStorage),
// so one browser can show customer, restaurant and rider side by side.
const ACCOUNTS = 'tomato.accounts';
const ROLE = 'tomato.role';
const listeners = new Set();
const emit = () => listeners.forEach((f) => f());
if (typeof window !== 'undefined') window.addEventListener('storage', emit);

const readAccounts = () => { try { return JSON.parse(localStorage.getItem(ACCOUNTS) || '{}'); } catch { return {}; } };
const snapshot = () => `${sessionStorage.getItem(ROLE) || ''}|${localStorage.getItem(ACCOUNTS) || ''}`;
const subscribe = (f) => { listeners.add(f); return () => listeners.delete(f); };

export const currentAccount = () => readAccounts()[sessionStorage.getItem(ROLE)] || null;
export const getToken = () => currentAccount()?.token ?? null;

export function signIn(account) {
  const all = readAccounts();
  all[account.role] = account;
  localStorage.setItem(ACCOUNTS, JSON.stringify(all));
  sessionStorage.setItem(ROLE, account.role);
  location.hash = '/';
  emit();
}
export function switchTo(role) {
  if (!readAccounts()[role]) return;
  sessionStorage.setItem(ROLE, role);
  location.hash = '/';
  emit();
}
export function signOut() {
  const role = sessionStorage.getItem(ROLE);
  const all = readAccounts();
  if (role) delete all[role];
  localStorage.setItem(ACCOUNTS, JSON.stringify(all));
  sessionStorage.removeItem(ROLE);
  location.hash = '/';
  emit();
}
export function useSession() {
  const snap = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => {
    const all = readAccounts();
    return { account: all[sessionStorage.getItem(ROLE)] || null, accounts: all };
  }, [snap]); // eslint-disable-line react-hooks/exhaustive-deps
}
