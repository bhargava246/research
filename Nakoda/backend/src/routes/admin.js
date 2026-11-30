import { Router } from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { z } from 'zod';
import os from 'node:os';
import { Tenant, User, WaSession, WaKey, WaEvent, Order, Message, AuditLog, Subscription, defaultSettings } from '../models/index.js';
import { adminOnly, wrap } from '../middleware/auth.js';
import { hub } from '../wa/hub.js';
import { wipeAuth } from '../wa/authState.js';
import { suspendTenant, unsuspendTenant, scheduleDeletion, cancelDeletion, purgeTenant } from '../services/tenantAdmin.js';
import { normPhone } from '../util.js';
import { toBuf } from '../crypto.js';
import { config } from '../config.js';

const r = Router();
r.use(adminOnly);
const oid = (x) => (mongoose.isValidObjectId(x) ? new mongoose.Types.ObjectId(x) : null);
const audit = (req, action, tenantId, detail = '') => AuditLog.create({ actorId: req.user._id, actorEmail: req.user.email, tenantId, action, detail });
const tenantOr404 = async (req, res) => {
  const id = oid(req.params.id);
  const t = id && await Tenant.findById(id);
  if (!t) res.status(404).json({ error: 'Tenant not found' });
  return t;
};

r.get('/tenants', wrap(async (req, res) => {
  const tenants = await Tenant.find().sort({ createdAt: -1 }).lean();
  const [sess, owners, counts] = await Promise.all([
    WaSession.find().select('-credsEnc').lean(),
    User.find({ role: 'owner' }).select('tenantId email name phone').lean(),
    Order.aggregate([{ $group: { _id: '$tenantId', orders: { $sum: 1 } } }]),
  ]);
  const sm = new Map(sess.map((s) => [String(s.tenantId), s])), om = new Map(owners.map((o) => [String(o.tenantId), o])), cm = new Map(counts.map((c) => [String(c._id), c.orders]));
  res.json({ items: tenants.map((t) => ({ _id: t._id, name: t.name, status: t.status, plan: t.plan, renewalDate: t.renewalDate, deleteAt: t.deleteAt, createdAt: t.createdAt, riskAcceptedAt: t.riskAcceptedAt, owner: om.get(String(t._id)) || null, wa: sm.get(String(t._id)) ? { status: sm.get(String(t._id)).status, phone: sm.get(String(t._id)).waJid?.split('@')[0], lastConnectedAt: sm.get(String(t._id)).lastConnectedAt, note: sm.get(String(t._id)).lastDisconnectNote, lockOwner: sm.get(String(t._id)).lockOwner } : null, orders: cm.get(String(t._id)) || 0 })) });
}));

r.post('/tenants', wrap(async (req, res) => {
  const b = z.object({
    name: z.string().min(2).max(80), ownerName: z.string().min(1), ownerEmail: z.string().email(), ownerPhone: z.string().min(8).max(15),
    password: z.string().min(8), plan: z.enum(['trial', 'monthly', 'annual', 'pro']).default('trial'), renewalDate: z.string().optional(),
  }).parse(req.body);
  if (await User.exists({ email: b.ownerEmail.toLowerCase() })) return res.status(409).json({ error: 'Email already in use' });
  const renewal = b.renewalDate ? new Date(b.renewalDate) : new Date(Date.now() + 30 * 86400_000);
  const t = await Tenant.create({ name: b.name, plan: b.plan, renewalDate: renewal, settings: { ...defaultSettings(), contactNumber: b.ownerPhone, ownerNumbers: [normPhone(b.ownerPhone)] } });
  await User.create({ tenantId: t._id, role: 'owner', name: b.ownerName, email: b.ownerEmail, phone: normPhone(b.ownerPhone), passwordHash: await bcrypt.hash(b.password, 11) });
  await WaSession.create({ tenantId: t._id, status: 'not_linked' });
  await Subscription.create({ tenantId: t._id, plan: b.plan, startsAt: new Date(), renewalDate: renewal, createdBy: req.user.email });
  await audit(req, 'tenant.create', t._id, b.name);
  res.status(201).json({ id: t._id });
}));

r.patch('/tenants/:id', wrap(async (req, res) => {
  const t = await tenantOr404(req, res); if (!t) return;
  const b = z.object({ plan: z.enum(['trial', 'monthly', 'annual', 'pro']).optional(), renewalDate: z.string().optional(), name: z.string().min(2).optional() }).parse(req.body);
  if (b.plan) t.plan = b.plan;
  if (b.renewalDate) t.renewalDate = new Date(b.renewalDate);
  if (b.name) t.name = b.name;
  await t.save();
  if (b.plan || b.renewalDate) await Subscription.create({ tenantId: t._id, plan: t.plan, startsAt: new Date(), renewalDate: t.renewalDate, createdBy: req.user.email });
  await audit(req, 'tenant.update', t._id, JSON.stringify(b));
  res.json({ ok: true });
}));

r.post('/tenants/:id/suspend', wrap(async (req, res) => { const t = await tenantOr404(req, res); if (!t) return; await suspendTenant(t._id); await audit(req, 'tenant.suspend', t._id); res.json({ ok: true }); }));
r.post('/tenants/:id/unsuspend', wrap(async (req, res) => { const t = await tenantOr404(req, res); if (!t) return; await unsuspendTenant(t._id); await audit(req, 'tenant.unsuspend', t._id); res.json({ ok: true }); }));

r.delete('/tenants/:id', wrap(async (req, res) => {
  const t = await tenantOr404(req, res); if (!t) return;
  const b = z.object({ confirmName: z.string(), now: z.boolean().optional() }).parse(req.body || {});
  if (b.confirmName !== t.name) return res.status(400).json({ error: 'Type the exact tenant name to confirm' });
  if (b.now) { await purgeTenant(t._id); await audit(req, 'tenant.purge', t._id, t.name); return res.json({ ok: true, purged: true }); }
  const when = await scheduleDeletion(t._id);
  await audit(req, 'tenant.delete_scheduled', t._id, `purge at ${when.toISOString()}`);
  res.json({ ok: true, deleteAt: when });
}));
r.post('/tenants/:id/cancel-deletion', wrap(async (req, res) => { const t = await tenantOr404(req, res); if (!t) return; await cancelDeletion(t._id); await audit(req, 'tenant.deletion_cancelled', t._id); res.json({ ok: true }); }));

// ---- sessions ----
r.get('/sessions', wrap(async (req, res) => {
  const [rows, tenants] = await Promise.all([WaSession.find().select('-credsEnc').lean(), Tenant.find().select('name status').lean()]);
  const tm = new Map(tenants.map((t) => [String(t._id), t]));
  res.json({ items: rows.map((s) => ({ ...s, tenant: tm.get(String(s.tenantId)) || null, liveHere: hub.isLive(s.tenantId) })) });
}));
r.post('/sessions/:id/reconnect', wrap(async (req, res) => {
  const t = await tenantOr404(req, res); if (!t) return;
  try { await hub.connect(t._id, { fresh: true }); } catch (e) { if (e.code === 'LEASE_HELD') return res.status(409).json({ error: 'Lease held by another worker' }); throw e; }
  await audit(req, 'session.force_reconnect', t._id); res.status(202).json({ ok: true });
}));
r.post('/sessions/:id/logout', wrap(async (req, res) => { const t = await tenantOr404(req, res); if (!t) return; await hub.logout(t._id); await audit(req, 'session.force_logout', t._id); res.json({ ok: true }); }));
r.get('/sessions/:id/events', wrap(async (req, res) => { const id = oid(req.params.id); res.json({ items: id ? await WaEvent.find({ tenantId: id }).sort({ createdAt: -1 }).limit(100).lean() : [] }); }));

// WP-7: emergency export/restore. Blobs stay encrypted (AES-GCM bound to the tenant id); audited.
r.get('/sessions/:id/export', wrap(async (req, res) => {
  const t = await tenantOr404(req, res); if (!t) return;
  const s = await WaSession.findOne({ tenantId: t._id }).lean();
  const keys = await WaKey.find({ tenantId: t._id }).lean();
  await audit(req, 'session.export', t._id, `${keys.length} keys`);
  res.setHeader('Content-Disposition', `attachment; filename="session-${t._id}.json"`).json({
    version: 1, tenantId: String(t._id), exportedAt: new Date(), waJid: s?.waJid, waName: s?.waName,
    credsEnc: s?.credsEnc ? toBuf(s.credsEnc).toString('base64') : null,
    keys: keys.map((k) => ({ keyType: k.keyType, keyId: k.keyId, valueEnc: toBuf(k.valueEnc).toString('base64') })),
  });
}));
r.post('/sessions/:id/restore', wrap(async (req, res) => {
  const t = await tenantOr404(req, res); if (!t) return;
  const b = z.object({ tenantId: z.string(), credsEnc: z.string().nullable(), waJid: z.string().optional(), waName: z.string().optional(), keys: z.array(z.object({ keyType: z.string(), keyId: z.string(), valueEnc: z.string() })) }).parse(req.body);
  if (b.tenantId !== String(t._id)) return res.status(400).json({ error: 'Export belongs to a different tenant' });
  if (hub.isLive(t._id)) await hub.disconnect(t._id);
  await wipeAuth(t._id);
  await WaSession.updateOne({ tenantId: t._id }, { $set: { credsEnc: b.credsEnc ? Buffer.from(b.credsEnc, 'base64') : undefined, waJid: b.waJid, waName: b.waName, status: 'disconnected', lastDisconnectNote: 'restored_by_admin' } }, { upsert: true });
  if (b.keys.length) await WaKey.insertMany(b.keys.map((k) => ({ tenantId: t._id, keyType: k.keyType, keyId: k.keyId, valueEnc: Buffer.from(k.valueEnc, 'base64') })));
  await audit(req, 'session.restore', t._id, `${b.keys.length} keys - a re-link may be needed if keys are stale`);
  res.json({ ok: true, note: 'Restored. Press reconnect. If WhatsApp rejects stale keys the tenant must re-scan the QR.' });
}));

r.get('/health', wrap(async (req, res) => {
  const [byStatus, tenants, msgs] = await Promise.all([
    WaSession.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Tenant.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Message.countDocuments({ createdAt: { $gte: new Date(Date.now() - 3600_000) } }),
  ]);
  res.json({
    worker: config.workerId, provider: config.provider, uptimeSec: Math.round(process.uptime()), memMB: Math.round(process.memoryUsage().rss / 1048576),
    socketsHere: hub.provider.activeTenants().length, sessionsByStatus: Object.fromEntries(byStatus.map((x) => [x._id, x.n])),
    tenantsByStatus: Object.fromEntries(tenants.map((x) => [x._id, x.n])), messagesLastHour: msgs, host: os.hostname(),
  });
}));
r.get('/audit', wrap(async (req, res) => res.json({ items: await AuditLog.find().sort({ createdAt: -1 }).limit(200).lean() })));

export default r;
