import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import mongoose from 'mongoose';
import { Product, RateHistory, Order, Customer, Conversation, Message, Alert, User, Tenant, WaSession, defaultSettings } from '../models/index.js';
import { tenantUser, ownerOnly, wrap } from '../middleware/auth.js';
import { applyRates } from '../services/rates.js';
import { transitionOrder, STATUS_LABEL } from '../services/orders.js';
import { settingsOf } from '../services/notify.js';
import { hub } from '../wa/hub.js';
import { todayStr, startOfDay, escapeRe, toCsv, normPhone, productLabel } from '../util.js';

const r = Router();
const oid = (x) => (mongoose.isValidObjectId(x) ? new mongoose.Types.ObjectId(x) : null);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const byName = (u) => u.name || u.email;

// ---------- summary ----------
r.get('/summary', tenantUser, wrap(async (req, res) => {
  const t = req.tenantDoc, s = settingsOf(t), tid = req.tid;
  const from = startOfDay(s.timezone);
  const [agg, pending, prods, handoffs, recent, wa] = await Promise.all([
    Order.aggregate([{ $match: { tenantId: tid, createdAt: { $gte: from }, status: { $ne: 'cancelled' } } },
      { $group: { _id: null, orders: { $sum: 1 }, value: { $sum: '$totalEstimate' }, qty: { $sum: { $sum: '$items.qty' } } } }]),
    Order.countDocuments({ tenantId: tid, status: 'pending' }),
    Product.find({ tenantId: tid, active: true }).select('rate rateDate').lean(),
    Conversation.countDocuments({ tenantId: tid, handoff: true }),
    Order.find({ tenantId: tid }).sort({ createdAt: -1 }).limit(5).lean(),
    hub.getStatus(tid),
  ]);
  const today = todayStr(s.timezone);
  res.json({
    today: agg[0] || { orders: 0, value: 0, qty: 0 }, pending, handoffs,
    products: prods.length, staleRates: prods.filter((p) => p.rate == null || p.rateDate !== today).length,
    recent, wa: { status: wa.status, phone: wa.phone, botPaused: wa.botPaused }, date: today,
  });
}));

// ---------- products & rates ----------
const prodSchema = z.object({
  category: z.string().min(1).max(60), item: z.string().max(60).optional().default(''), brand: z.string().max(60).optional().default(''),
  variant: z.string().max(60).optional().default(''), unit: z.string().min(1).max(20).optional().default('piece'),
  minQty: z.coerce.number().positive().optional().default(1), active: z.boolean().optional(), sortOrder: z.coerce.number().optional().default(0),
  rate: z.coerce.number().nonnegative().nullable().optional(),
});

r.get('/products', tenantUser, wrap(async (req, res) => {
  const s = settingsOf(req.tenantDoc);
  const q = { tenantId: req.tid };
  if (req.query.all !== '1') q.active = true;
  const items = await Product.find(q).sort({ category: 1, sortOrder: 1, item: 1, variant: 1 }).lean();
  const today = todayStr(s.timezone);
  res.json({ today, items: items.map((p) => ({ ...p, label: productLabel(p), fresh: p.rate != null && p.rateDate === today })) });
}));

async function nextCode(tid, n = 1) {
  const t = await Tenant.findByIdAndUpdate(tid, { $inc: { productSeq: n } }, { new: true }).select('productSeq').lean();
  return t.productSeq - n + 1;
}

r.post('/products', ownerOnly, wrap(async (req, res) => {
  const b = prodSchema.parse(req.body);
  const code = await nextCode(req.tid);
  const p = await Product.create({ ...b, active: b.active ?? true, tenantId: req.tid, code });
  if (b.rate != null) await applyRates(req.tenantDoc, [{ productId: p._id, rate: b.rate }], { by: byName(req.user), source: 'dashboard' });
  res.status(201).json(await Product.findById(p._id).lean());
}));

r.post('/products/import', ownerOnly, wrap(async (req, res) => {
  const arr = z.array(prodSchema).min(1).max(500).parse(req.body.items);
  let code = await nextCode(req.tid, arr.length);
  const docs = arr.map((b) => ({ ...b, active: b.active ?? true, tenantId: req.tid, code: code++ }));
  const created = await Product.insertMany(docs);
  const withRate = created.map((p, i) => ({ productId: p._id, rate: arr[i].rate })).filter((x) => x.rate != null);
  if (withRate.length) await applyRates(req.tenantDoc, withRate, { by: byName(req.user), source: 'import' });
  res.status(201).json({ created: created.length });
}));

r.put('/products/:id', ownerOnly, wrap(async (req, res) => {
  const b = prodSchema.partial().parse(req.body);
  delete b.rate; // rates change only through the rates endpoint (history + dating)
  const p = await Product.findOneAndUpdate({ _id: oid(req.params.id), tenantId: req.tid }, { $set: b }, { new: true });
  if (!p) return bad(res, 'Not found', 404);
  res.json(p);
}));

r.delete('/products/:id', ownerOnly, wrap(async (req, res) => { // "disable" - history and past orders keep their reference
  const p = await Product.findOneAndUpdate({ _id: oid(req.params.id), tenantId: req.tid }, { $set: { active: false } }, { new: true });
  if (!p) return bad(res, 'Not found', 404);
  res.json({ ok: true });
}));

r.put('/rates', tenantUser, wrap(async (req, res) => {
  const s = settingsOf(req.tenantDoc);
  if (req.user.role === 'staff' && !s.staffCanEditRates) return bad(res, 'You do not have permission to update rates', 403);
  const rows = z.array(z.object({ productId: z.string(), rate: z.coerce.number().nonnegative().max(100000000) })).min(1).max(1000).parse(req.body.rates);
  const out = await applyRates(req.tenantDoc, rows, { by: byName(req.user), source: 'dashboard' });
  res.json(out);
}));

r.get('/rates/history', tenantUser, wrap(async (req, res) => {
  const q = { tenantId: req.tid };
  if (req.query.productId && oid(req.query.productId)) q.productId = oid(req.query.productId);
  const items = await RateHistory.find(q).sort({ changedAt: -1 }).limit(Math.min(Number(req.query.limit) || 100, 500)).lean();
  res.json({ items });
}));

// ---------- orders ----------
r.get('/orders', tenantUser, wrap(async (req, res) => {
  const { status, from, to, product, customer } = req.query;
  const q = { tenantId: req.tid };
  if (status && STATUS_LABEL[status]) q.status = status;
  if (from || to) { q.createdAt = {}; if (from) q.createdAt.$gte = new Date(from); if (to) q.createdAt.$lte = new Date(new Date(to).getTime() + 86400_000 - 1); }
  if (product) q['items.label'] = new RegExp(escapeRe(product), 'i');
  if (customer) { const re = new RegExp(escapeRe(customer), 'i'); q.$or = [{ customerName: re }, { customerPhone: re }]; }
  const page = Math.max(1, Number(req.query.page) || 1), limit = Math.min(Number(req.query.limit) || 25, 100);
  const [items, total] = await Promise.all([Order.find(q).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), Order.countDocuments(q)]);
  res.json({ items, total, page, limit });
}));

r.get('/orders/:id', tenantUser, wrap(async (req, res) => {
  const o = await Order.findOne({ _id: oid(req.params.id), tenantId: req.tid }).lean();
  if (!o) return bad(res, 'Not found', 404);
  res.json(o);
}));

r.post('/orders/:id/status', tenantUser, wrap(async (req, res) => {
  const b = z.object({ status: z.enum(['confirmed', 'cancelled', 'dispatched', 'delivered']), reason: z.string().max(200).optional() }).parse(req.body);
  const s = settingsOf(req.tenantDoc);
  if (req.user.role === 'staff' && ['confirmed', 'cancelled'].includes(b.status) && !s.staffCanDecide) return bad(res, 'You do not have permission to accept/reject orders', 403);
  const id = oid(req.params.id);
  if (!id) return bad(res, 'Not found', 404);
  const out = await transitionOrder(req.tid, { id }, b.status, { by: byName(req.user), source: 'dashboard', reason: b.reason || '' });
  if (!out.ok) return bad(res, out.error, 409);
  res.json(out.order);
}));

// ---------- customers ----------
r.get('/customers', tenantUser, wrap(async (req, res) => {
  const q = { tenantId: req.tid };
  if (req.query.q) { const re = new RegExp(escapeRe(req.query.q), 'i'); q.$or = [{ name: re }, { phone: re }]; }
  const page = Math.max(1, Number(req.query.page) || 1), limit = 50;
  const [items, total] = await Promise.all([Customer.find(q).sort({ lastSeenAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), Customer.countDocuments(q)]);
  res.json({ items, total, page, limit });
}));

// ---------- handoff inbox & chats ----------
r.get('/chats', tenantUser, wrap(async (req, res) => {
  const q = { tenantId: req.tid };
  if (req.query.handoff === '1') q.handoff = true;
  const items = await Conversation.find(q).sort({ lastActivity: -1 }).limit(100).select('-context').lean();
  res.json({ items });
}));

r.get('/chats/:id/messages', tenantUser, wrap(async (req, res) => {
  const c = await Conversation.findOne({ _id: oid(req.params.id), tenantId: req.tid }).lean();
  if (!c) return bad(res, 'Not found', 404);
  const items = await Message.find({ tenantId: req.tid, jid: c.jid }).sort({ createdAt: -1 }).limit(100).lean();
  await Conversation.updateOne({ _id: c._id }, { $set: { unread: 0 } });
  res.json({ chat: c, items: items.reverse() });
}));

r.post('/chats/:id/reply', tenantUser, wrap(async (req, res) => {
  const { text } = z.object({ text: z.string().min(1).max(2000) }).parse(req.body);
  const c = await Conversation.findOne({ _id: oid(req.params.id), tenantId: req.tid });
  if (!c) return bad(res, 'Not found', 404);
  const out = await hub.send(req.tid, c.jid, text, { kind: 'human', humanDelay: false });
  if (!out.ok) return bad(res, `Could not send: ${out.error}`, 502);
  if (!c.handoff) { c.handoff = true; c.handoffAt = new Date(); }
  c.lastMessage = text; c.lastActivity = new Date(); c.handoffAt = new Date(); // a human reply extends the handoff window
  await c.save();
  res.json({ ok: true });
}));

r.post('/chats/:id/resume', tenantUser, wrap(async (req, res) => {
  const c = await Conversation.findOneAndUpdate({ _id: oid(req.params.id), tenantId: req.tid }, { $set: { handoff: false, state: 'MAIN', context: {}, unread: 0 } }, { new: true });
  if (!c) return bad(res, 'Not found', 404);
  res.json({ ok: true });
}));

// ---------- message log ----------
r.get('/messages', tenantUser, wrap(async (req, res) => {
  const { q, from, to } = req.query;
  const f = { tenantId: req.tid };
  if (q) { const digitsOnly = String(q).replace(/\D/g, ''); f.$or = [{ body: new RegExp(escapeRe(q), 'i') }, ...(digitsOnly.length >= 4 ? [{ phone: new RegExp(digitsOnly) }] : [])]; }
  if (from || to) { f.createdAt = {}; if (from) f.createdAt.$gte = new Date(from); if (to) f.createdAt.$lte = new Date(new Date(to).getTime() + 86400_000 - 1); }
  const page = Math.max(1, Number(req.query.page) || 1), limit = 50;
  const [items, total] = await Promise.all([Message.find(f).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), Message.countDocuments(f)]);
  res.json({ items, total, page, limit });
}));

// ---------- settings ----------
const settingsSchema = z.object({
  name: z.string().min(2).max(80).optional(),
  address: z.string().max(300), mapsLink: z.string().max(300), contactNumber: z.string().max(20),
  workingHours: z.object({ open: z.string().regex(/^\d{1,2}:\d{2}$/), close: z.string().regex(/^\d{1,2}:\d{2}$/) }),
  timezone: z.string().max(60).refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Invalid timezone'),
  taxNote: z.string().max(60), currency: z.string().max(4), greeting: z.string().max(500),
  afterHoursMode: z.enum(['immediate', 'morning']), morningTime: z.string().regex(/^\d{1,2}:\d{2}$/),
  staffCanEditRates: z.boolean(), staffCanDecide: z.boolean(),
  sessionTimeoutMin: z.coerce.number().int().min(1).max(1440), handoffTimeoutHours: z.coerce.number().min(0.1).max(168),
  humanDelay: z.boolean(), maxPerHour: z.coerce.number().int().min(1).max(5000), maxPerDay: z.coerce.number().int().min(1).max(50000),
  ownerNumbers: z.array(z.string().max(20)).max(10), alertEmail: z.union([z.string().email(), z.literal('')]), askDailyRateOptIn: z.boolean(),
}).partial();

r.get('/settings', tenantUser, wrap(async (req, res) => {
  res.json({ name: req.tenantDoc.name, ...settingsOf(req.tenantDoc) });
}));

r.put('/settings', ownerOnly, wrap(async (req, res) => {
  const { name, ...rest } = settingsSchema.parse(req.body);
  if (rest.ownerNumbers) rest.ownerNumbers = rest.ownerNumbers.filter(Boolean).map((n) => normPhone(n));
  const set = {};
  if (name) set.name = name;
  for (const [k, v] of Object.entries(rest)) set[`settings.${k}`] = v;
  const t = await Tenant.findByIdAndUpdate(req.tid, { $set: set }, { new: true }).lean();
  hub.outbound?.invalidate(req.tid);
  res.json({ name: t.name, ...settingsOf(t) });
}));

// ---------- staff ----------
const staffSchema = z.object({ name: z.string().min(1).max(80), email: z.string().email(), phone: z.string().max(20).optional().default(''), password: z.string().min(8).max(100) });
r.get('/staff', ownerOnly, wrap(async (req, res) => {
  res.json({ items: await User.find({ tenantId: req.tid }).select('name email phone role active lastLoginAt').lean() });
}));
r.post('/staff', ownerOnly, wrap(async (req, res) => {
  const b = staffSchema.parse(req.body);
  if (await User.exists({ email: b.email.toLowerCase() })) return bad(res, 'Email already in use', 409);
  const u = await User.create({ tenantId: req.tid, role: 'staff', name: b.name, email: b.email, phone: b.phone ? normPhone(b.phone) : '', passwordHash: await bcrypt.hash(b.password, 11) });
  res.status(201).json({ id: u._id });
}));
r.put('/staff/:id', ownerOnly, wrap(async (req, res) => {
  const b = z.object({ name: z.string().max(80).optional(), phone: z.string().max(20).optional(), active: z.boolean().optional(), password: z.string().min(8).max(100).optional() }).parse(req.body);
  const u = await User.findOne({ _id: oid(req.params.id), tenantId: req.tid, role: 'staff' });
  if (!u) return bad(res, 'Not found', 404);
  if (b.name != null) u.name = b.name;
  if (b.phone != null) u.phone = b.phone ? normPhone(b.phone) : '';
  if (b.active != null) { u.active = b.active; if (!b.active) u.tokenVersion += 1; }
  if (b.password) { u.passwordHash = await bcrypt.hash(b.password, 11); u.tokenVersion += 1; }
  await u.save();
  res.json({ ok: true });
}));
r.delete('/staff/:id', ownerOnly, wrap(async (req, res) => {
  const d = await User.deleteOne({ _id: oid(req.params.id), tenantId: req.tid, role: 'staff' });
  res.json({ ok: !!d.deletedCount });
}));

// ---------- alerts ----------
r.get('/alerts', tenantUser, wrap(async (req, res) => {
  const [items, unread] = await Promise.all([
    Alert.find({ tenantId: req.tid, ...(req.query.unread === '1' ? { read: false } : {}) }).sort({ createdAt: -1 }).limit(30).lean(),
    Alert.countDocuments({ tenantId: req.tid, read: false }),
  ]);
  res.json({ items, unread });
}));
r.post('/alerts/read', tenantUser, wrap(async (req, res) => {
  await Alert.updateMany({ tenantId: req.tid, read: false }, { $set: { read: true } });
  res.json({ ok: true });
}));

// ---------- export (owner) ----------
r.get('/export/orders.csv', ownerOnly, wrap(async (req, res) => {
  const q = { tenantId: req.tid };
  if (req.query.from || req.query.to) { q.createdAt = {}; if (req.query.from) q.createdAt.$gte = new Date(req.query.from); if (req.query.to) q.createdAt.$lte = new Date(new Date(req.query.to).getTime() + 86400_000 - 1); }
  const orders = await Order.find(q).sort({ orderNo: 1 }).limit(50000).lean();
  const rows = [['Order No', 'Date', 'Status', 'Customer', 'Phone', 'Address', 'Item', 'Qty', 'Unit', 'Rate', 'Line Total', 'Order Total']];
  for (const o of orders) for (const [i, it] of o.items.entries()) rows.push([o.orderNo, o.createdAt, o.status, o.customerName, o.customerPhone, o.address, it.label, it.qty, it.unit, it.rateSnapshot, it.lineTotal, i === 0 ? o.totalEstimate : '']);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8').setHeader('Content-Disposition', 'attachment; filename="orders.csv"').send(toCsv(rows));
}));
r.get('/export/customers.csv', ownerOnly, wrap(async (req, res) => {
  const cs = await Customer.find({ tenantId: req.tid }).sort({ createdAt: 1 }).lean();
  const rows = [['Name', 'Phone', 'Orders', 'Daily rate opt-in', 'Opted out', 'First seen']];
  for (const c of cs) rows.push([c.name, c.phone, c.orderCount, c.optInDailyRate ? 'yes' : 'no', c.optedOut ? 'yes' : 'no', c.createdAt]);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8').setHeader('Content-Disposition', 'attachment; filename="customers.csv"').send(toCsv(rows));
}));
r.get('/export/rates.csv', ownerOnly, wrap(async (req, res) => {
  const hs = await RateHistory.find({ tenantId: req.tid }).sort({ changedAt: -1 }).limit(50000).lean();
  const rows = [['Changed at', 'Product', 'Previous rate', 'New rate', 'Rate date', 'Changed by', 'Source']];
  for (const h of hs) rows.push([h.changedAt, h.productLabel, h.previousRate ?? '', h.rate, h.date, h.changedBy, h.source]);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8').setHeader('Content-Disposition', 'attachment; filename="rate_history.csv"').send(toCsv(rows));
}));

export default r;
