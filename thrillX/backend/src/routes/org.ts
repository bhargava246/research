import type { FastifyInstance } from 'fastify';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { col } from '../db.js';
import { assertTripAccess, canAccessConversation, isCaptain, staff, staffOf, tenantOf } from '../auth.js';
import { HttpError, normalizePhone, oid, tryOid } from '../lib/util.js';
import { bodyOf, queryOf } from './helpers.js';
import { audit } from '../lib/audit.js';
import { encrypt } from '../lib/crypto.js';
import { dailyCap, istDateKey, warmupActive } from '../services/antiban.js';
import { enqueueOutbound, getConversation, recordMessage, sendText, upsertCustomer } from '../services/messaging.js';
import { signedUrl } from '../lib/storage.js';
import { runBot } from '../bot/orchestrator.js';
import { seedTemplates } from '../services/templates.js';

const owner = staff('owner');
const anyStaff = staff('owner', 'captain');

export async function orgRoutes(app: FastifyInstance) {
  // ---------------- WhatsApp connection (S-03) ----------------
  app.get('/whatsapp/status', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const [s, tenant] = await Promise.all([col.sessions().findOne({ tenant_id: t }, { projection: { authStateEnc: 0 } }), col.tenants().findOne({ _id: t })]);
    const sentToday = s && s.daily_date === istDateKey() ? s.daily_sent : 0;
    return {
      status: s?.status ?? 'disconnected', qr: s?.qr, pairingCode: s?.pairingCode, number: s?.number, lastSeen: s?.last_seen, paused: !!s?.paused, needsManualResume: !!s?.needsManualResume,
      botEnabled: tenant?.settings.botEnabled ?? false, dailySent: sentToday, dailyCap: tenant ? dailyCap(tenant, s ?? null) : 0, warmup: warmupActive(s ?? null), linkedAt: s?.linkedAt, disconnects: (s?.disconnects ?? []).slice(-10),
      queuePending: await col.outbound().countDocuments({ tenant_id: t, status: 'pending' }), queueBlocked: await col.outbound().countDocuments({ tenant_id: t, status: { $in: ['blocked', 'dead'] }, createdAt: { $gt: new Date(Date.now() - 7 * 86400_000) } }),
    };
  });
  app.post('/whatsapp/connect', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const { phone } = bodyOf(req, z.object({ phone: z.string().optional() }));
    await col.commands().insertOne({ _id: new ObjectId(), tenant_id: t, cmd: phone ? 'pair' : 'connect', phone: phone ? normalizePhone(phone) : undefined, status: 'pending', createdAt: new Date() });
    await col.sessions().updateOne({ tenant_id: t }, { $set: { status: 'connecting', updatedAt: new Date() }, $unset: { qr: '', pairingCode: '' }, $setOnInsert: { _id: new ObjectId(), daily_sent: 0, daily_date: istDateKey(), paused: false, disconnects: [] } }, { upsert: true });
    return { requested: true };
  });
  app.post('/whatsapp/disconnect', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    await col.commands().insertOne({ _id: new ObjectId(), tenant_id: t, cmd: 'disconnect', status: 'pending', createdAt: new Date() });
    await audit(t, staffOf(req).userId, 'whatsapp.disconnect', 'session');
    return { requested: true };
  });
  app.post('/whatsapp/resume', { preHandler: owner }, async (req) => { // UC-14 step 5: manual confirmation
    const t = tenantOf(req);
    await col.commands().insertOne({ _id: new ObjectId(), tenant_id: t, cmd: 'resume', status: 'pending', createdAt: new Date() });
    await audit(t, staffOf(req).userId, 'whatsapp.resume', 'session');
    return { requested: true };
  });
  app.post('/whatsapp/bot', { preHandler: owner }, async (req) => { // FR-WA-5
    const t = tenantOf(req);
    const { enabled } = bodyOf(req, z.object({ enabled: z.boolean() }));
    await col.tenants().updateOne({ _id: t }, { $set: { 'settings.botEnabled': enabled, ...(enabled ? { 'settings.onboarding.live': true } : {}) } });
    return { enabled };
  });
  app.post('/whatsapp/test-message', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const { phone } = bodyOf(req, z.object({ phone: z.string().min(8) }));
    const tenant = (await col.tenants().findOne({ _id: t }))!;
    const c = await upsertCustomer(t, phone);
    // Test message is explicitly allowed to the organizer's own test number: mark as opted in.
    await col.customers().updateOne({ _id: c._id }, { $set: { opted_in: true } });
    const r = await sendText(tenant, { ...c, opted_in: true }, `✅ TripDesk test message from ${tenant.brand}. Your WhatsApp is connected.`, { sender: 'system', proactive: true, critical: true });
    return r;
  });

  // ---------------- Inbox (S-04) ----------------
  app.get('/inbox', { preHandler: anyStaff }, async (req) => {
    const t = tenantOf(req);
    const q = queryOf(req, z.object({ filter: z.enum(['all', 'unread', 'needs_human', 'payment_pending']).default('all'), search: z.string().optional(), limit: z.coerce.number().max(100).default(50) }));
    const f: Record<string, unknown> = { tenant_id: t };
    if (q.filter === 'unread') f.unread = { $gt: 0 };
    if (q.filter === 'needs_human') f.needsHuman = true;
    if (q.search) {
      const rx = new RegExp(q.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const cids = (await col.customers().find({ tenant_id: t, $or: [{ name: rx }, { phone: rx }] }, { projection: { _id: 1 } }).limit(100).toArray()).map((c) => c._id);
      const mids = (await col.messages().find({ tenant_id: t, text: rx }, { projection: { conversation_id: 1 } }).limit(200).toArray()).map((m) => m.conversation_id);
      f.$or = [{ customer_id: { $in: cids } }, { _id: { $in: mids } }];
    }
    let convs = await col.conversations().find(f as never).sort({ last_message_at: -1 }).limit(q.limit).toArray();
    if (anyStaffRole(req) === 'captain') { // captains: only conversations of customers booked on assigned trips or assigned to them
      const a = staffOf(req);
      const custs = (await col.bookings().find({ tenant_id: t, trip_id: { $in: a.tripIds.map((x) => new ObjectId(x)) } }, { projection: { customer_id: 1 } }).toArray()).map((b) => String(b.customer_id));
      convs = convs.filter((c) => String(c.assigned_to) === String(a.userId) || custs.includes(String(c.customer_id)));
    }
    const customers = await col.customers().find({ _id: { $in: convs.map((c) => c.customer_id) } }).toArray();
    const cm = new Map(customers.map((c) => [String(c._id), c]));
    const pend = new Set((await col.leads().find({ tenant_id: t, stage: 'payment_pending', customer_id: { $in: convs.map((c) => c.customer_id) } }).toArray()).map((l) => String(l.customer_id)));
    let out = convs.map((c) => ({ ...c, customer: cm.get(String(c.customer_id)), paymentPending: pend.has(String(c.customer_id)) }));
    if (q.filter === 'payment_pending') out = out.filter((c) => c.paymentPending);
    return out;
  });
  const anyStaffRole = (req: any) => staffOf(req).role;

  async function convOf(req: any) {
    const t = tenantOf(req);
    const c = await col.conversations().findOne({ _id: oid(req.params.id), tenant_id: t });
    if (!c) throw new HttpError(404, 'Conversation not found');
    const a = staffOf(req);
    if (a.role !== 'owner') { // captains: only conversations of travelers on their assigned trips (or assigned to them)
      const trips = (await col.bookings().find({ tenant_id: t, customer_id: c.customer_id }, { projection: { trip_id: 1 } }).toArray()).map((b) => String(b.trip_id));
      if (!canAccessConversation(a, c, trips)) throw new HttpError(403, 'Not your conversation');
    }
    return c;
  }
  app.get('/inbox/:id', { preHandler: anyStaff }, async (req) => {
    const c = await convOf(req);
    const t = tenantOf(req);
    const [customer, messages, leads, bookings] = await Promise.all([
      col.customers().findOne({ _id: c.customer_id }),
      col.messages().find({ conversation_id: c._id }).sort({ timestamp: 1 }).limit(500).toArray(),
      col.leads().find({ tenant_id: t, customer_id: c.customer_id }).sort({ createdAt: -1 }).toArray(),
      col.bookings().find({ tenant_id: t, customer_id: c.customer_id }).sort({ createdAt: -1 }).toArray(),
    ]);
    const trips = await col.trips().find({ _id: { $in: [...leads.map((l) => l.trip_id), ...bookings.map((b) => b.trip_id)].filter(Boolean) as ObjectId[] } }, { projection: { title: 1, start_date: 1 } }).toArray();
    await col.conversations().updateOne({ _id: c._id }, { $set: { unread: 0 } });
    return {
      conversation: c, customer, leads: isCaptain(staffOf(req)) ? [] : leads, bookings: bookings.map((b) => ({ ...b, portalToken: undefined, ...(isCaptain(staffOf(req)) ? { amount_paid: undefined, amount_total: undefined, amount_refunded: undefined } : {}) })), trips,
      messages: messages.map((m) => ({ ...m, mediaUrl: m.media_key ? signedUrl(m.media_key, 900, m.media_name) : undefined })),
    };
  });
  app.post('/inbox/:id/send', { preHandler: anyStaff }, async (req) => {
    const c = await convOf(req);
    const a = staffOf(req);
    const { text } = bodyOf(req, z.object({ text: z.string().trim().min(1).max(3000) }));
    const [tenant, customer] = await Promise.all([col.tenants().findOne({ _id: c.tenant_id }), col.customers().findOne({ _id: c.customer_id })]);
    // FR-INB-3: replying pauses the bot on this thread
    await col.conversations().updateOne({ _id: c._id }, { $set: { status: 'human', needsHuman: false, ...(c.assigned_to ? {} : { assigned_to: a.userId }) } });
    const r = await enqueueOutbound(tenant!, customer!, { kind: 'text', text }, { sender: 'human', sentBy: a.userId, throwOnBlock: true });
    return r;
  });
  app.post('/inbox/:id/takeover', { preHandler: anyStaff }, async (req) => { const c = await convOf(req); await col.conversations().updateOne({ _id: c._id }, { $set: { status: 'human', assigned_to: staffOf(req).userId } }); return { ok: true }; });
  app.post('/inbox/:id/handback', { preHandler: anyStaff }, async (req) => { // FR-INB-4
    const c = await convOf(req);
    await col.conversations().updateOne({ _id: c._id }, { $set: { status: 'bot', needsHuman: false, failedClarifications: 0 }, $unset: { holdingSentAt: '', handoffAt: '', botState: '' } });
    return { ok: true };
  });
  app.post('/inbox/:id/close', { preHandler: anyStaff }, async (req) => { const c = await convOf(req); await col.conversations().updateOne({ _id: c._id }, { $set: { status: 'closed', needsHuman: false } }); return { ok: true }; });
  app.post('/inbox/:id/assign', { preHandler: owner }, async (req) => {
    const c = await convOf(req);
    const { userId } = bodyOf(req, z.object({ userId: z.string().nullable() }));
    if (userId && !(await col.users().findOne({ _id: oid(userId), tenant_id: c.tenant_id }))) throw new HttpError(404, 'User not found');
    await col.conversations().updateOne({ _id: c._id }, { $set: { assigned_to: userId ? oid(userId) : null } });
    return { ok: true };
  });
  app.post('/inbox/:id/notes', { preHandler: anyStaff }, async (req) => { // FR-INB-6
    const c = await convOf(req);
    const { text } = bodyOf(req, z.object({ text: z.string().trim().min(1).max(2000) }));
    await col.conversations().updateOne({ _id: c._id }, { $push: { internalNotes: { by: staffOf(req).userId, text, at: new Date() } } });
    return { ok: true };
  });

  // Quick replies (FR-INB-7)
  app.get('/quick-replies', { preHandler: anyStaff }, async (req) => col.templates().find({ tenant_id: tenantOf(req), kind: 'quick' }).toArray());
  app.post('/quick-replies', { preHandler: anyStaff }, async (req) => {
    const b = bodyOf(req, z.object({ name: z.string().min(1).max(40), body: z.string().min(1).max(1000) }));
    const doc = { _id: new ObjectId(), tenant_id: tenantOf(req), name: b.name, body: b.body, variables: [], kind: 'quick' as const };
    await col.templates().insertOne(doc); return doc;
  });
  app.delete('/quick-replies/:id', { preHandler: anyStaff }, async (req) => { await col.templates().deleteOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req), kind: 'quick' }); return { ok: true }; });

  // ---------------- Bot & Knowledge base (S-12) ----------------
  app.get('/kb/faqs', { preHandler: owner }, async (req) => col.faqs().find({ tenant_id: tenantOf(req) }).sort({ createdAt: 1 }).toArray());
  app.post('/kb/faqs', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const b = bodyOf(req, z.object({ question: z.string().min(2).max(300), answer: z.string().min(1).max(2000), category: z.enum(['faq', 'policy', 'packing', 'safety']).default('faq') }));
    const doc = { _id: new ObjectId(), tenant_id: t, ...b, createdAt: new Date() };
    await col.faqs().insertOne(doc);
    await col.tenants().updateOne({ _id: t }, { $set: { 'settings.onboarding.faq': true } });
    return doc;
  });
  app.put('/kb/faqs/:id', { preHandler: owner }, async (req) => {
    const b = bodyOf(req, z.object({ question: z.string().min(2).max(300), answer: z.string().min(1).max(2000), category: z.enum(['faq', 'policy', 'packing', 'safety']) }));
    await col.faqs().updateOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) }, { $set: b }); return { ok: true };
  });
  app.delete('/kb/faqs/:id', { preHandler: owner }, async (req) => { await col.faqs().deleteOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) }); return { ok: true }; });

  // "Test the bot" sandbox (FR-KB-4): runs the real bot in dry-run mode, nothing is sent or booked.
  app.post('/bot/test', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const b = bodyOf(req, z.object({ text: z.string().min(1).max(500), state: z.any().optional(), lang: z.string().optional() }));
    const tenant = (await col.tenants().findOne({ _id: t }))!;
    const sandboxCustomer = { _id: new ObjectId(), tenant_id: t, phone: '910000000000', tags: [], opted_in: false, opted_out: false, notes: '', createdAt: new Date(), name: undefined } as any;
    const conv = { _id: new ObjectId(), tenant_id: t, customer_id: sandboxCustomer._id, status: 'bot', needsHuman: false, last_message_at: new Date(), last_message_preview: '', unread: 0, internalNotes: [], failedClarifications: b.state?.failedClarifications ?? 0, lang: b.lang, botState: b.state?.botState ? { ...b.state.botState, updatedAt: new Date() } : undefined } as any;
    const r = await runBot({ tenant, customer: sandboxCustomer, conv, text: b.text, dryRun: true });
    const isClarify = r.log.intent === 'unknown' && !r.handoff;
    await col.tenants().updateOne({ _id: t }, { $set: { 'settings.onboarding.testedBot': true } });
    return { replies: r.texts, docs: r.docKeys?.map((d) => d.filename), log: r.log, handoff: r.handoff, state: { botState: r.state === null ? undefined : r.state ?? conv.botState, failedClarifications: isClarify ? conv.failedClarifications + 1 : 0 }, lang: r.lang };
  });
  // Review queue (FR-BOT-9 / S-12)
  app.get('/bot/review', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const [unanswered, answers] = await Promise.all([
      col.unanswered().find({ tenant_id: t, resolved: false }).sort({ createdAt: -1 }).limit(100).toArray(),
      col.messages().find({ tenant_id: t, sender: 'bot', 'botMeta.intent': { $exists: true } }).sort({ timestamp: -1 }).limit(100).toArray(),
    ]);
    return { unanswered, answers };
  });
  app.post('/bot/review/unanswered/:id', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const b = bodyOf(req, z.object({ answer: z.string().max(2000).optional(), addToKb: z.boolean().default(false) }));
    const q = await col.unanswered().findOne({ _id: oid((req.params as any).id), tenant_id: t });
    if (!q) throw new HttpError(404, 'Not found');
    if (b.addToKb && b.answer) await col.faqs().insertOne({ _id: new ObjectId(), tenant_id: t, question: q.question, answer: b.answer, category: 'faq', createdAt: new Date() });
    await col.unanswered().updateOne({ _id: q._id }, { $set: { resolved: true, answer: b.answer, addToKb: b.addToKb } });
    return { ok: true };
  });
  app.post('/bot/review/answers/:id/correct', { preHandler: owner }, async (req) => { // FR-BOT-9 corrections feed the KB
    const t = tenantOf(req);
    const b = bodyOf(req, z.object({ correction: z.string().min(1).max(2000), question: z.string().max(300).optional() }));
    const m = await col.messages().findOne({ _id: oid((req.params as any).id), tenant_id: t, sender: 'bot' });
    if (!m) throw new HttpError(404, 'Not found');
    await col.messages().updateOne({ _id: m._id }, { $set: { 'botMeta.corrected': b.correction } });
    if (b.question) await col.faqs().insertOne({ _id: new ObjectId(), tenant_id: t, question: b.question, answer: b.correction, category: 'faq', createdAt: new Date() });
    return { ok: true };
  });

  // ---------------- Settings (S-15), Team (S-14) ----------------
  app.get('/settings', { preHandler: owner }, async (req) => {
    const tn = (await col.tenants().findOne({ _id: tenantOf(req) }))!;
    const g = tn.settings.paymentGateway;
    return { ...tn, settings: { ...tn.settings, paymentGateway: { provider: g?.provider, keyId: g?.keyId, hasSecret: !!g?.keySecretEnc, hasWebhookSecret: !!g?.webhookSecretEnc } }, webhookUrl: `${process.env.PUBLIC_API_URL ?? ''}/webhooks/razorpay/${tn._id}` };
  });
  app.put('/settings', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const b = bodyOf(req, z.object({
      name: z.string().min(2).max(80).optional(), brand: z.string().min(2).max(80).optional(), logoUrl: z.string().url().max(500).optional().or(z.literal('')),
      botTone: z.enum(['friendly', 'formal', 'casual']).optional(), botLanguage: z.enum(['auto', 'en', 'hi', 'hinglish']).optional(), greeting: z.string().max(500).optional(),
      workingHours: z.object({ enabled: z.boolean(), start: z.number().min(0).max(23), end: z.number().min(0).max(24) }).optional(),
      holdMinutes: z.number().min(5).max(1440).optional(), dailyCap: z.number().min(1).max(1000).nullable().optional(), minGapMs: z.number().min(1000).max(60000).optional(),
      alertEmail: z.string().email().optional().or(z.literal('')), holdingMessageMinutes: z.number().min(1).max(240).optional(), botBookingMode: z.enum(['auto', 'review']).optional(),
      gateway: z.object({ provider: z.enum(['mock', 'razorpay']), keyId: z.string().optional(), keySecret: z.string().optional(), webhookSecret: z.string().optional() }).optional(),
    }));
    const set: Record<string, unknown> = {};
    for (const k of ['name', 'brand', 'logoUrl'] as const) if (b[k] !== undefined) set[k] = b[k];
    for (const k of ['botTone', 'botLanguage', 'greeting', 'workingHours', 'holdMinutes', 'dailyCap', 'minGapMs', 'alertEmail', 'holdingMessageMinutes', 'botBookingMode'] as const) if (b[k] !== undefined) set[`settings.${k}`] = b[k];
    if (b.gateway) {
      set['settings.paymentGateway.provider'] = b.gateway.provider;
      if (b.gateway.keyId !== undefined) set['settings.paymentGateway.keyId'] = b.gateway.keyId;
      if (b.gateway.keySecret) set['settings.paymentGateway.keySecretEnc'] = encrypt(b.gateway.keySecret);
      if (b.gateway.webhookSecret) set['settings.paymentGateway.webhookSecretEnc'] = encrypt(b.gateway.webhookSecret);
    }
    if (Object.keys(set).length) await col.tenants().updateOne({ _id: t }, { $set: set });
    await audit(t, staffOf(req).userId, 'settings.update', 'tenant', String(t), { keys: Object.keys(set) });
    return { ok: true };
  });
  app.get('/onboarding', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const tn = (await col.tenants().findOne({ _id: t }))!;
    const [trips, faqs] = await Promise.all([col.trips().countDocuments({ tenant_id: t, published: true }), col.faqs().countDocuments({ tenant_id: t })]);
    const o = tn.settings.onboarding;
    return { steps: [
      { key: 'whatsapp', label: 'Connect WhatsApp', done: o.whatsapp || tn.whatsapp_status === 'connected', href: '/whatsapp' },
      { key: 'trip', label: 'Add & publish your first trip', done: trips > 0, href: '/trips/new' },
      { key: 'faq', label: 'Add FAQs and policies', done: faqs > 0, href: '/bot' },
      { key: 'testedBot', label: 'Test the bot', done: o.testedBot, href: '/bot' },
      { key: 'live', label: 'Go live (turn the bot on)', done: tn.settings.botEnabled, href: '/whatsapp' },
    ] };
  });
  app.get('/audit', { preHandler: owner }, async (req) => col.audit().find({ tenant_id: tenantOf(req) }).sort({ timestamp: -1 }).limit(200).toArray());

  app.get('/team', { preHandler: owner }, async (req) => col.users().find({ tenant_id: tenantOf(req) }).sort({ createdAt: 1 }).toArray());
  app.post('/team', { preHandler: owner }, async (req) => { // FR-AUTH-4: invite by phone/email; they sign in with OTP
    const t = tenantOf(req);
    const b = bodyOf(req, z.object({ name: z.string().min(1).max(80), phone: z.string().optional(), email: z.string().email().optional(), role: z.enum(['owner', 'captain']).default('captain'), tripIds: z.array(z.string()).default([]) }));
    if (!b.phone && !b.email) throw new HttpError(400, 'Phone or email required');
    const doc = { _id: new ObjectId(), tenant_id: t, name: b.name, role: b.role, tripIds: b.tripIds.map(oid), createdAt: new Date(), ...(b.phone ? { phone: normalizePhone(b.phone) } : {}), ...(b.email ? { email: b.email.toLowerCase() } : {}) };
    await col.users().insertOne(doc as never);
    await audit(t, staffOf(req).userId, 'team.invite', 'user', String(doc._id));
    return doc;
  });
  app.put('/team/:id', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const b = bodyOf(req, z.object({ role: z.enum(['owner', 'captain']).optional(), tripIds: z.array(z.string()).optional(), disabled: z.boolean().optional(), name: z.string().optional() }));
    const id = oid((req.params as any).id);
    if (String(id) === String(staffOf(req).userId) && (b.disabled || (b.role && b.role !== 'owner'))) throw new HttpError(400, 'You cannot demote or disable yourself');
    const set: Record<string, unknown> = { ...b }; if (b.tripIds) set.tripIds = b.tripIds.map(oid);
    await col.users().updateOne({ _id: id, tenant_id: t }, { $set: set });
    return { ok: true };
  });
  app.delete('/team/:id', { preHandler: owner }, async (req) => {
    const id = oid((req.params as any).id);
    if (String(id) === String(staffOf(req).userId)) throw new HttpError(400, 'You cannot remove yourself');
    await col.users().deleteOne({ _id: id, tenant_id: tenantOf(req) }); return { ok: true };
  });
  void assertTripAccess; void tryOid; void getConversation; void recordMessage; void seedTemplates;
}
