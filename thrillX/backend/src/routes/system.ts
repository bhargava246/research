import type { FastifyInstance } from 'fastify';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { config, isProd } from '../config.js';
import { col } from '../db.js';
import { staff, tenantOf } from '../auth.js';
import { HttpError, log, oid, normalizePhone } from '../lib/util.js';
import { bodyOf } from './helpers.js';
import { getFile, mimeOfKey, verifySigned } from '../lib/storage.js';
import { hmacHex } from '../lib/crypto.js';
import { gatewayFor } from '../services/gateway-pay.js';
import { applyPayment } from '../services/bookings.js';
import { alertOrganizer } from '../services/notify.js';
import { istDateKey } from '../services/antiban.js';
import { money } from '../lib/util.js';

export async function handleGatewayEvent(tenantId: ObjectId, raw: string, signature: string, eventId: string | undefined) {
  const tenant = await col.tenants().findOne({ _id: tenantId });
  if (!tenant) throw new HttpError(404, 'Unknown tenant');
  if (!signature || !gatewayFor(tenant).verifyWebhook(raw, signature)) throw new HttpError(401, 'Invalid signature'); // FR-PAY-2
  const evt = JSON.parse(raw);
  const eid = eventId || `${evt.event}:${evt.payload?.payment?.entity?.id ?? evt.payload?.payment_link?.entity?.id}`;
  try { await col.webhooks().insertOne({ _id: `${tenantId}:${eid}`, provider: 'gateway', receivedAt: new Date(), processed: false }); }
  catch (e: any) { if (e.code === 11000) return { duplicate: true }; throw e; } // idempotent replay
  if (evt.event === 'payment_link.paid' || evt.event === 'payment.captured') {
    const link = evt.payload?.payment_link?.entity; const pay = evt.payload?.payment?.entity;
    const refId = link?.reference_id ?? pay?.notes?.reference_id;
    const p = refId && ObjectId.isValid(refId) ? await col.payments().findOne({ _id: new ObjectId(refId), tenant_id: tenantId }) : null;
    if (!p) { log.warn('webhook for unknown payment', refId); await alertOrganizer(tenantId, 'Unmatched payment webhook', `A payment event arrived that could not be matched (ref ${refId}). Check your gateway dashboard.`); }
    else {
      const paidRupees = pay?.amount ? Math.round(pay.amount / 100) : link?.amount_paid ? Math.round(link.amount_paid / 100) : p.amount;
      if (paidRupees !== p.amount) await alertOrganizer(tenantId, 'Payment amount mismatch', `Expected ${money(p.amount)} but received ${money(paidRupees)} for payment ${p._id}.`);
      await applyPayment(p._id, { gatewayRef: pay?.id, eventId: eid, paidAt: new Date(), amount: paidRupees });
    }
  } else if (evt.event === 'payment.failed') {
    const refId = evt.payload?.payment?.entity?.notes?.reference_id;
    if (refId && ObjectId.isValid(refId)) await col.payments().updateOne({ _id: new ObjectId(refId), tenant_id: tenantId, status: 'pending' }, { $set: { note: 'Last attempt failed' } });
  }
  await col.webhooks().updateOne({ _id: `${tenantId}:${eid}` }, { $set: { processed: true } });
  return { ok: true };
}

export async function systemRoutes(app: FastifyInstance) {
  app.get('/health', async () => ({ ok: true, time: new Date().toISOString() }));

  // Payment webhooks. Needs the raw body for signature verification (see app.ts parser).
  app.post('/webhooks/razorpay/:tenantId', async (req, reply) => {
    const raw = (req as any).rawBody as string;
    const { tenantId } = req.params as { tenantId: string };
    const r = await handleGatewayEvent(oid(tenantId), raw, String(req.headers['x-razorpay-signature'] ?? ''), req.headers['x-razorpay-event-id'] as string | undefined);
    return reply.send(r);
  });

  // Mock payment page for local development (PAYMENT_PROVIDER=mock). Disabled when a tenant uses a real gateway.
  app.get('/mock-pay/:paymentId', async (req, reply) => {
    const p = await col.payments().findOne({ _id: oid((req.params as any).paymentId) });
    if (!p) throw new HttpError(404, 'Payment not found');
    const tenant = (await col.tenants().findOne({ _id: p.tenant_id }))!;
    if (gatewayFor(tenant).name !== 'mock') throw new HttpError(404, 'Not found');
    return reply.type('text/html').send(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>Mock payment</title>
<body style="font-family:system-ui;max-width:380px;margin:60px auto;padding:0 16px;text-align:center"><h2>Mock payment gateway</h2><p>Development only — no real money.</p>
<p style="font-size:32px;margin:12px 0">${money(p.amount)}</p><p>Status: <b>${p.status}</b></p>
<form method=post action="/mock-pay/${p._id}/confirm"><button style="font-size:18px;padding:12px 28px;border-radius:10px;border:0;background:#16a34a;color:#fff" ${p.status === 'paid' ? 'disabled' : ''}>Pay now</button></form></body>`);
  });
  app.post('/mock-pay/:paymentId/confirm', async (req, reply) => {
    const p = await col.payments().findOne({ _id: oid((req.params as any).paymentId) });
    if (!p) throw new HttpError(404, 'Payment not found');
    const tenant = (await col.tenants().findOne({ _id: p.tenant_id }))!;
    if (gatewayFor(tenant).name !== 'mock') throw new HttpError(404, 'Not found');
    // Send a signed webhook through the same code path as a real gateway.
    const raw = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { reference_id: String(p._id), amount_paid: p.amount * 100 } }, payment: { entity: { id: 'mockpay_' + Date.now(), amount: p.amount * 100 } } } });
    await handleGatewayEvent(p.tenant_id, raw, hmacHex(config.payment.webhookSecret, raw), `mock:${p._id}`);
    const b = await col.bookings().findOne({ _id: p.booking_id });
    return reply.redirect(b ? `${config.dashboardUrl}/t/${b.portalToken}` : config.dashboardUrl);
  });

  // Signed, time-limited file access (SRS 10.3).
  app.get('/files', async (req, reply) => {
    const q = req.query as { k?: string; e?: string; s?: string; n?: string };
    if (!verifySigned(q.k ?? '', q.e ?? '', q.s ?? '')) throw new HttpError(403, 'Link expired or invalid');
    const buf = await getFile(q.k!).catch(() => { throw new HttpError(404, 'File not found'); });
    const mime = mimeOfKey(q.k!);
    const safeName = (q.n ?? 'file').replace(/[^\w.\- ]/g, '_');
    return reply.header('content-type', mime).header('content-disposition', `inline; filename="${safeName}"`).header('cache-control', 'private, max-age=300').header('x-content-type-options', 'nosniff').send(buf);
  });

  // Dev helper: simulate an inbound WhatsApp message to your own tenant (also usable in demos).
  if (!isProd) {
    app.post('/dev/simulate-inbound', { preHandler: staff('owner') }, async (req) => {
      const t = tenantOf(req);
      const b = bodyOf(req, z.object({ from: z.string().min(8), text: z.string().max(2000).optional(), name: z.string().optional() }));
      const m = { tenantId: String(t), from: normalizePhone(b.from), waMessageId: `SIM${Date.now()}${Math.random().toString(36).slice(2, 7)}`, type: 'text' as const, text: b.text, timestamp: Date.now(), pushName: b.name };
      await col.inbound().insertOne({ _id: new ObjectId(), tenant_id: t, msg: m, status: 'pending', attempts: 0, createdAt: new Date() });
      return { queued: true, waMessageId: m.waMessageId };
    });
  }

  // ---------- Platform admin console (A-01..A-03) ----------
  const admin = staff('admin');
  app.get('/admin/tenants', { preHandler: admin }, async () => {
    const [tenants, sessions, owners] = await Promise.all([col.tenants().find().sort({ createdAt: -1 }).toArray(), col.sessions().find({}, { projection: { authStateEnc: 0, qr: 0 } }).toArray(), col.users().find({ role: 'owner' }).toArray()]);
    const sm = new Map(sessions.map((s) => [String(s.tenant_id), s])), om = new Map(owners.map((o) => [String(o.tenant_id), o]));
    return tenants.map((t) => ({ _id: t._id, name: t.name, brand: t.brand, plan: t.plan, suspended: !!t.suspended, features: { broadcasts: !!t.settings.features?.broadcasts, travelerExpenses: !!t.settings.features?.travelerExpenses, waitlist: !!t.settings.features?.waitlist }, bookingMode: t.settings.botBookingMode ?? 'review', createdAt: t.createdAt, botEnabled: t.settings.botEnabled, whatsapp_status: sm.get(String(t._id))?.status ?? 'disconnected', owner: om.get(String(t._id)) && { name: om.get(String(t._id))!.name, email: om.get(String(t._id))!.email, phone: om.get(String(t._id))!.phone } }));
  });
  app.put('/admin/tenants/:id', { preHandler: admin }, async (req) => {
    const b = bodyOf(req, z.object({ plan: z.enum(['pilot', 'founding', 'standard']).optional(), suspended: z.boolean().optional(), features: z.object({ broadcasts: z.boolean().optional(), travelerExpenses: z.boolean().optional(), waitlist: z.boolean().optional() }).optional() }));
    const { features, ...rest } = b; const set: Record<string, unknown> = { ...rest };
    for (const [k, v] of Object.entries(features ?? {})) if (v !== undefined) set[`settings.features.${k}`] = v;
    await col.tenants().updateOne({ _id: oid((req.params as any).id) }, { $set: set }); return { ok: true };
  });
  app.get('/admin/sessions', { preHandler: admin }, async () => {
    const [sessions, tenants] = await Promise.all([col.sessions().find({}, { projection: { authStateEnc: 0, qr: 0 } }).toArray(), col.tenants().find({}, { projection: { name: 1 } }).toArray()]);
    const tm = new Map(tenants.map((t) => [String(t._id), t.name]));
    return sessions.map((s) => ({ ...s, tenantName: tm.get(String(s.tenant_id)), flagged: s.status === 'banned' || s.disconnects.filter((d) => d.at.getTime() > Date.now() - 7 * 86400_000).length >= 3 }));
  });
  app.get('/admin/usage', { preHandler: admin }, async () => {
    const since = new Date(Date.now() - 30 * 86400_000);
    const [msgs, llm, docs, photos, tenants, q] = await Promise.all([
      col.messages().aggregate([{ $match: { direction: 'out', timestamp: { $gte: since } } }, { $group: { _id: '$tenant_id', n: { $sum: 1 } } }]).toArray(),
      col.messages().aggregate([{ $match: { sender: 'bot', 'botMeta.llm': true, timestamp: { $gte: since } } }, { $group: { _id: '$tenant_id', n: { $sum: 1 } } }]).toArray(),
      col.documents().aggregate([{ $group: { _id: '$tenant_id', n: { $sum: 1 }, bytes: { $sum: '$size' } } }]).toArray(),
      col.photos().aggregate([{ $group: { _id: '$tenant_id', n: { $sum: 1 } } }]).toArray(),
      col.tenants().find({}, { projection: { name: 1 } }).toArray(),
      Promise.all([col.outbound().countDocuments({ status: 'pending' }), col.outbound().countDocuments({ status: 'dead' }), col.inbound().countDocuments({ status: 'pending' }), col.inbound().countDocuments({ status: 'dead' })]),
    ]);
    const g = (arr: any[], id: ObjectId) => arr.find((x) => String(x._id) === String(id));
    return { today: istDateKey(), queue: { outboundPending: q[0], outboundDead: q[1], inboundPending: q[2], inboundDead: q[3] }, tenants: tenants.map((t) => ({ tenantId: t._id, name: t.name, messagesSent30d: g(msgs, t._id)?.n ?? 0, llmReplies30d: g(llm, t._id)?.n ?? 0, documents: g(docs, t._id)?.n ?? 0, storageBytes: g(docs, t._id)?.bytes ?? 0, photos: g(photos, t._id)?.n ?? 0 })) };
  });
}
