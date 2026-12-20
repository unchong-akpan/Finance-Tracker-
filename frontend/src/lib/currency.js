import { useSyncExternalStore } from 'react';

/**
 * Display currency preference (NGN / USD). This is a formatting choice only —
 * amounts are stored exactly as the user entered them.
 *
 * The value lives in a tiny external store so `formatCurrency()` can stay a
 * plain function while `useCurrency()` re-renders components on a change.
 */
export const CURRENCIES = {
  NGN: { code: 'NGN', symbol: '₦', label: 'Nigerian Naira', locale: 'en-NG' },
  USD: { code: 'USD', symbol: '$', label: 'US Dollar', locale: 'en-US' },
};

export const DEFAULT_CURRENCY = 'USD';
const STORAGE_KEY = 'ft_currency';
const listeners = new Set();

function readStored() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value && CURRENCIES[value] ? value : DEFAULT_CURRENCY;
  } catch {
    return DEFAULT_CURRENCY;
  }
}

let current = typeof localStorage === 'undefined' ? DEFAULT_CURRENCY : readStored();

export function getCurrency() {
  return current;
}

export function getCurrencyInfo(code = current) {
  return CURRENCIES[code] || CURRENCIES[DEFAULT_CURRENCY];
}

export function setCurrency(code) {
  if (!CURRENCIES[code] || code === current) return;
  current = code;
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {
    // storage unavailable — the choice still applies for this session
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** React binding: `{ code, symbol, label, setCurrency }`, re-renders on change. */
export function useCurrency() {
  const code = useSyncExternalStore(subscribe, getCurrency, getCurrency);
  return { ...CURRENCIES[code], setCurrency };
}
