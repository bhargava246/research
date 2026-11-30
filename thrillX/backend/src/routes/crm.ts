import type { FastifyInstance } from 'fastify';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { col } from '../db.js';
import { staff, staffOf, tenantOf } from '../auth.js';
import { HttpError, oid, normalizePhone } from '../lib/util.js';
import { bodyOf, queryOf } from './helpers.js';
import { audit } from '../lib/audit.js';
import { toCsv } from '../lib/csv.js';
import { sendCsv } from './trips.js';
import { broadcastSafety, istDateKey, vary } from '../services/antiban.js';
import { renderTemplate, DEFAULT_TEMPLATES } from '../services/templates.js';
import { baseVars } from '../services/notify.js';
import { upsertCustomer } from '../services/messaging.js';
import { upsertLeadStage } from '../services/leads.js';
import { requireFeature } from '../services/features.js';

const owner = staff('owner');

export async function crmRoutes(app: FastifyInstance) {
  // ---------- Leads pipeline (S-05) ----------
  app.get('/leads', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const q = queryOf(req, z.object({ tripId: z.string().optional(), source: z.string().optional(), days: z.coerce.number().optional() }));
    const f: Record<string, unknown> = { tenant_id: t };
    if (q.tripId) f.trip_id = oid(q.tripId); if (q.source) f.source = q.source; if (q.days) f.createdAt = { $gt: new Date(Date.now() - q.days * 86400_000) };
    const leads = await col.leads().find(f as never).sort({ updatedAt: -1 }).limit(500).toArray();
    const [cs, trips, convs] = await Promise.all([
      col.customers().find({ _id: { $in: leads.map((l) => l.customer_id) } }).toArray(),
      col.trips().find({ _id: { $in: leads.map((l) => l.trip_id).filter(Boolean) as ObjectId[] } }, { projection: { title: 1 } }).toArray(),
      col.conversations().find({ tenant_id: t, customer_id: { $in: leads.map((l) => l.customer_id) } }).toArray(),
    ]);
    const cm = new Map(cs.map((c) => [String(c._id), c])), tm = new Map(trips.map((x) => [String(x._id), x.title])), vm = new Map(convs.map((c) => [String(c.customer_id), c]));
    return leads.map((l) => ({ ...l, customer: cm.get(String(l.customer_id)), tripTitle: l.trip_id ? tm.get(String(l.trip_id)) : undefined, conversationId: vm.get(String(l.customer_id))?._id, lastMessage: vm.get(String(l.customer_id))?.last_message_preview, ageHours: Math.round((Date.now() - l.createdAt.getTime()) / 3600_000) }));
  });
  app.post('/leads/:id/stage', { preHandler: owner }, async (req) => {
    const { stage } = bodyOf(req, z.object({ stage: z.enum(['new', 'engaged', 'payment_pending', 'booked', 'lost']) }));
    const r = await col.leads().updateOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) }, { $set: { stage, updatedAt: new Date() } });
    if (!r.matchedCount) throw new HttpError(404, 'Lead not found'); return { ok: true };
  });
  app.put('/leads/:id', { preHandler: owner }, async (req) => {
    const b = bodyOf(req, z.object({ source: z.string().max(40).optional(), trip_id: z.string().nullable().optional() }));
    const set: Record<string, unknown> = { updatedAt: new Date() }; if (b.source !== undefined) set.source = b.source; if (b.trip_id !== undefined) set.trip_id = b.trip_id ? oid(b.trip_id) : null;
    await col.leads().updateOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) }, { $set: set }); return { ok: true };
  });

  // ---------- Customers (S-10) ----------
  app.get('/customers', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const q = queryOf(req, z.object({ search: z.string().optional(), tag: z.string().optional(), notTag: z.string().optional(), optedIn: z.enum(['true', 'false']).optional(), limit: z.coerce.number().max(500).default(200) }));
    const f: Record<string, unknown> = { tenant_id: t };
    if (q.search) { const rx = new RegExp(q.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); f.$or = [{ name: rx }, { phone: rx }]; }
    const tagCond: Record<string, unknown> = {}; if (q.tag) tagCond.$in = [q.tag]; if (q.notTag) tagCond.$nin = [q.notTag];
    if (Object.keys(tagCond).length) f.tags = tagCond; if (q.optedIn) f.opted_in = q.optedIn === 'true';
    const cs = await col.customers().find(f as never).sort({ createdAt: -1 }).limit(q.limit).toArray();
    const bk = await col.bookings().aggregate([{ $match: { tenant_id: t, status: 'confirmed', customer_id: { $in: cs.map((c) => c._id) } } }, { $group: { _id: '$customer_id', trips: { $sum: 1 }, spent: { $sum: '$amount_paid' } } }]).toArray();
    const bm = new Map(bk.map((x) => [String(x._id), x]));
    return cs.map((c) => ({ ...c, trips: bm.get(String(c._id))?.trips ?? 0, spent: bm.get(String(c._id))?.spent ?? 0, repeat: (bm.get(String(c._id))?.trips ?? 0) > 1 }));
  });
  app.get('/customers/tags', { preHandler: owner }, async (req) => {
    const r = await col.customers().aggregate([{ $match: { tenant_id: tenantOf(req) } }, { $unwind: '$tags' }, { $group: { _id: '$tags', n: { $sum: 1 } } }, { $sort: { n: -1 } }]).toArray();
    return r.map((x) => ({ tag: x._id as string, count: x.n as number }));
  });
  app.post('/customers', { preHandler: owner }, async (req) => {
    const b = bodyOf(req, z.object({ name: z.string().max(80).optional(), phone: z.string().min(8).max(20), tags: z.array(z.string().max(40)).default([]), opted_in: z.boolean().default(false) }));
    const c = await upsertCustomer(tenantOf(req), b.phone, b.name);
    await col.customers().updateOne({ _id: c._id }, { $addToSet: { tags: { $each: b.tags } }, ...(b.opted_in ? { $set: { opted_in: true } } : {}) } as never);
    return { ok: true, id: c._id };
  });
  app.get('/customers/:id', { preHandler: owner }, async (req) => { // S-09 / customer profile
    const t = tenantOf(req);
    const c = await col.customers().findOne({ _id: oid((req.params as any).id), tenant_id: t });
    if (!c) throw new HttpError(404, 'Customer not found');
    const [bookings, leads, conv] = await Promise.all([col.bookings().find({ tenant_id: t, customer_id: c._id }).sort({ createdAt: -1 }).toArray(), col.leads().find({ tenant_id: t, customer_id: c._id }).toArray(), col.conversations().findOne({ tenant_id: t, customer_id: c._id })]);
    const trips = await col.trips().find({ _id: { $in: bookings.map((b) => b.trip_id) } }, { projection: { title: 1, start_date: 1 } }).toArray();
    return { customer: c, bookings: bookings.map((b) => ({ ...b, portalToken: undefined, trip: trips.find((x) => String(x._id) === String(b.trip_id)) })), leads, conversationId: conv?._id };
  });
  app.put('/customers/:id', { preHandler: owner }, async (req) => {
    const b = bodyOf(req, z.object({ name: z.string().max(80).optional(), notes: z.string().max(3000).optional(), tags: z.array(z.string().max(40)).max(30).optional(), opted_in: z.boolean().optional() }));
    const set: Record<string, unknown> = { ...b }; if (b.opted_in) set.opted_out = false;
    await col.customers().updateOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) }, { $set: set }); return { ok: true };
  });
  app.get('/customers-export', { preHandler: owner }, async (req, reply) => { // FR-CRM-6
    const t = tenantOf(req);
    const cs = await col.customers().find({ tenant_id: t }).toArray();
    await audit(t, staffOf(req).userId, 'export.customers', 'customer', undefined, { count: cs.length });
    return sendCsv(reply, 'customers.csv', toCsv(cs.map((c) => ({ Name: c.name, Phone: c.phone, Tags: c.tags, 'Opted in': c.opted_in, 'Opted out': c.opted_out, Source: c.source, Notes: c.notes, Created: c.createdAt }))));
  });

  // ---------- Templates (FR-MSG-4) ----------
  app.get('/templates', { preHandler: owner }, async (req) => col.templates().find({ tenant_id: tenantOf(req), kind: { $ne: 'quick' } }).sort({ name: 1 }).toArray());
  app.put('/templates/:id', { preHandler: owner }, async (req) => {
    const b = bodyOf(req, z.object({ name: z.string().min(1).max(80).optional(), body: z.string().min(1).max(1500) }));
    await col.templates().updateOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) }, { $set: { ...b, variables: [...b.body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]) } }); return { ok: true };
  });
  app.post('/templates', { preHandler: owner }, async (req) => {
    const b = bodyOf(req, z.object({ name: z.string().min(1).max(80), body: z.string().min(1).max(1500) }));
    const doc = { _id: new ObjectId(), tenant_id: tenantOf(req), name: b.name, key: `custom_${Date.now()}`, body: b.body, variables: [...b.body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]), kind: 'message' as const };
    await col.templates().insertOne(doc); return doc;
  });
  app.post('/templates/:id/reset', { preHandler: owner }, async (req) => {
    const t = await col.templates().findOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) });
    const d = DEFAULT_TEMPLATES.find((x) => x.key === t?.key); if (!t || !d) throw new HttpError(404, 'No default for this template');
    await col.templates().updateOne({ _id: t._id }, { $set: { body: d.body } }); return { ok: true };
  });
  app.delete('/templates/:id', { preHandler: owner }, async (req) => { await col.templates().deleteOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req), system: { $ne: true } }); return { ok: true }; });

  // ---------- Broadcasts (S-11, UC-12): opt-in only, throttled, capped ----------
  const audienceSchema = z.object({ type: z.enum(['trip', 'tag']), value: z.string().min(1) });
  async function audience(t: ObjectId, a: z.infer<typeof audienceSchema>) {
    if (a.type === 'tag') return col.customers().find({ tenant_id: t, tags: a.value, opted_in: true, opted_out: false }).toArray();
    const bk = await col.bookings().find({ tenant_id: t, trip_id: oid(a.value), status: 'confirmed' }).toArray();
    return col.customers().find({ _id: { $in: bk.map((b) => b.customer_id) }, opted_out: false }).toArray();
  }
  app.post('/broadcasts/preview', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    await requireFeature(t, 'broadcasts');
    const b = bodyOf(req, z.object({ audience: audienceSchema, body: z.string().min(1).max(1000), tripId: z.string().optional() }));
    const [tenant, session, recipients] = await Promise.all([col.tenants().findOne({ _id: t }), col.sessions().findOne({ tenant_id: t }), audience(t, b.audience)]);
    const sentToday = session && session.daily_date === istDateKey() ? session.daily_sent : 0;
    const trip = b.tripId ? await col.trips().findOne({ _id: oid(b.tripId), tenant_id: t }) : null;
    const sample = recipients[0];
    const rendered = sample && trip ? await renderTemplate(t, 'announcement', { ...baseVars(tenant!, trip, sample), text: b.body }) : b.body.replace(/\{\{\s*name\s*\}\}/g, sample?.name?.split(' ')[0] ?? 'there').replace(/\{\{\s*brand\s*\}\}/g, tenant!.brand);
    const block = broadcastSafety(recipients.length, tenant!, session, sentToday);
    return { recipients: recipients.length, preview: rendered, warning: block, safe: !block, optOutCount: await col.customers().countDocuments({ tenant_id: t, opted_out: true }) };
  });
  app.post('/broadcasts', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    await requireFeature(t, 'broadcasts');
    const b = bodyOf(req, z.object({ name: z.string().min(1).max(80), audience: audienceSchema, body: z.string().min(1).max(1000), tripId: z.string().optional(), send_at: z.coerce.date().optional() }));
    const [tenant, session, recipients] = await Promise.all([col.tenants().findOne({ _id: t }), col.sessions().findOne({ tenant_id: t }), audience(t, b.audience)]);
    if (!recipients.length) throw new HttpError(400, 'No eligible recipients (opted-in, not opted-out)');
    const sentToday = session && session.daily_date === istDateKey() ? session.daily_sent : 0;
    const block = broadcastSafety(recipients.length, tenant!, session, sentToday);
    if (block) throw new HttpError(422, block);
    if (!b.body.toLowerCase().includes('stop') && b.audience.type === 'tag') b.body += '\n(Reply STOP to opt out)';
    const trip = b.tripId ? await col.trips().findOne({ _id: oid(b.tripId), tenant_id: t }) : null;
    const bid = new ObjectId();
    await col.broadcasts().insertOne({ _id: bid, tenant_id: t, name: b.name, body: b.body, audience: b.audience, recipients: recipients.length, createdAt: new Date(), by: staffOf(req).userId, status: 'scheduled' });
    // Throttle: spread sends across time with random gaps (min gap enforced again by the gateway).
    let at = (b.send_at ?? new Date()).getTime();
    for (const c of recipients) {
      const body = trip ? await renderTemplate(t, 'announcement', { ...baseVars(tenant!, trip, c), text: b.body }) : b.body.replace(/\{\{\s*name\s*\}\}/g, c.name?.split(' ')[0] ?? 'there').replace(/\{\{\s*brand\s*\}\}/g, tenant!.brand);
      await col.scheduled().insertOne({ _id: new ObjectId(), tenant_id: t, customer_id: c._id, trip_id: trip?._id, template_key: 'broadcast', body: vary(body), send_at: new Date(at), status: 'pending', kind: 'broadcast', broadcast_id: bid, dedupeKey: `bc:${bid}:${c._id}` });
      at += 6000 + Math.random() * 14000;
    }
    await audit(t, staffOf(req).userId, 'broadcast.create', 'broadcast', String(bid), { recipients: recipients.length });
    return { id: bid, recipients: recipients.length, estimatedMinutes: Math.ceil((at - Date.now()) / 60000) };
  });
  app.get('/broadcasts', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    await requireFeature(t, 'broadcasts');
    const bs = await col.broadcasts().find({ tenant_id: t }).sort({ createdAt: -1 }).limit(50).toArray();
    const stats = await col.scheduled().aggregate([{ $match: { broadcast_id: { $in: bs.map((b) => b._id) } } }, { $group: { _id: { b: '$broadcast_id', s: '$status' }, n: { $sum: 1 } } }]).toArray();
    return bs.map((b) => ({ ...b, stats: Object.fromEntries(stats.filter((s) => String(s._id.b) === String(b._id)).map((s) => [s._id.s, s.n])) }));
  });
  app.get('/broadcasts/optouts', { preHandler: owner }, async (req) => { await requireFeature(tenantOf(req), 'broadcasts'); return col.customers().find({ tenant_id: tenantOf(req), opted_out: true }, { projection: { name: 1, phone: 1 } }).toArray(); });
  app.get('/delivery-log', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const [msgs, queue] = await Promise.all([
      col.messages().find({ tenant_id: t, direction: 'out', sender: 'system' }).sort({ timestamp: -1 }).limit(100).toArray(),
      col.outbound().find({ tenant_id: t, status: { $in: ['blocked', 'dead'] } }).sort({ createdAt: -1 }).limit(50).toArray(),
    ]);
    const cs = new Map((await col.customers().find({ _id: { $in: [...msgs.map((m) => undefined), ...queue.map((q) => q.customer_id)].filter(Boolean) as ObjectId[] } }).toArray()).map((c) => [String(c._id), c]));
    return { messages: msgs, failed: queue.map((q) => ({ ...q, customer: q.customer_id && cs.get(String(q.customer_id)) })) };
  });
  void normalizePhone; void upsertLeadStage;
}
