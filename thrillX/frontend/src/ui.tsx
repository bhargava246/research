import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError } from './api';

export const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(' ');

// ----- toast -----
const ToastCtx = createContext<(m: string, err?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ m: string; err?: boolean } | null>(null);
  const show = useCallback((m: string, err?: boolean) => { setT({ m, err }); setTimeout(() => setT(null), 3500); }, []);
  return <ToastCtx.Provider value={show}>{children}{t && <div className={cx('toast', t.err && 'err')} role="status">{t.m}</div>}</ToastCtx.Provider>;
}
export const errMsg = (e: unknown) => {
  if (e instanceof ApiError) { const d = e.details as any; const extra = Array.isArray(d) ? ' — ' + d.join('; ') : ''; return e.message + extra; }
  return (e as Error)?.message ?? 'Something went wrong';
};
/** run an async action with toast feedback + busy flag */
export function useAction() {
  const toast = useToast(); const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> => {
    setBusy(true);
    try { const r = await fn(); if (ok) toast(ok); return r; } catch (e) { toast(errMsg(e), true); } finally { setBusy(false); }
  }, [toast]);
  return { run, busy };
}

// ----- data hook -----
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState<string | null>(null); const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => { setLoading(true); try { setData(await fn()); setError(null); } catch (e) { setError(errMsg(e)); } finally { setLoading(false); } }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, loading, reload, setData };
}
export const Loading = () => <div className="muted" style={{ padding: 24, textAlign: 'center' }}>Loading…</div>;
export const ErrorBox = ({ msg }: { msg: string }) => <div className="alert error">{msg}</div>;
export function Async<T>({ s, children }: { s: ReturnType<typeof useLoad<T>>; children: (d: T) => ReactNode }) {
  if (s.loading && !s.data) return <Loading />; if (s.error && !s.data) return <ErrorBox msg={s.error} />; return <>{s.data && children(s.data)}</>;
}

// ----- primitives -----
export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  return <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div className="modal" role="dialog" aria-modal="true" aria-label={title} style={wide ? { maxWidth: 760 } : undefined}>
    <div className="row between mb"><h2>{title}</h2><button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button></div>{children}</div></div>;
}
export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => <div className="field"><label>{label}</label>{children}{hint && <div className="small muted" style={{ marginTop: 3 }}>{hint}</div>}</div>;
export const Badge = ({ tone, children }: { tone?: 'ok' | 'warn' | 'bad' | 'info' | 'brand'; children: ReactNode }) => <span className={cx('badge', tone)}>{children}</span>;
export const Stat = ({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) => <div className="card stat"><div className="l">{label}</div><div className="v">{value}</div>{sub && <div className="small muted">{sub}</div>}</div>;
export const Empty = ({ children }: { children: ReactNode }) => <div className="card muted" style={{ textAlign: 'center', padding: 28 }}>{children}</div>;
export function Tabs({ tabs, value, onChange }: { tabs: [string, string][]; value: string; onChange: (k: string) => void }) {
  return <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={value === k} className={cx(value === k && 'on')} onClick={() => onChange(k)}>{l}</button>)}</div>;
}
export function Confirm({ text, onYes, onNo, danger }: { text: string; onYes: () => void; onNo: () => void; danger?: boolean }) {
  return <Modal title="Are you sure?" onClose={onNo}><p>{text}</p><div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onNo}>Cancel</button><button className={cx('btn', danger ? 'danger' : 'primary')} onClick={onYes}>Confirm</button></div></Modal>;
}
export const stageTone = (s: string) => ({ new: 'info', engaged: 'brand', payment_pending: 'warn', booked: 'ok', lost: 'bad' } as Record<string, any>)[s];
export const statusTone = (s: string) => (['connected', 'confirmed', 'paid', 'verified', 'open', 'sent', 'delivered', 'read', 'complete'].includes(s) ? 'ok' : ['held', 'pending', 'partial', 'reconnecting', 'connecting', 'qr', 'draft', 'queued'].includes(s) ? 'warn' : ['cancelled', 'expired', 'rejected', 'failed', 'banned', 'logged_out', 'unpaid', 'missing', 'dead', 'blocked', 'duplicate'].includes(s) ? 'bad' : undefined) as any;
export const Status = ({ s }: { s: string }) => <Badge tone={statusTone(s)}>{s.replace(/_/g, ' ')}</Badge>;
