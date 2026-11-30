import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Tenant, WaEvent, User } from '../models/index.js';
import { requireAuth, signSseToken, verifySse, wrap } from '../middleware/auth.js';
import { hub } from '../wa/hub.js';
import { ownerPhones, settingsOf } from '../services/notify.js';
import { jidFromPhone, normPhone } from '../util.js';
import { config } from '../config.js';

// Mounted at /api/whatsapp (tenant from token) and /api/tenants/:tenantId/whatsapp (explicit id, must match - AC-19).
const r = Router({ mergeParams: true });
const owners = requireAuth(['owner', 'admin']);
const anyUser = requireAuth(['owner', 'staff', 'admin']);

function scope(req, res, next) {
  const explicit = req.params.tenantId;
  if (req.user.role === 'admin') {
    if (!explicit || !mongoose.isValidObjectId(explicit)) return res.status(400).json({ error: 'tenantId required' });
    req.wid = String(explicit);
  } else {
    if (explicit && explicit !== String(req.user.tenantId)) return res.status(403).json({ error: 'Access denied' });
    req.wid = String(req.user.tenantId);
  }
  next();
}
const guard = (mw) => [mw, scope];

async function activeTenant(req, res) {
  const t = await Tenant.findById(req.wid).lean();
  if (!t) { res.status(404).json({ error: 'Tenant not found' }); return null; }
  if (t.status !== 'active') { res.status(403).json({ error: 'Tenant is not active' }); return null; }
  return t;
}

r.get('/status', ...guard(anyUser), wrap(async (req, res) => {
  const t = await Tenant.findById(req.wid).select('riskAcceptedAt status').lean();
  res.json({ ...(await hub.getStatus(req.wid)), riskAcceptedAt: t?.riskAcceptedAt || null, tenantStatus: t?.status, provider: config.provider });
}));

r.post('/risk-accept', ...guard(owners), wrap(async (req, res) => {
  await Tenant.updateOne({ _id: req.wid }, { $set: { riskAcceptedAt: new Date(), riskAcceptedBy: req.user.email } });
  res.json({ ok: true });
}));

r.post('/connect', ...guard(owners), wrap(async (req, res) => {
  const t = await activeTenant(req, res); if (!t) return;
  if (!t.riskAcceptedAt) return res.status(412).json({ error: 'Please accept the unofficial-connection risk notice first' }); // FR-W17
  const b = z.object({ pairingPhone: z.string().regex(/^\+?\d{8,15}$/).optional(), fresh: z.boolean().optional() }).parse(req.body || {});
  try {
    const out = await hub.connect(req.wid, { pairingPhone: b.pairingPhone ? normPhone(b.pairingPhone) : undefined, fresh: b.fresh });
    res.status(202).json(out);
  } catch (e) {
    if (e.code === 'LEASE_HELD') return res.status(409).json({ error: 'Session is active on another worker. Try again in a few seconds.' });
    throw e;
  }
}));

r.post('/disconnect', ...guard(owners), wrap(async (req, res) => { await hub.disconnect(req.wid); res.json({ ok: true }); }));
r.post('/pause', ...guard(owners), wrap(async (req, res) => { await hub.setPaused(req.wid, true); res.json({ ok: true }); }));
r.post('/resume', ...guard(owners), wrap(async (req, res) => { await hub.setPaused(req.wid, false); res.json({ ok: true }); }));
r.post('/outbound/resume', ...guard(owners), wrap(async (req, res) => { hub.resumeOutbound(req.wid); res.json({ ok: true }); }));

r.post('/logout', ...guard(owners), wrap(async (req, res) => {
  if (req.body?.confirm !== true) return res.status(400).json({ error: 'Confirmation required' });
  await hub.logout(req.wid);
  res.json({ ok: true });
}));

r.post('/test', ...guard(owners), wrap(async (req, res) => {
  const t = await Tenant.findById(req.wid).lean();
  const phones = await ownerPhones(t);
  if (!phones.length) return res.status(400).json({ error: 'No owner number configured (Settings)' });
  const out = await hub.send(req.wid, jidFromPhone(phones[0]), `✅ Test message from ${t.name}. WhatsApp connection is working.`, { kind: 'system' });
  if (!out.ok) return res.status(502).json({ error: out.error });
  res.json({ ok: true, to: phones[0] });
}));

r.get('/events', ...guard(anyUser), wrap(async (req, res) => {
  const items = await WaEvent.find({ tenantId: req.wid }).sort({ createdAt: -1 }).limit(Math.min(Number(req.query.limit) || 50, 200)).lean();
  res.json({ items });
}));

// EventSource cannot set headers, so a short-lived single-purpose token is exchanged first.
r.post('/stream-token', ...guard(owners), wrap(async (req, res) => {
  res.json({ token: signSseToken(req.user, req.wid) });
}));

r.get('/stream', wrap(async (req, res) => {
  let p;
  try { p = verifySse(String(req.query.token || '')); } catch { return res.status(401).end(); }
  const explicit = req.params.tenantId;
  if (explicit && explicit !== p.tid) return res.status(403).end(); // AC-19
  const tid = p.tid;
  const user = await User.findById(p.sub).lean();
  if (!user || !user.active || (user.role !== 'admin' && String(user.tenantId) !== tid)) return res.status(403).end();

  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
  send({ type: 'hello', ...(await hub.getStatus(tid)) });
  const unsub = hub.subscribe(tid, send);
  const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
  req.on('close', () => { clearInterval(ping); unsub(); });
}));

export default r;
