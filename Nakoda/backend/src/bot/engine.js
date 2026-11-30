import { Conversation, Customer, Product, Order } from '../models/index.js';
import { hub } from '../wa/hub.js';
import { createOrder, transitionOrder } from '../services/orders.js';
import { isFresh } from '../services/rates.js';
import { createAlert, settingsOf, whatsappOwners } from '../services/notify.js';
import { roleForPhone, handleOwnerCommand, looksLikeOwnerCommand } from './ownerCommands.js';
import { money, fmtDate, normPhone, productLabel, todayStr } from '../util.js';
import { logger } from '../logger.js';

const STALE_MSG = 'Aaj ka rate abhi update ho raha hai, owner se confirm karwa lein.';
const OPT_OUT = /^(stop|unsubscribe|band karo|band kar do|bnd karo)$/i;
const GREETING = /^(hi+|hello+|hey+|namaste|namaskar|hii+|start|menu|help|0|ram ram|jai shri ram|good (morning|evening|afternoon))\W*$/i;
const BACK = /^(9|back|peeche|piche)$/i;
const MENU = /^(0|menu)$/i;
const OWNER_KW = /^(owner|human|owner se baat|baat karo|call)$/i;

// ---------- parsing helpers ----------
export const norm = (t) => String(t || '').trim().replace(/\s+/g, ' ');

/** Resolve a customer's reply to an option by number or (unique, fuzzy) name. Returns index or -1. */
export function pick(input, labels) {
  const t = norm(input).toLowerCase();
  if (/^\d+$/.test(t)) { const i = Number(t) - 1; return i >= 0 && i < labels.length ? i : -1; }
  if (!t) return -1;
  const ls = labels.map((l) => l.toLowerCase());
  let i = ls.indexOf(t);
  if (i >= 0) return i;
  const hits = ls.map((l, idx) => (l.includes(t) || (t.length > 3 && t.includes(l)) ? idx : -1)).filter((x) => x >= 0);
  return hits.length === 1 ? hits[0] : -1;
}

export function parseQty(input) {
  const m = /^(\d+(?:[.,]\d{1,2})?)\s*[a-zA-Z]*$/.exec(norm(input));
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n <= 100000 ? n : null;
}

// ---------- catalog ----------
async function loadCatalog(tenantId) {
  const prods = await Product.find({ tenantId, active: true }).sort({ sortOrder: 1, category: 1, item: 1, variant: 1 }).lean();
  const cats = [];
  for (const p of prods) if (!cats.includes(p.category)) cats.push(p.category);
  return { prods, cats };
}

const contactBlock = (tenant, s) => {
  const lines = [];
  const num = s.contactNumber ? `+${normPhone(s.contactNumber)}` : '';
  if (num) lines.push(`📞 ${num}`);
  if (s.address) lines.push(`📍 ${s.address}`);
  if (s.mapsLink) lines.push(`🗺️ ${s.mapsLink}`);
  if (s.workingHours?.open) lines.push(`🕘 ${s.workingHours.open} - ${s.workingHours.close}`);
  return lines.length ? `\n*${tenant.name}*\n${lines.join('\n')}` : '';
};

const numbered = (arr) => arr.map((l, i) => `${i + 1}) ${l}`).join('\n');
const rateLine = (p, s, tenant) => (isFresh(p, tenant) ? `${money(p.rate, s.currency)}/${p.unit}` : 'rate update ho raha hai');

function rateListText(prods, cats, s, tenant) {
  const today = fmtDate(new Date(), s.timezone);
  const out = [`*${tenant.name} - Rate List*`, `📅 ${today} • ${s.taxNote}`, ''];
  let stale = false;
  for (const c of cats) {
    out.push(`*${c}*`);
    for (const p of prods.filter((x) => x.category === c)) {
      if (!isFresh(p, tenant)) stale = true;
      out.push(`• ${productLabel(p)}: ${rateLine(p, s, tenant)}`);
    }
    out.push('');
  }
  if (stale) out.push(`⚠️ ${STALE_MSG}`);
  out.push('Order ke liye menu (0) bhejein.');
  return out.join('\n');
}

function cartSummary(ctx, s, tenant) {
  const lines = ctx.cart.map((i) => `• ${i.label} x ${i.qty} ${i.unit} @ ${money(i.rate, s.currency)} = ${money(Math.round(i.qty * i.rate * 100) / 100, s.currency)}`);
  const total = ctx.cart.reduce((a, i) => a + Math.round(i.qty * i.rate * 100) / 100, 0);
  return [
    '*Order Summary*', ...lines,
    `Estimated total: *${money(total, s.currency)}* (${s.taxNote})`,
    `Naam: ${ctx.name}`, `Address: ${ctx.address}`, '',
    '1) Confirm\n2) Change\n3) Cancel',
  ].join('\n');
}

// ---------- per-state prompts (used on entry, back-navigation and retries) ----------
async function prompt(state, S) {
  const { ctx, s, tenant, customer } = S;
  const cat = await S.catalog();
  switch (state) {
    case 'MAIN': {
      const base = s.greeting ? s.greeting.replace(/\{shop\}/gi, tenant.name) : `Namaste! ${tenant.name} mein aapka swagat hai. Aapko kya chahiye?`;
      const opts = [...cat.cats, 'Rate List', 'Owner se baat'];
      return `${base}\n${numbered(opts)}\nNumber bhejein.`;
    }
    case 'VARIANT': {
      const list = cat.prods.filter((p) => p.category === ctx.cat);
      ctx.prodIds = list.map((p) => String(p._id));
      return `*${ctx.cat}* - kaunsa chahiye?\n${numbered(list.map((p) => `${productLabel(p)} - ${rateLine(p, s, tenant)}`))}\n\n9) Back  0) Menu`;
    }
    case 'QTY':
      return `Kitne ${ctx.cur.unit} chahiye?${ctx.cur.minQty > 1 ? ` (minimum ${ctx.cur.minQty})` : ''} Sirf number bhejein.`;
    case 'MORE':
      return `Added ✅ ${ctx.cart.at(-1).label} x ${ctx.cart.at(-1).qty} ${ctx.cart.at(-1).unit}\n\n1) Aur item jodein\n2) Order aage badhayein`;
    case 'NAME': return 'Aapka naam bataiye?';
    case 'ADDRESS':
      return `Delivery area/address likhiye.${customer.lastAddress ? `\nPichla address: ${customer.lastAddress}\n(Wahi use karne ke liye 1 bhejein)` : ''}`;
    case 'CONFIRM': return cartSummary(ctx, s, tenant);
    case 'CHANGE': return 'Kya badalna hai?\n1) Last item ki quantity\n2) Address\n3) Naam\n4) Naya order shuru karein';
    case 'CHANGE_QTY': return `${ctx.cart.at(-1).label}: nayi quantity bhejein.`;
    case 'OPTIN': return 'Roz ka rate chahiye?\n1) Haan\n2) Nahi';
    default: return prompt('MAIN', S);
  }
}

const BACK_MAP = { VARIANT: 'MAIN', QTY: 'VARIANT', MORE: 'VARIANT', NAME: 'MORE', ADDRESS: 'NAME', CONFIRM: 'ADDRESS', CHANGE: 'CONFIRM', CHANGE_QTY: 'CHANGE', OPTIN: 'MAIN' };

// ---------- entry point ----------
export async function handleInbound(tenant, msg, { botPaused } = {}) {
  const s = settingsOf(tenant);
  const text = norm(msg.text);
  const now = new Date();

  // Conversation + customer (state is in DB so it survives restarts - FR-8d)
  let conv = await Conversation.findOne({ tenantId: tenant._id, jid: msg.jid });
  const isNew = !conv;
  conv ||= new Conversation({ tenantId: tenant._id, jid: msg.jid, state: 'MAIN', context: {} });
  const prevActivity = conv.lastActivity || now;
  conv.phone = msg.phone;
  if (msg.pushName && !conv.name) conv.name = msg.pushName;
  conv.lastMessage = text || `[${msg.type}]`;
  conv.lastActivity = now;
  conv.markModified('context');

  const customer = await Customer.findOneAndUpdate(
    { tenantId: tenant._id, jid: msg.jid },
    { $set: { lastSeenAt: now, phone: msg.phone }, $setOnInsert: { name: msg.pushName || '' } },
    { upsert: true, new: true },
  );

  const reply = async (t, { human = true } = {}) => { if (t) await hub.send(tenant._id, msg.jid, t, { kind: 'bot', humanDelay: human }); };

  try {
    // Owner/staff commands first (7.4)
    if (looksLikeOwnerCommand(text)) {
      const who = await roleForPhone(tenant, msg.phone);
      if (who) {
        const out = await handleOwnerCommand(tenant, who, text);
        if (out) { await conv.save(); await reply(out, { human: false }); return; }
      }
    }

    if (botPaused) { conv.unread += 1; await conv.save(); return; }

    // AB-5: opt-out is honoured immediately, even during handoff
    if (OPT_OUT.test(text)) {
      customer.optedOut = true; customer.optInDailyRate = false; await customer.save();
      await conv.save();
      await reply('Theek hai, ab aapko rate updates nahi bhejenge. Dobara chahiye to "Hi" bhejein. 🙏');
      return;
    }

    // Human handoff: bot stays silent until resumed or timeout (CF-5)
    if (conv.handoff) {
      const age = now - new Date(conv.handoffAt || 0);
      if (age < s.handoffTimeoutHours * 3600_000) { conv.unread += 1; await conv.save(); return; }
      conv.handoff = false; conv.state = 'MAIN'; conv.context = {};
    }

    // CF-6: session timeout resets an unfinished order flow
    let reset = isNew;
    if (conv.state !== 'MAIN' && now - new Date(prevActivity) > s.sessionTimeoutMin * 60_000) { conv.state = 'MAIN'; conv.context = {}; reset = true; }

    const S = { tenant, s, conv, customer, ctx: { cart: [], invalid: 0, ...(conv.context || {}) }, _cat: null, async catalog() { return (this._cat ||= await loadCatalog(tenant._id)); } };

    // CF-8: only text is understood
    if (msg.type !== 'text' || !text) {
      conv.context = S.ctx; await conv.save();
      await reply(`Kripya text mein likhein. 🙏\n\n${await prompt(conv.state, S)}`);
      return;
    }

    const out = await step(S, text, reset);
    conv.state = S.state ?? conv.state;
    conv.context = S.ctx;
    conv.markModified('context');
    await conv.save();
    await reply(out);
  } catch (e) {
    logger.error({ tenantId: String(tenant._id), err: e.stack || e.message }, 'bot error');
    try { await conv.save(); await reply('Maaf kijiye, kuch gadbad ho gayi. Menu ke liye 0 bhejein.'); } catch {}
  }
}

async function handoff(S, why = '') {
  const { tenant, conv, s, customer } = S;
  conv.handoff = true; conv.handoffAt = new Date(); conv.unread = (conv.unread || 0) + 1;
  S.state = 'MAIN'; S.ctx = { cart: [], invalid: 0 };
  const who = customer.name || conv.name || conv.phone;
  await createAlert(tenant._id, { type: 'handoff', title: `${who} wants to talk to owner`, body: conv.lastMessage || '', link: '#/handoff' });
  whatsappOwners(tenant, `💬 *${who}* (+${conv.phone}) owner se baat karna chahte hain.${why}\nDashboard > Handoff Inbox se reply karein.`).catch(() => {});
  return `Theek hai, owner aapse jaldi baat karenge. 🙏${contactBlock(tenant, s)}`;
}

const invalidReply = async (S, state, hint) => {
  S.ctx.invalid = (S.ctx.invalid || 0) + 1;
  const offer = S.ctx.invalid >= 2 ? '\nYa "Owner se baat" ke liye *owner* likhein.' : '';
  return `${hint}${offer}\n\n${await prompt(state, S)}`;
};
const go = async (S, state) => { S.state = state; S.ctx.invalid = 0; return prompt(state, S); };

async function step(S, text, reset) {
  const { ctx, conv, customer, s, tenant } = S;
  const state = conv.state || 'MAIN';
  S.state = state;
  const low = text.toLowerCase();

  // --- global navigation (CF-1) ---
  if (MENU.test(text) || (reset && GREETING.test(text)) || (reset && state === 'MAIN')) {
    S.ctx = { cart: [], invalid: 0 };
    return go(S, 'MAIN');
  }
  if (OWNER_KW.test(low) && !(state === 'MAIN' && /^\d+$/.test(low))) return handoff(S);
  if (BACK.test(low) && state !== 'MAIN') {
    if (state === 'MORE') ctx.cart.pop();
    let to = BACK_MAP[state] || 'MAIN';
    if (to === 'NAME' && ctx.nameKnown) to = 'MORE';
    return go(S, to);
  }
  const cancelCmd = /^cancel\s+#?(\d+)$/i.exec(text);
  if (cancelCmd) {
    const o = await Order.findOne({ tenantId: tenant._id, orderNo: Number(cancelCmd[1]), customerJid: conv.jid });
    if (!o) return 'Is number ka order aapke account mein nahi mila.';
    const r = await transitionOrder(tenant._id, { id: o._id }, 'cancelled', { by: 'customer', source: 'customer', reason: 'Customer cancelled' });
    if (r.ok) { createAlert(tenant._id, { type: 'order', title: `Order #${o.orderNo} cancelled by customer`, link: `#/orders/${o._id}` }).catch(() => {}); whatsappOwners(tenant, `❌ Customer ne order #${o.orderNo} cancel kiya.`).catch(() => {}); return null; }
    return `⚠️ ${r.error}. Owner se baat ke liye *owner* likhein.`;
  }
  if (/^(status|order status)$/i.test(low)) {
    const o = await Order.findOne({ tenantId: tenant._id, customerJid: conv.jid }).sort({ orderNo: -1 }).lean();
    return o ? `Order #${o.orderNo}: *${o.status}* (${money(o.totalEstimate, s.currency)})` : 'Aapka koi order nahi mila.';
  }

  const cat = await S.catalog();

  switch (state) {
    case 'MAIN': {
      const labels = [...cat.cats, 'Rate List', 'Owner se baat'];
      let i = pick(text, labels);
      if (i < 0 && /^(rate|rates|rate list|ratelist|bhav)$/i.test(low)) i = cat.cats.length;
      if (i < 0) {
        if (GREETING.test(text)) return go(S, 'MAIN');
        return invalidReply(S, 'MAIN', 'Samajh nahi aaya. Neeche se number chunein.');
      }
      if (i < cat.cats.length) { ctx.cat = cat.cats[i]; return go(S, 'VARIANT'); }
      if (i === cat.cats.length) { ctx.invalid = 0; return rateListText(cat.prods, cat.cats, s, tenant); }
      return handoff(S);
    }

    case 'VARIANT': {
      const list = cat.prods.filter((p) => p.category === ctx.cat);
      const i = pick(text, list.map(productLabel));
      if (i < 0) return invalidReply(S, 'VARIANT', 'Sahi number chunein.');
      const p = list[i];
      if (!isFresh(p, tenant)) { ctx.invalid = 0; return `*${productLabel(p)}*\n${STALE_MSG}\n\nDusra item chunein ya *owner* likhein.\n\n9) Back  0) Menu`; }
      ctx.cur = { productId: String(p._id), label: productLabel(p), unit: p.unit, minQty: p.minQty || 1, rate: p.rate, rateDate: p.rateDate };
      S.state = 'QTY'; ctx.invalid = 0;
      return `*${ctx.cur.label}*\nAaj ka rate: *${money(p.rate, s.currency)}/${p.unit}*\n📅 ${fmtDate(new Date(), s.timezone)} • ${s.taxNote}\n\n${await prompt('QTY', S)}`;
    }

    case 'QTY': {
      const q = parseQty(text);
      if (q == null) return invalidReply(S, 'QTY', 'Quantity sirf number mein bhejein (jaise 50).');
      if (q < ctx.cur.minQty) return invalidReply(S, 'QTY', `Minimum quantity ${ctx.cur.minQty} ${ctx.cur.unit} hai.`);
      ctx.cart.push({ ...ctx.cur, qty: q });
      ctx.cur = null;
      return go(S, 'MORE');
    }

    case 'MORE': {
      const i = pick(text, ['Aur item', 'Aage']);
      if (i === 0) { ctx.cat = undefined; return go(S, 'MAIN'); }
      if (i === 1) {
        if (customer.name) { ctx.name = customer.name; ctx.nameKnown = true; return go(S, 'ADDRESS'); }
        return go(S, 'NAME');
      }
      return invalidReply(S, 'MORE', '1 ya 2 bhejein.');
    }

    case 'NAME': {
      if (text.length < 2 || text.length > 60 || /^\d+$/.test(text)) return invalidReply(S, 'NAME', 'Kripya apna naam likhein.');
      ctx.name = text; ctx.nameKnown = false;
      if (ctx.returnToConfirm) { ctx.returnToConfirm = false; return go(S, 'CONFIRM'); }
      return go(S, 'ADDRESS');
    }

    case 'ADDRESS': {
      if (text === '1' && customer.lastAddress) ctx.address = customer.lastAddress;
      else if (text.length < 5 || text.length > 300) return invalidReply(S, 'ADDRESS', 'Poora delivery address/area likhein.');
      else ctx.address = text;
      ctx.returnToConfirm = false;
      return go(S, 'CONFIRM');
    }

    case 'CONFIRM': {
      const i = pick(text, ['Confirm', 'Change', 'Cancel']);
      if (i === 0) return placeOrder(S);
      if (i === 1) return go(S, 'CHANGE');
      if (i === 2) { S.ctx = { cart: [], invalid: 0 }; S.state = 'MAIN'; return `Order cancel kar diya. Naya order ke liye menu (0) bhejein.`; }
      return invalidReply(S, 'CONFIRM', '1, 2 ya 3 bhejein.');
    }

    case 'CHANGE': {
      const i = pick(text, ['quantity', 'address', 'naam', 'naya']);
      if (i === 0) return go(S, 'CHANGE_QTY');
      if (i === 1) return go(S, 'ADDRESS');
      if (i === 2) { ctx.returnToConfirm = true; return go(S, 'NAME'); }
      if (i === 3) { S.ctx = { cart: [], invalid: 0 }; return go(S, 'MAIN'); }
      return invalidReply(S, 'CHANGE', '1 se 4 mein se chunein.');
    }

    case 'CHANGE_QTY': {
      const last = ctx.cart.at(-1);
      const q = parseQty(text);
      if (q == null) return invalidReply(S, 'CHANGE_QTY', 'Quantity sirf number mein bhejein.');
      if (q < (last.minQty || 1)) return invalidReply(S, 'CHANGE_QTY', `Minimum quantity ${last.minQty} ${last.unit} hai.`);
      last.qty = q;
      return go(S, 'CONFIRM');
    }

    case 'OPTIN': {
      const i = pick(text, ['Haan', 'Nahi']);
      if (i === 0) { customer.optInDailyRate = true; customer.optedOut = false; await customer.save(); S.state = 'MAIN'; return 'Dhanyavaad! Rate update aane par hum aapko batayenge. Band karne ke liye *STOP* likhein.'; }
      if (i === 1) { S.state = 'MAIN'; return 'Theek hai. Kabhi bhi "Hi" bhejein.'; }
      S.ctx = { cart: [], invalid: 0 };
      return go(S, 'MAIN');
    }

    default:
      return go(S, 'MAIN');
  }
}

/** Confirm: re-check live rates so the order's snapshot is exactly what the customer agreed to. */
async function placeOrder(S) {
  const { ctx, tenant, s, customer, conv } = S;
  const ids = ctx.cart.map((i) => i.productId);
  const prods = await Product.find({ tenantId: tenant._id, _id: { $in: ids }, active: true }).lean();
  const byId = new Map(prods.map((p) => [String(p._id), p]));
  let changed = false;
  for (const it of ctx.cart) {
    const p = byId.get(it.productId);
    if (!p || !isFresh(p, tenant)) {
      S.ctx = { cart: [], invalid: 0 }; S.state = 'MAIN';
      return `${it.label}: ${STALE_MSG}\nOrder abhi nahi ho paya. Menu ke liye 0 bhejein.`;
    }
    if (p.rate !== it.rate) { it.rate = p.rate; it.rateDate = p.rateDate; changed = true; }
  }
  if (changed) { S.state = 'CONFIRM'; return `⚠️ Rate update ho gaya hai. Naya summary:\n\n${cartSummary(ctx, s, tenant)}`; }

  const order = await createOrder(tenant, customer, { name: ctx.name, address: ctx.address, items: ctx.cart });
  conv.name = ctx.name;
  const askOptIn = s.askDailyRateOptIn && !customer.optInAsked && !customer.optedOut;
  S.ctx = { cart: [], invalid: 0 };
  S.state = 'MAIN';
  let out = `✅ Order *#${order.orderNo}* place ho gaya. Hum jaldi confirm karenge.\nEstimated total: ${money(order.totalEstimate, s.currency)}${contactBlock(tenant, s)}`;
  if (askOptIn) {
    customer.optInAsked = true; await customer.save();
    S.state = 'OPTIN';
    out += `\n\n${await prompt('OPTIN', S)}`;
  }
  return out;
}

export { todayStr };
