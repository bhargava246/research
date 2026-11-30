export const API = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:4000';

const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  del: (k: string) => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
export const staffSession = {
  get access() { return store.get('td_access'); }, get refresh() { return store.get('td_refresh'); },
  set(a: string, r: string) { store.set('td_access', a); store.set('td_refresh', r); },
  clear() { store.del('td_access'); store.del('td_refresh'); store.del('td_user'); },
};
export const travelerSession = {
  key: (t: string) => `td_trav_${t}`, get(t: string) { return store.get(this.key(t)); }, set(t: string, v: string) { store.set(this.key(t), v); }, clear(t: string) { store.del(this.key(t)); },
};

export class ApiError extends Error { constructor(public status: number, message: string, public details?: unknown) { super(message); } }

let refreshing: Promise<boolean> | null = null;
async function doRefresh(): Promise<boolean> {
  const rt = staffSession.refresh; if (!rt) return false;
  try {
    const r = await fetch(`${API}/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: rt }) });
    if (!r.ok) return false;
    const j = await r.json(); staffSession.set(j.accessToken, j.refreshToken); store.set('td_user', JSON.stringify(j.user)); return true;
  } catch { return false; }
}

type Opts = { method?: string; body?: unknown; form?: FormData; token?: string | null; scope?: 'staff' | { traveler: string } };

export async function request<T = any>(path: string, o: Opts = {}): Promise<T> {
  const traveler = typeof o.scope === 'object' ? o.scope.traveler : null;
  const call = async () => {
    const token = traveler ? travelerSession.get(traveler) : o.token !== undefined ? o.token : staffSession.access;
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    return fetch(`${API}${path}`, { method: o.method ?? (o.body !== undefined || o.form ? 'POST' : 'GET'), headers, body: o.form ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined) });
  };
  let res = await call();
  if (res.status === 401 && !traveler && !path.startsWith('/auth/')) {
    refreshing ??= doRefresh().finally(() => { refreshing = null; });
    if (await refreshing) res = await call(); else { staffSession.clear(); window.dispatchEvent(new Event('td-logout')); }
  }
  if (res.status === 401 && traveler) window.dispatchEvent(new CustomEvent('td-traveler-expired', { detail: traveler }));
  if (!res.ok) {
    let j: any = {}; try { j = await res.json(); } catch { /* not json */ }
    throw new ApiError(res.status, j.error ?? res.statusText, j.details);
  }
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('json') ? res.json() : res.text()) as Promise<T>;
}
export const api = {
  get: <T = any>(p: string) => request<T>(p),
  post: <T = any>(p: string, body: unknown = {}) => request<T>(p, { method: 'POST', body }),
  put: <T = any>(p: string, body: unknown = {}) => request<T>(p, { method: 'PUT', body }),
  del: <T = any>(p: string) => request<T>(p, { method: 'DELETE' }),
  upload: <T = any>(p: string, form: FormData) => request<T>(p, { method: 'POST', form }),
};
export const tapi = (token: string) => ({
  get: <T = any>(p: string) => request<T>(p, { scope: { traveler: token } }),
  post: <T = any>(p: string, body: unknown = {}) => request<T>(p, { method: 'POST', body, scope: { traveler: token } }),
  put: <T = any>(p: string, body: unknown = {}) => request<T>(p, { method: 'PUT', body, scope: { traveler: token } }),
  del: <T = any>(p: string) => request<T>(p, { method: 'DELETE', scope: { traveler: token } }),
  upload: <T = any>(p: string, form: FormData) => request<T>(p, { method: 'POST', form, scope: { traveler: token } }),
});

/** Download an authenticated CSV (fetch + blob, since <a href> cannot send the Authorization header). */
export async function downloadCsv(path: string, name: string) {
  const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${staffSession.access}` } });
  if (!res.ok) throw new ApiError(res.status, 'Download failed');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const inr = (n: number | undefined | null) => '₹' + Math.round(n ?? 0).toLocaleString('en-IN');
export const dt = (d?: string | Date | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const dtt = (d?: string | Date | null) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
export const ago = (d?: string | Date | null) => {
  if (!d) return '—'; const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)}m`; if (s < 86400) return `${Math.floor(s / 3600)}h`; return `${Math.floor(s / 86400)}d`;
};
export const toInputDate = (d?: string | Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');
