import { Order, Product, User } from '../models/index.js';
import { transitionOrder } from '../services/orders.js';
import { applyRates } from '../services/rates.js';
import { ownerPhones, settingsOf } from '../services/notify.js';
import { samePhone, normPhone, money, todayStr, productLabel } from '../util.js';

const CMD = /^\s*(accept|reject|dispatch|delivered|rate|orders|help)\b\s*(.*)$/is;

export const looksLikeOwnerCommand = (text) => CMD.test(text || '');

/** Commands are accepted only from numbers registered as Owner/Staff for the tenant (7.4). */
export async function roleForPhone(tenant, phone) {
  const phones = await ownerPhones(tenant);
  if (phones.some((p) => samePhone(p, phone))) return { role: 'owner', by: `wa:${normPhone(phone)}` };
  const staff = await User.find({ tenantId: tenant._id, role: 'staff', active: true, phone: { $ne: '' } }).select('phone name').lean();
  const u = staff.find((x) => samePhone(x.phone, phone));
  return u ? { role: 'staff', by: `wa:${u.name || normPhone(phone)}` } : null;
}

const HELP = [
  '*Owner commands*',
  'ACCEPT 1042', 'REJECT 1042 <reason>', 'DISPATCH 1042', 'DELIVERED 1042',
  'RATE  → current rate list', 'RATE 5 640  → set item 5 rate to 640', 'ORDERS  → aaj ke orders',
].join('\n');

/** Returns reply text, or null when the text is not a command for this sender. */
export async function handleOwnerCommand(tenant, who, text, pmod) {
  const m = CMD.exec(text);
  if (!m) return null;
  const s = settingsOf(tenant);
  const cmd = m[1].toLowerCase();
  const rest = m[2].trim();
  const isStaff = who.role === 'staff';
  const opts = { by: who.by, source: 'whatsapp' };

  if (cmd === 'help') return HELP;

  if (cmd === 'accept' || cmd === 'reject') {
    if (isStaff && !s.staffCanDecide) return 'Aapko accept/reject ki permission nahi hai.';
    const mm = /^#?(\d+)\s*(.*)$/s.exec(rest);
    if (!mm) return `Format: ${cmd.toUpperCase()} <order no>`;
    const r = await transitionOrder(tenant._id, { orderNo: mm[1] }, cmd === 'accept' ? 'confirmed' : 'cancelled', { ...opts, reason: mm[2] });
    return r.ok ? `✅ Order #${mm[1]} ${cmd === 'accept' ? 'confirmed' : 'rejected'}. Customer ko message bhej diya.` : `⚠️ ${r.error}`;
  }
  if (cmd === 'dispatch' || cmd === 'delivered') {
    const mm = /^#?(\d+)/.exec(rest);
    if (!mm) return `Format: ${cmd.toUpperCase()} <order no>`;
    const r = await transitionOrder(tenant._id, { orderNo: mm[1] }, cmd === 'dispatch' ? 'dispatched' : 'delivered', opts);
    return r.ok ? `✅ Order #${mm[1]} ${cmd === 'dispatch' ? 'dispatched' : 'delivered'}. Customer ko message bhej diya.` : `⚠️ ${r.error}`;
  }
  if (cmd === 'orders') {
    const start = new Date(); start.setHours(start.getHours() - 24);
    const orders = await Order.find({ tenantId: tenant._id, createdAt: { $gte: start } }).sort({ orderNo: -1 }).limit(15).lean();
    if (!orders.length) return 'Pichle 24 ghante mein koi order nahi.';
    const total = orders.filter((o) => o.status !== 'cancelled').reduce((a, o) => a + o.totalEstimate, 0);
    return [`*Orders (24h): ${orders.length}* | Value ${money(total, s.currency)}`, ...orders.map((o) => `#${o.orderNo} ${o.customerName || o.customerPhone} ${money(o.totalEstimate, s.currency)} [${o.status}]`)].join('\n');
  }
  if (cmd === 'rate') {
    if (!rest) {
      const prods = await Product.find({ tenantId: tenant._id, active: true }).sort({ category: 1, sortOrder: 1 }).lean();
      const today = todayStr(s.timezone);
      return ['*Current rates* (id) item - rate', ...prods.map((p) => `(${p.code}) ${p.category} ${productLabel(p)} - ${p.rate == null ? 'not set' : money(p.rate, s.currency)}${p.rateDate && p.rateDate !== today ? ' ⚠️old' : ''}`)].join('\n');
    }
    if (isStaff && !s.staffCanEditRates) return 'Aapko rate update ki permission nahi hai.';
    const mm = /^#?(\d+)\s+(\d+(?:\.\d+)?)$/.exec(rest);
    if (!mm) return 'Format: RATE <item id> <rate>   e.g. RATE 5 640';
    const p = await Product.findOne({ tenantId: tenant._id, code: Number(mm[1]) }).lean();
    if (!p) return `Item id ${mm[1]} nahi mila. RATE bhejein poori list ke liye.`;
    await applyRates(tenant, [{ productId: p._id, rate: Number(mm[2]) }], opts);
    return `✅ ${productLabel(p)} ka rate ${money(mm[2], s.currency)} set ho gaya (${todayStr(s.timezone)}).`;
  }
  return null;
}
