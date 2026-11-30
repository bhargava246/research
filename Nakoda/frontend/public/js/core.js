// Shared helpers for the dashboard.
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Backend origin, e.g. https://api.example.com (empty = same origin, proxied by the dev server). Set in /config.js */
export const API_BASE = (window.RATEORDER_CONFIG?.apiBase || '').replace(/\/$/, '');

export const store = {
  get token() { try { return localStorage.getItem('ro_token'); } catch { return null; } },
  set token(v) { try { v ? localStorage.setItem('ro_token', v) : localStorage.removeItem('ro_token'); } catch {} },
  user: null,
};

export async function api(path, { method = 'GET', body, raw } = {}) {
  const res = await fetch(API_BASE + '/api' + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(store.token ? { Authorization: `Bearer ${store.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) { if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText); return res; }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && store.token) { store.token = null; store.user = null; location.hash = '#/login'; location.reload(); }
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

export async function download(path, filename) {
  const res = await api(path, { raw: true });
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}

export function toast(msg, kind = '') {
  const el = Object.assign(document.createElement('div'), { className: `toast ${kind}`, textContent: msg });
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'bad' ? 6000 : 3500);
}

export function modal(html, onMount) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="ov"><div class="md" role="dialog" aria-modal="true">${html}</div></div>`;
  const close = () => { root.innerHTML = ''; };
  $('.ov', root).addEventListener('mousedown', (e) => { if (e.target.classList.contains('ov')) close(); });
  $$('[data-close]', root).forEach((b) => b.addEventListener('click', close));
  onMount?.($('.md', root), close);
  return close;
}

export function confirmBox(message, okLabel = 'Confirm', danger = false) {
  return new Promise((resolve) => {
    modal(`<p>${esc(message)}</p><div class="row" style="justify-content:flex-end"><button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" id="ok">${esc(okLabel)}</button></div>`, (el, close) => {
      $('#ok', el).addEventListener('click', () => { close(); resolve(true); });
      $$('[data-close]', el).forEach((b) => b.addEventListener('click', () => resolve(false)));
    });
  });
}

/** Event delegation: on(root, 'click', '[data-act]', (e, el) => ...) */
export function on(root, type, sel, fn) {
  root.addEventListener(type, (e) => { const el = e.target.closest(sel); if (el && root.contains(el)) fn(e, el); });
}

export const money = (n, cur = '₹') => `${cur}${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const dt = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-');
export const dOnly = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '-');
export const badge = (s, label) => `<span class="badge b-${esc(s)}">${esc(label ?? String(s).replace(/_/g, ' '))}</span>`;
export const STATUS = { pending: 'Pending confirmation', confirmed: 'Confirmed', dispatched: 'Dispatched', delivered: 'Delivered', cancelled: 'Cancelled' };
export const WA_STATUS = { not_linked: 'Not linked', waiting_qr: 'Waiting for QR', connecting: 'Connecting', connected: 'Connected', reconnecting: 'Reconnecting', disconnected: 'Disconnected', logged_out: 'Logged out', conflict: 'Conflict', error: 'Error' };

export function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [880, 1175].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.15, ctx.currentTime + i * 0.18); g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.18 + 0.16);
      o.start(ctx.currentTime + i * 0.18); o.stop(ctx.currentTime + i * 0.18 + 0.17);
    });
  } catch {}
}
