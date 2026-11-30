import { $, $$, esc, api, store, toast, beep, badge, WA_STATUS } from './core.js';
import * as P from './pages/tenant.js';
import * as P2 from './pages/whatsapp.js';
import * as A from './pages/admin.js';

const app = $('#app');
let cleanup = null, alertTimer = null, lastUnread = null, provider = null;

const TENANT_NAV = [['home', 'Home'], ['rates', 'Rates'], ['orders', 'Orders'], ['handoff', 'Chats'], ['customers', 'Customers'], ['products', 'Products'], ['whatsapp', 'WhatsApp'], ['messages', 'Messages'], ['settings', 'Settings', 'owner'], ['staff', 'Staff', 'owner']];
const ADMIN_NAV = [['tenants', 'Tenants'], ['sessions', 'Sessions'], ['health', 'Health'], ['audit', 'Audit']];
const PAGES = { home: P.home, rates: P.rates, orders: P.orders, customers: P.customers, products: P.products, messages: P.messages, settings: P.settings, staff: P.staff, whatsapp: P2.whatsapp, handoff: P2.handoff, simulator: P2.simulator, tenants: A.tenants, sessions: A.sessions, health: A.health, audit: A.audit };

function authScreen(admin = false) {
  app.innerHTML = `<div class="auth"><div class="brand">RateOrder Bot</div><p class="muted">${admin ? 'Platform admin console' : 'WhatsApp rate &amp; order platform'}</p>
    ${admin ? '' : '<div class="tabs"><button class="btn primary" id="t-login">Log in</button><button class="btn" id="t-signup">Sign up</button></div>'}
    <div class="card"><form id="f"></form></div>
    <p class="small muted mt">${admin ? '<a href="#/login">← Business login</a>' : '<a href="#/admin-login">Platform admin</a>'}</p></div>`;
  const form = $('#f');
  const login = () => { form.innerHTML = `<label>Email</label><input id="e" type="email" autocomplete="username" required><label>Password</label><input id="p" type="password" autocomplete="current-password" required><button class="btn primary mt" style="width:100%" type="submit">Log in</button>`; form.onsubmit = (ev) => submit(ev, admin ? '/auth/admin/login' : '/auth/login', () => ({ email: $('#e').value, password: $('#p').value })); };
  const signup = () => { form.innerHTML = `<label>Business name</label><input id="b" required><label>Your name</label><input id="n" required><label>WhatsApp / mobile number</label><input id="ph" inputmode="tel" placeholder="98xxxxxxxx" required><label>Email</label><input id="e" type="email" required><label>Password (8+)</label><input id="p" type="password" minlength="8" required><button class="btn primary mt" style="width:100%" type="submit">Create account</button>`; form.onsubmit = (ev) => submit(ev, '/auth/signup', () => ({ businessName: $('#b').value, name: $('#n').value, phone: $('#ph').value, email: $('#e').value, password: $('#p').value })); };
  async function submit(ev, path, body) {
    ev.preventDefault();
    const btn = $('button[type=submit]', form); btn.disabled = true;
    try { const r = await api(path, { method: 'POST', body: body() }); store.token = r.token; store.user = r.user; location.hash = r.user.role === 'admin' ? '#/tenants' : '#/home'; boot(); }
    catch (e) { toast(e.message, 'bad'); btn.disabled = false; }
  }
  login();
  $('#t-login')?.addEventListener('click', login); $('#t-signup')?.addEventListener('click', signup);
}

function parseHash() {
  const [path, query = ''] = location.hash.replace(/^#\//, '').split('?');
  const [page, id] = path.split('/');
  return { page: page || '', id, query };
}

function shell() {
  const u = store.user, admin = u.role === 'admin';
  const nav = (admin ? ADMIN_NAV : [...TENANT_NAV, ...(provider === 'mock' ? [['simulator', 'Simulator']] : [])]).filter((n) => !n[2] || n[2] === u.role);
  app.innerHTML = `<div class="top"><div class="title">${esc(admin ? 'Platform Admin' : u.tenant.name)}</div>
    ${admin ? '' : '<button class="bell" id="bell" aria-label="Alerts">🔔<span class="n" id="bn" style="display:none">0</span></button>'}
    <button id="out">Log out</button></div><div class="nav" id="nav">${nav.map(([k, l]) => `<a href="#/${k}" data-k="${k}">${l}</a>`).join('')}</div><main id="main"></main><div id="bl"></div>`;
  $('#out').addEventListener('click', () => { store.token = null; store.user = null; clearInterval(alertTimer); location.hash = '#/login'; boot(); });
  if (!admin) {
    $('#bell').addEventListener('click', async (e) => {
      e.stopPropagation();
      const box = $('#bl');
      if (box.innerHTML) { box.innerHTML = ''; return; }
      const r = await api('/alerts');
      box.innerHTML = `<div class="bellist">${r.items.length ? r.items.map((a) => `<div class="al ${a.read ? '' : 'unread'}"><b>${esc(a.title)}</b><div class="small muted">${esc(a.body || '')}</div><div class="small muted">${new Date(a.createdAt).toLocaleString('en-IN')}</div></div>`).join('') : '<div class="al muted">No alerts</div>'}</div>`;
      $$('.al', box).forEach((n, i) => r.items[i]?.link && n.addEventListener('click', () => { location.hash = r.items[i].link; box.innerHTML = ''; }));
      await api('/alerts/read', { method: 'POST' }); lastUnread = 0; $('#bn').style.display = 'none';
    });
    document.addEventListener('click', () => { const b = $('#bl'); if (b) b.innerHTML = ''; });
    pollAlerts(); clearInterval(alertTimer); alertTimer = setInterval(pollAlerts, 10000);
  }
}

async function pollAlerts() {
  try {
    const r = await api('/alerts?unread=1');
    const n = $('#bn'); if (!n) return;
    n.textContent = r.unread; n.style.display = r.unread ? '' : 'none';
    if (lastUnread !== null && r.unread > lastUnread) { beep(); toast(`🔔 ${r.items[0]?.title || 'New alert'}`, 'ok'); }
    lastUnread = r.unread;
  } catch {}
}

async function route() {
  if (!store.user) return;
  const { page, id, query } = parseHash();
  const admin = store.user.role === 'admin';
  const def = admin ? 'tenants' : 'home';
  const key = PAGES[page] && (admin ? ADMIN_NAV.some((n) => n[0] === page) : !ADMIN_NAV.some((n) => n[0] === page)) ? page : def;
  if (!PAGES[page] || key !== page) { location.hash = `#/${key}`; return; }
  if (['settings', 'staff'].includes(key) && store.user.role !== 'owner') { location.hash = '#/home'; return; }
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.k === key));
  const main = $('#main'); if (!main) return;
  try { cleanup?.(); } catch {}
  cleanup = null;
  main.innerHTML = '<p class="muted">Loading…</p>';
  try {
    const c = await PAGES[key](main, { id, query });
    cleanup = typeof c === 'function' ? c : null;
  } catch (e) { main.innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; }
}

async function boot() {
  const { page } = parseHash();
  if (!store.token) { authScreen(page === 'admin-login'); return; }
  try {
    if (!store.user) store.user = (await api('/auth/me')).user;
    if (store.user.role !== 'admin') { try { provider = (await api('/whatsapp/status')).provider; } catch {} }
  } catch { store.token = null; authScreen(); return; }
  shell();
  route();
}

window.addEventListener('hashchange', () => { if (!store.token) boot(); else route(); });
boot();
