import { ObjectId } from 'mongodb';

export const now = () => new Date();
export const oid = (s: string | ObjectId): ObjectId => {
  if (s instanceof ObjectId) return s;
  if (!ObjectId.isValid(s)) throw new HttpError(400, 'Invalid id');
  return new ObjectId(s);
};
export const tryOid = (s: unknown): ObjectId | null =>
  typeof s === 'string' && ObjectId.isValid(s) ? new ObjectId(s) : null;

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) { super(message); }
}

/** Normalise to E.164-ish digits with country code (default India 91). Returns digits only. */
export function normalizePhone(raw: string, defaultCc = '91'): string {
  let d = String(raw).replace(/[^\d]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 10) d = defaultCc + d;
  if (d.length === 11 && d.startsWith('0')) d = defaultCc + d.slice(1);
  return d;
}
export const jidToPhone = (jid: string) => jid.split('@')[0].split(':')[0];
export const phoneToJid = (p: string) => `${p}@s.whatsapp.net`;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const rand = (a: number, b: number) => a + Math.random() * (b - a);
export const money = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
export const fmtDate = (d: Date | string) =>
  new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
export const istHour = (d = new Date()) => Number(d.toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })) % 24;

export function render(tpl: string, vars: Record<string, string | number | undefined>): string {
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String(vars[k] ?? ''));
}

export function pick<T extends object, K extends keyof T>(o: T, keys: K[]): Pick<T, K> {
  const r = {} as Pick<T, K>;
  for (const k of keys) if (k in o) r[k] = o[k];
  return r;
}

export const log = {
  info: (...a: unknown[]) => console.log(new Date().toISOString(), 'INFO', ...a),
  warn: (...a: unknown[]) => console.warn(new Date().toISOString(), 'WARN', ...a),
  error: (...a: unknown[]) => console.error(new Date().toISOString(), 'ERROR', ...a),
};
