import { config } from './config.js';

export const digits = (s) => String(s || '').replace(/\D/g, '');

/** Normalize to country-code-prefixed digits (e.g. 9876543210 -> 919876543210). */
export function normPhone(s, cc = config.countryCode) {
  let d = digits(s);
  if (d.length === 10) d = cc + d;
  return d;
}
export const samePhone = (a, b) => {
  const x = digits(a), y = digits(b);
  return !!x && !!y && x.slice(-10) === y.slice(-10);
};
export const jidFromPhone = (p) => `${normPhone(p)}@s.whatsapp.net`;
export const phoneFromJid = (jid) => String(jid || '').split('@')[0].split(':')[0];

const fmtParts = (date, tz, opts) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, ...opts }).formatToParts(date)
  .reduce((a, p) => ((a[p.type] = p.value), a), {});

/** YYYY-MM-DD in tenant timezone. */
export function todayStr(tz = 'Asia/Kolkata', date = new Date()) {
  const p = fmtParts(date, tz, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return `${p.year}-${p.month}-${p.day}`;
}
/** Minutes since local midnight in tenant timezone. */
export function minutesNow(tz = 'Asia/Kolkata', date = new Date()) {
  const p = fmtParts(date, tz, { hour: '2-digit', minute: '2-digit', hour12: false });
  return (Number(p.hour) % 24) * 60 + Number(p.minute);
}
export const hhmmToMin = (s) => { const [h, m] = String(s || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };

export function withinHours(settings, date = new Date()) {
  const tz = settings.timezone || 'Asia/Kolkata';
  const now = minutesNow(tz, date);
  const o = hhmmToMin(settings.workingHours?.open), c = hhmmToMin(settings.workingHours?.close);
  return o <= c ? now >= o && now < c : now >= o || now < c;
}

export const money = (n, cur = '₹') => `${cur}${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const fmtDate = (d, tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-IN', { timeZone: tz, day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(d));
export const fmtDateTime = (d, tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-IN', { timeZone: tz, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(d));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const rand = (a, b) => a + Math.random() * (b - a);

export function productLabel(p) {
  const seen = new Set();
  return [p.brand, p.item, p.variant].map((x) => (x || '').trim()).filter((x) => {
    const k = x.toLowerCase();
    if (!x || seen.has(k)) return false;
    seen.add(k);
    return true;
  }).join(' ') || p.category;
}

export const csvCell = (v) => {
  let s = v instanceof Date ? v.toISOString() : String(v ?? '');
  if (/^[=+\-@]/.test(s)) s = "'" + s; // CSV/Excel formula injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');

/** Instant of local midnight in the given timezone (DST edge cases ignored). */
export function startOfDay(tz = 'Asia/Kolkata', date = new Date()) {
  const p = fmtParts(date, tz, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const secs = (Number(p.hour) % 24) * 3600 + Number(p.minute) * 60 + Number(p.second);
  return new Date(date.getTime() - secs * 1000 - date.getMilliseconds());
}
export const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
