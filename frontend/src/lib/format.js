import { getCurrency, getCurrencyInfo } from './currency';

export function formatCurrency(amount, currency = getCurrency()) {
  const { symbol, locale } = getCurrencyInfo(currency);
  const value = Number(amount || 0).toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${symbol}${value}`;
}

export function formatSigned(amount, type, currency = getCurrency()) {
  return `${type === 'income' ? '+' : '-'}${formatCurrency(Math.abs(amount), currency)}`;
}

export function formatPercent(value) {
  return `${Math.round(value)}%`;
}

export function formatDate(date) {
  return date;
}

export function ordinal(day) {
  const suffix = ['th', 'st', 'nd', 'rd'][day % 10] || 'th';
  return `${day}${suffix}`;
}
