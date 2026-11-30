import { $, $$, esc, api, on, toast, modal, confirmBox, money, dt, dOnly, badge, STATUS, WA_STATUS, download, store } from '../core.js';

const isOwner = () => store.user.role === 'owner';

// ================= HOME =================
export async function home(el) {
  const s = await api('/summary');
  const cur = '₹';
  el.innerHTML = `
    <h1>Today <span class="muted small">${esc(s.date)}</span></h1>
    ${s.staleRates ? `<div class="notice">⚠️ ${s.staleRates} rate(s) not updated today. Customers will see "rate update ho raha hai". <a href="#/rates">Update rates →</a></div>` : ''}
    ${['logged_out', 'conflict', 'error'].includes(s.wa.status) ? `<div class="notice bad">WhatsApp is ${esc(WA_STATUS[s.wa.status])}. Customers are not getting replies. <a href="#/whatsapp">Fix →</a></div>` : ''}
    ${s.wa.status === 'not_linked' ? `<div class="notice info">WhatsApp is not linked yet. <a href="#/whatsapp">Scan the QR to go live →</a></div>` : ''}
    ${s.wa.botPaused ? `<div class="notice">Bot is paused - it is not replying to customers. <a href="#/whatsapp">Resume →</a></div>` : ''}
    <div class="grid g2 mb">
      <div class="card stat"><div class="v">${s.today.orders}</div><div class="l">Orders today</div></div>
      <div class="card stat"><div class="v">${money(s.today.value, cur)}</div><div class="l">Estimated value</div></div>
      <div class="card stat"><div class="v">${s.today.qty || 0}</div><div class="l">Total quantity</div></div>
      <div class="card stat"><a href="#/orders?status=pending" style="text-decoration:none;color:inherit"><div class="v">${s.pending}</div><div class="l">Awaiting your confirmation</div></a></div>
      <div class="card stat"><a href="#/handoff" style="text-decoration:none;color:inherit"><div class="v">${s.handoffs}</div><div class="l">Chats waiting for you</div></a></div>
      <div class="card stat"><div class="v"><span class="dot ${esc(s.wa.status)}"></span>${esc(WA_STATUS[s.wa.status])}</div><div class="l">${s.wa.phone ? '+' + esc(s.wa.phone) : 'WhatsApp'}</div></div>
    </div>
    <div class="card"><h2>Recent orders</h2>
      ${s.recent.length ? `<div class="tw"><table><tbody>${s.recent.map((o) => `<tr class="click" data-href="#/orders/${o._id}"><td>#${o.orderNo}</td><td>${esc(o.customerName || o.customerPhone)}</td><td class="right">${money(o.totalEstimate)}</td><td>${badge(o.status, STATUS[o.status])}</td><td class="muted small hide-sm">${dt(o.createdAt)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No orders yet.</p>'}
    </div>`;
  on(el, 'click', '[data-href]', (e, t) => { location.hash = t.dataset.href; });
}

// ================= RATES =================
export async function rates(el) {
  const { items, today } = await api('/products');
  const canEdit = isOwner() || store.user.tenant.settings.staffCanEditRates;
  const cats = [...new Set(items.map((p) => p.category))];
  const stale = items.filter((p) => !p.fresh).length;
  el.innerHTML = `
    <div class="row mb"><h1 class="grow" style="margin:0">Update Rates</h1>
      ${canEdit ? '<button class="btn primary" id="save">Save &amp; go live</button>' : ''}</div>
    ${!canEdit ? '<div class="notice">You can view rates but not edit them.</div>' : ''}
    <div class="notice ${stale ? '' : 'ok'}" id="state">${stale ? `${stale} rate(s) not confirmed today (highlighted). Saving stamps every row with today's date.` : 'All rates are confirmed for today ✔'}</div>
    ${items.length ? `<div class="card tw"><table>
      <thead><tr><th>Item</th><th>Unit</th><th class="right">Rate</th><th class="hide-sm">Last updated</th></tr></thead><tbody>
      ${cats.map((c) => `<tr class="cat"><td colspan="4">${esc(c)}</td></tr>${items.filter((p) => p.category === c).map((p) => `
        <tr class="${p.fresh ? '' : 'stale'}"><td>${esc(p.label)} <span class="muted small">(#${p.code})</span></td><td>${esc(p.unit)}</td>
        <td class="right"><input class="rate" type="number" inputmode="decimal" min="0" step="0.01" data-id="${p._id}" value="${p.rate ?? ''}" ${canEdit ? '' : 'disabled'} placeholder="-"></td>
        <td class="muted small hide-sm">${p.rateUpdatedAt ? `${dt(p.rateUpdatedAt)} · ${esc(p.rateUpdatedBy || '')}` : 'never'}</td></tr>`).join('')}`).join('')}
      </tbody></table></div>` : '<div class="card"><p>No products yet. <a href="#/products">Add products →</a></p></div>'}
    <div class="card mt"><h2>Recent changes</h2><div id="hist" class="muted">Loading…</div></div>`;
  const t0 = Date.now();
  $('#save', el)?.addEventListener('click', async (e) => {
    const rows = $$('input.rate', el).filter((i) => i.value !== '').map((i) => ({ productId: i.dataset.id, rate: Number(i.value) }));
    if (!rows.length) return toast('Enter at least one rate', 'bad');
    e.target.disabled = true;
    try { const r = await api('/rates', { method: 'PUT', body: { rates: rows } }); toast(`${r.updated} rates live for ${r.date} (took ${Math.round((Date.now() - t0) / 1000)}s)`, 'ok'); location.reload(); }
    catch (err) { toast(err.message, 'bad'); e.target.disabled = false; }
  });
  api('/rates/history?limit=15').then(({ items: h }) => {
    $('#hist', el).innerHTML = h.length ? `<div class="tw"><table><tbody>${h.map((x) => `<tr><td>${esc(x.productLabel)}</td><td class="right nowrap">${x.previousRate != null ? money(x.previousRate) + ' → ' : ''}<b>${money(x.rate)}</b></td><td class="muted small hide-sm">${dt(x.changedAt)} · ${esc(x.changedBy || '')}</td></tr>`).join('')}</tbody></table></div>` : 'No changes yet.';
  });
}

// ================= ORDERS =================
const NEXT = { pending: [['confirmed', 'Accept', 'primary'], ['cancelled', 'Reject', 'danger']], confirmed: [['dispatched', 'Mark dispatched', 'primary'], ['cancelled', 'Cancel', 'danger']], dispatched: [['delivered', 'Mark delivered', 'primary']], delivered: [], cancelled: [] };

export async function orders(el, { id, query }) {
  if (id) return orderDetail(el, id);
  const q = new URLSearchParams(query);
  el.innerHTML = `
    <div class="row mb"><h1 class="grow" style="margin:0">Orders</h1>${isOwner() ? '<button class="btn" id="exp">Export CSV</button>' : ''}</div>
    <div class="card mb"><div class="row">
      <select id="f-status" class="grow"><option value="">All statuses</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${q.get('status') === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <input id="f-from" type="date" class="grow" value="${esc(q.get('from') || '')}" title="From"><input id="f-to" type="date" class="grow" value="${esc(q.get('to') || '')}" title="To">
      <input id="f-prod" class="grow" placeholder="Product" value="${esc(q.get('product') || '')}"><input id="f-cust" class="grow" placeholder="Customer name/number" value="${esc(q.get('customer') || '')}">
      <button class="btn primary" id="go">Filter</button></div></div>
    <div class="card"><div id="list">Loading…</div></div>`;
  let page = 1;
  const params = () => {
    const p = new URLSearchParams({ page });
    for (const [k, id2] of [['status', 'f-status'], ['from', 'f-from'], ['to', 'f-to'], ['product', 'f-prod'], ['customer', 'f-cust']]) { const v = $('#' + id2, el).value; if (v) p.set(k, v); }
    return p;
  };
  const load = async () => {
    const r = await api('/orders?' + params());
    $('#list', el).innerHTML = r.items.length ? `<div class="tw"><table><thead><tr><th>#</th><th>Customer</th><th class="hide-sm">Items</th><th class="right">Total</th><th>Status</th><th class="hide-sm">Date</th></tr></thead><tbody>
      ${r.items.map((o) => `<tr class="click" data-href="#/orders/${o._id}"><td><b>#${o.orderNo}</b></td><td>${esc(o.customerName || '-')}<div class="muted small">${esc(o.customerPhone)}</div></td><td class="hide-sm small">${o.items.map((i) => `${esc(i.label)} × ${i.qty}`).join('<br>')}</td><td class="right nowrap">${money(o.totalEstimate)}</td><td>${badge(o.status, STATUS[o.status])}</td><td class="muted small hide-sm">${dt(o.createdAt)}</td></tr>`).join('')}</tbody></table></div>
      <div class="row mt"><button class="btn sm" id="prev" ${page <= 1 ? 'disabled' : ''}>← Prev</button><span class="muted small">Page ${r.page} · ${r.total} orders</span><button class="btn sm" id="next" ${page * r.limit >= r.total ? 'disabled' : ''}>Next →</button></div>` : '<p class="muted">No orders match.</p>';
    $('#prev', el)?.addEventListener('click', () => { page--; load(); });
    $('#next', el)?.addEventListener('click', () => { page++; load(); });
  };
  $('#go', el).addEventListener('click', () => { page = 1; load(); });
  $('#exp', el)?.addEventListener('click', () => download('/export/orders.csv', 'orders.csv').catch((e) => toast(e.message, 'bad')));
  on(el, 'click', '[data-href]', (e, t) => { location.hash = t.dataset.href; });
  await load();
}

async function orderDetail(el, id) {
  const o = await api('/orders/' + id);
  const perm = (st) => isOwner() || !['confirmed', 'cancelled'].includes(st) || store.user.tenant.settings.staffCanDecide;
  el.innerHTML = `
    <p><a href="#/orders">← Orders</a></p>
    <div class="card">
      <div class="row"><h1 class="grow" style="margin:0">Order #${o.orderNo}</h1>${badge(o.status, STATUS[o.status])}</div>
      <p class="muted small">${dt(o.createdAt)}</p>
      <div class="grid g3">
        <div><h3>Customer</h3>${esc(o.customerName || '-')}<br><a href="https://wa.me/${esc(o.customerPhone)}" target="_blank" rel="noopener">+${esc(o.customerPhone)}</a></div>
        <div><h3>Delivery address</h3>${esc(o.address || '-')}</div>
      </div>
      <h3 class="mt">Items <span class="muted small">(rate snapshot at time of order)</span></h3>
      <div class="tw"><table><thead><tr><th>Item</th><th class="right">Qty</th><th class="right">Rate</th><th class="right">Total</th></tr></thead><tbody>
      ${o.items.map((i) => `<tr><td>${esc(i.label)}</td><td class="right">${i.qty} ${esc(i.unit)}</td><td class="right">${money(i.rateSnapshot)} <span class="muted small">(${esc(i.rateDate)})</span></td><td class="right">${money(i.lineTotal)}</td></tr>`).join('')}
      <tr><td colspan="3" class="right"><b>Estimated total</b></td><td class="right"><b>${money(o.totalEstimate)}</b></td></tr></tbody></table></div>
      <div class="row mt" id="acts">${NEXT[o.status].filter(([st]) => perm(st)).map(([st, label, cls]) => `<button class="btn ${cls}" data-st="${st}">${label}</button>`).join('') || '<span class="muted">No further actions.</span>'}</div>
    </div>
    <div class="card mt"><h2>History</h2><div class="tw"><table><tbody>${o.history.map((h) => `<tr><td>${badge(h.status, STATUS[h.status])}</td><td>${esc(h.by)}</td><td class="muted small">${esc(h.source)}${h.reason ? ' · ' + esc(h.reason) : ''}</td><td class="muted small">${dt(h.at)}</td></tr>`).join('')}</tbody></table></div></div>`;
  on(el, 'click', '[data-st]', async (e, b) => {
    const st = b.dataset.st;
    let reason = '';
    if (st === 'cancelled') { reason = prompt('Reason (sent to the customer):', '') ?? null; if (reason === null) return; }
    b.disabled = true;
    try { await api(`/orders/${id}/status`, { method: 'POST', body: { status: st, reason } }); toast('Updated. Customer notified on WhatsApp.', 'ok'); orderDetail(el, id); }
    catch (err) { toast(err.message, 'bad'); b.disabled = false; }
  });
}

// ================= CUSTOMERS =================
export async function customers(el) {
  el.innerHTML = `<div class="row mb"><h1 class="grow" style="margin:0">Customers</h1>${isOwner() ? '<button class="btn" id="exp">Export CSV</button>' : ''}</div>
    <div class="card mb"><input id="q" placeholder="Search name or number"></div><div class="card"><div id="list"></div></div>`;
  const load = async () => {
    const r = await api('/customers?q=' + encodeURIComponent($('#q', el).value));
    $('#list', el).innerHTML = r.items.length ? `<div class="tw"><table><thead><tr><th>Name</th><th>Number</th><th class="right">Orders</th><th>Daily rate</th><th class="hide-sm">Last seen</th></tr></thead><tbody>${r.items.map((c) => `<tr><td>${esc(c.name || '-')}</td><td>+${esc(c.phone)}</td><td class="right">${c.orderCount}</td><td>${c.optedOut ? badge('cancelled', 'opted out') : c.optInDailyRate ? badge('ok', 'opted in') : '<span class="muted">-</span>'}</td><td class="muted small hide-sm">${dt(c.lastSeenAt)}</td></tr>`).join('')}</tbody></table></div><p class="muted small">${r.total} customers</p>` : '<p class="muted">No customers yet.</p>';
  };
  let t; $('#q', el).addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 300); });
  $('#exp', el)?.addEventListener('click', () => download('/export/customers.csv', 'customers.csv').catch((e) => toast(e.message, 'bad')));
  await load();
}

// ================= PRODUCTS =================
export async function products(el) {
  const { items } = await api('/products?all=1');
  const owner = isOwner();
  el.innerHTML = `<div class="row mb"><h1 class="grow" style="margin:0">Products</h1>${owner ? '<button class="btn primary" id="add">+ Add product</button>' : ''}</div>
    <div class="card tw">${items.length ? `<table><thead><tr><th>#</th><th>Category</th><th>Item</th><th>Unit</th><th class="right">Min qty</th><th>Status</th><th></th></tr></thead><tbody>
    ${items.map((p) => `<tr><td class="muted">${p.code}</td><td>${esc(p.category)}</td><td>${esc(p.label)}</td><td>${esc(p.unit)}</td><td class="right">${p.minQty}</td><td>${p.active ? badge('active', 'active') : badge('cancelled', 'disabled')}</td><td class="right nowrap">${owner ? `<button class="btn sm" data-edit="${p._id}">Edit</button> <button class="btn sm" data-toggle="${p._id}">${p.active ? 'Disable' : 'Enable'}</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p>No products yet. Add your first product to build the bot menu.</p>'}</div>
    <p class="muted small mt">Categories become the bot's main menu. Disabled products are hidden from customers but kept in order history.</p>`;
  const form = (p = {}) => `
    <h2>${p._id ? 'Edit' : 'Add'} product</h2>
    <label>Category *</label><input id="p-cat" value="${esc(p.category || '')}" list="cats" placeholder="e.g. Cement"><datalist id="cats">${[...new Set(items.map((x) => x.category))].map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
    <div class="row"><div class="grow"><label>Brand</label><input id="p-brand" value="${esc(p.brand || '')}" placeholder="UltraTech"></div><div class="grow"><label>Item</label><input id="p-item" value="${esc(p.item || '')}"></div><div class="grow"><label>Variant</label><input id="p-var" value="${esc(p.variant || '')}" placeholder="PPC / 10 mm"></div></div>
    <div class="row"><div class="grow"><label>Unit</label><input id="p-unit" value="${esc(p.unit || 'bag')}" list="units"><datalist id="units">${['bag', 'kg', 'ton', 'pack', 'bundle', 'piece'].map((u) => `<option value="${u}">`).join('')}</datalist></div>
    <div class="grow"><label>Minimum qty</label><input id="p-min" type="number" min="0.01" step="any" value="${p.minQty ?? 1}"></div>
    <div class="grow"><label>Sort order</label><input id="p-sort" type="number" value="${p.sortOrder ?? 0}"></div>
    ${p._id ? '' : '<div class="grow"><label>Rate (optional)</label><input id="p-rate" type="number" min="0" step="0.01"></div>'}</div>
    <div class="row mt" style="justify-content:flex-end"><button class="btn" data-close>Cancel</button><button class="btn primary" id="p-save">Save</button></div>`;
  const open = (p) => modal(form(p), (m, close) => $('#p-save', m).addEventListener('click', async () => {
    const body = { category: $('#p-cat', m).value.trim(), brand: $('#p-brand', m).value.trim(), item: $('#p-item', m).value.trim(), variant: $('#p-var', m).value.trim(), unit: $('#p-unit', m).value.trim() || 'piece', minQty: Number($('#p-min', m).value) || 1, sortOrder: Number($('#p-sort', m).value) || 0 };
    const rate = $('#p-rate', m)?.value; if (rate) body.rate = Number(rate);
    if (!body.category) return toast('Category is required', 'bad');
    try { await api(p._id ? `/products/${p._id}` : '/products', { method: p._id ? 'PUT' : 'POST', body }); close(); products(el); } catch (e) { toast(e.message, 'bad'); }
  }));
  $('#add', el)?.addEventListener('click', () => open({}));
  on(el, 'click', '[data-edit]', (e, b) => open(items.find((x) => x._id === b.dataset.edit)));
  on(el, 'click', '[data-toggle]', async (e, b) => {
    const p = items.find((x) => x._id === b.dataset.toggle);
    try { if (p.active) await api(`/products/${p._id}`, { method: 'DELETE' }); else await api(`/products/${p._id}`, { method: 'PUT', body: { active: true } }); products(el); } catch (err) { toast(err.message, 'bad'); }
  });
}

// ================= MESSAGES =================
export async function messages(el) {
  el.innerHTML = `<h1>Message log</h1><div class="card mb"><div class="row"><input id="q" class="grow" placeholder="Search number or text"><input id="from" type="date" class="grow"><input id="to" type="date" class="grow"><button class="btn primary" id="go">Search</button></div></div><div class="card"><div id="list"></div></div>`;
  let page = 1;
  const load = async () => {
    const p = new URLSearchParams({ page }); for (const k of ['q', 'from', 'to']) { const v = $('#' + k, el).value; if (v) p.set(k, v); }
    const r = await api('/messages?' + p);
    $('#list', el).innerHTML = r.items.length ? `<div class="tw"><table><thead><tr><th></th><th>Number</th><th>Message</th><th>Status</th><th>Time</th></tr></thead><tbody>${r.items.map((m) => `<tr><td>${m.direction === 'in' ? '⬇️' : '⬆️'}</td><td class="nowrap">+${esc(m.phone)}</td><td style="white-space:pre-wrap;word-break:break-word;max-width:420px">${esc(m.body)}${m.type !== 'text' ? ` <span class="muted">[${esc(m.type)}]</span>` : ''}</td><td>${badge(m.status === 'failed' ? 'error' : m.status === 'read' || m.status === 'delivered' ? 'ok' : 'info', m.status)}<div class="muted small">${esc(m.kind)}</div></td><td class="muted small nowrap">${dt(m.createdAt)}</td></tr>`).join('')}</tbody></table></div>
      <div class="row mt"><button class="btn sm" id="prev" ${page <= 1 ? 'disabled' : ''}>← Prev</button><span class="muted small">Page ${r.page} · ${r.total} messages</span><button class="btn sm" id="next" ${page * r.limit >= r.total ? 'disabled' : ''}>Next →</button></div>` : '<p class="muted">No messages.</p>';
    $('#prev', el)?.addEventListener('click', () => { page--; load(); }); $('#next', el)?.addEventListener('click', () => { page++; load(); });
  };
  $('#go', el).addEventListener('click', () => { page = 1; load(); });
  await load();
}

// ================= SETTINGS =================
export async function settings(el) {
  const s = await api('/settings');
  const chk = (id, label, v) => `<label class="check"><input type="checkbox" id="${id}" ${v ? 'checked' : ''}>${label}</label>`;
  el.innerHTML = `<h1>Settings</h1><div class="card"><form id="f">
    <h2>Shop</h2>
    <label>Shop name</label><input id="name" value="${esc(s.name)}">
    <div class="row"><div class="grow"><label>Contact number (shown to customers)</label><input id="contactNumber" value="${esc(s.contactNumber)}"></div><div class="grow"><label>Google Maps link</label><input id="mapsLink" value="${esc(s.mapsLink)}"></div></div>
    <label>Address</label><textarea id="address">${esc(s.address)}</textarea>
    <div class="row"><div class="grow"><label>Opens</label><input id="open" type="time" value="${esc(s.workingHours.open)}"></div><div class="grow"><label>Closes</label><input id="close" type="time" value="${esc(s.workingHours.close)}"></div><div class="grow"><label>Timezone</label><input id="timezone" value="${esc(s.timezone)}"></div></div>
    <h2 class="mt">Rates &amp; messages</h2>
    <div class="row"><div class="grow"><label>Tax note on rates</label><input id="taxNote" value="${esc(s.taxNote)}"></div><div class="grow"><label>Currency symbol</label><input id="currency" value="${esc(s.currency)}"></div></div>
    <label>Greeting text (use {shop} for the shop name; menu is added automatically)</label><textarea id="greeting" placeholder="Namaste! {shop} mein aapka swagat hai. Aapko kya chahiye?">${esc(s.greeting)}</textarea>
    ${chk('askDailyRateOptIn', 'Ask customers after their first order if they want the daily rate', s.askDailyRateOptIn)}
    <h2 class="mt">Owner notifications</h2>
    <label>Owner WhatsApp numbers (comma separated, with country code) - get order alerts and can send commands</label><input id="ownerNumbers" value="${esc((s.ownerNumbers || []).join(', '))}">
    <label>Backup alert email</label><input id="alertEmail" type="email" value="${esc(s.alertEmail)}" placeholder="defaults to your login email">
    <div class="row"><div class="grow"><label>After-hours order alerts</label><select id="afterHoursMode"><option value="immediate" ${s.afterHoursMode === 'immediate' ? 'selected' : ''}>Immediately</option><option value="morning" ${s.afterHoursMode === 'morning' ? 'selected' : ''}>At morning time</option></select></div><div class="grow"><label>Morning time</label><input id="morningTime" type="time" value="${esc(s.morningTime)}"></div></div>
    <h2 class="mt">Bot behaviour</h2>
    <div class="row"><div class="grow"><label>Reset unfinished order after (minutes)</label><input id="sessionTimeoutMin" type="number" value="${s.sessionTimeoutMin}"></div><div class="grow"><label>Human handoff timeout (hours)</label><input id="handoffTimeoutHours" type="number" step="0.5" value="${s.handoffTimeoutHours}"></div></div>
    <div class="row"><div class="grow"><label>Max messages per hour</label><input id="maxPerHour" type="number" value="${s.maxPerHour}"></div><div class="grow"><label>Max messages per day</label><input id="maxPerDay" type="number" value="${s.maxPerDay}"></div></div>
    ${chk('humanDelay', 'Typing indicator + 1-3 s delay before replies (reduces ban risk)', s.humanDelay)}
    <h2 class="mt">Staff permissions</h2>
    ${chk('staffCanEditRates', 'Staff can update rates', s.staffCanEditRates)}${chk('staffCanDecide', 'Staff can accept / reject orders', s.staffCanDecide)}
    <div class="row mt"><button class="btn primary" type="submit">Save settings</button></div></form></div>
    <div class="card mt"><h2>Change password</h2><div class="row"><input id="pw-cur" type="password" placeholder="Current password" class="grow"><input id="pw-new" type="password" placeholder="New password (8+)" class="grow"><button class="btn" id="pw">Change</button></div></div>`;
  $('#f', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = (id) => $('#' + id, el).value, c = (id) => $('#' + id, el).checked;
    const body = { name: v('name'), contactNumber: v('contactNumber'), mapsLink: v('mapsLink'), address: v('address'), workingHours: { open: v('open'), close: v('close') }, timezone: v('timezone'), taxNote: v('taxNote'), currency: v('currency'), greeting: v('greeting'), askDailyRateOptIn: c('askDailyRateOptIn'), ownerNumbers: v('ownerNumbers').split(/[,\s]+/).filter(Boolean), alertEmail: v('alertEmail'), afterHoursMode: v('afterHoursMode'), morningTime: v('morningTime'), sessionTimeoutMin: Number(v('sessionTimeoutMin')), handoffTimeoutHours: Number(v('handoffTimeoutHours')), maxPerHour: Number(v('maxPerHour')), maxPerDay: Number(v('maxPerDay')), humanDelay: c('humanDelay'), staffCanEditRates: c('staffCanEditRates'), staffCanDecide: c('staffCanDecide') };
    try { await api('/settings', { method: 'PUT', body }); toast('Settings saved', 'ok'); const me = await api('/auth/me'); store.user = me.user; } catch (err) { toast(err.message, 'bad'); }
  });
  $('#pw', el).addEventListener('click', async () => {
    try { const r = await api('/auth/change-password', { method: 'POST', body: { current: $('#pw-cur', el).value, next: $('#pw-new', el).value } }); store.token = r.token; toast('Password changed', 'ok'); } catch (err) { toast(err.message, 'bad'); }
  });
}

// ================= STAFF =================
export async function staff(el) {
  const { items } = await api('/staff');
  el.innerHTML = `<div class="row mb"><h1 class="grow" style="margin:0">Staff</h1><button class="btn primary" id="add">+ Add staff</button></div>
    <div class="card tw"><table><thead><tr><th>Name</th><th>Email</th><th>WhatsApp</th><th>Role</th><th></th></tr></thead><tbody>${items.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${u.phone ? '+' + esc(u.phone) : '-'}</td><td>${badge(u.role === 'owner' ? 'info' : 'ok', u.role)}${u.active ? '' : ' ' + badge('cancelled', 'disabled')}</td><td class="right">${u.role === 'staff' ? `<button class="btn sm" data-tg="${u._id}" data-active="${u.active}">${u.active ? 'Disable' : 'Enable'}</button> <button class="btn sm" data-del="${u._id}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <p class="muted small mt">Staff with a WhatsApp number can also send order commands (DISPATCH / DELIVERED, and ACCEPT / RATE if you allow it in Settings).</p>`;
  $('#add', el).addEventListener('click', () => modal(`<h2>Add staff</h2><label>Name</label><input id="n"><label>Email (login)</label><input id="e" type="email"><label>WhatsApp number (optional)</label><input id="ph" placeholder="98xxxxxxxx"><label>Password (8+)</label><input id="pw" type="password"><div class="row mt" style="justify-content:flex-end"><button class="btn" data-close>Cancel</button><button class="btn primary" id="s">Create</button></div>`, (m, close) => $('#s', m).addEventListener('click', async () => {
    try { await api('/staff', { method: 'POST', body: { name: $('#n', m).value, email: $('#e', m).value, phone: $('#ph', m).value, password: $('#pw', m).value } }); close(); staff(el); } catch (e) { toast(e.message, 'bad'); }
  })));
  on(el, 'click', '[data-tg]', async (e, b) => { await api(`/staff/${b.dataset.tg}`, { method: 'PUT', body: { active: b.dataset.active !== 'true' } }); staff(el); });
  on(el, 'click', '[data-del]', async (e, b) => { if (await confirmBox('Remove this staff member?', 'Remove', true)) { await api(`/staff/${b.dataset.del}`, { method: 'DELETE' }); staff(el); } });
}
