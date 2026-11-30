import type { FastifyInstance } from 'fastify';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { col } from '../db.js';
import { assertTripAccess, isCaptain, staff, staffOf, tenantOf } from '../auth.js';
import { requireFeature } from '../services/features.js';
import { HttpError, oid, fmtDate } from '../lib/util.js';
import { bodyOf, queryOf, readUpload } from './helpers.js';
import { token, decrypt, maskId } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';
import { putFile, signedUrl } from '../lib/storage.js';
import { toCsv } from '../lib/csv.js';
import { settle } from '../services/split.js';
import { seatsAvailable } from '../services/seats.js';
import { cancelBooking, createBooking, createPaymentLink, expireHold, recordManualPayment, recordRefund, transferBooking, balanceDue, applyPayment } from '../services/bookings.js';
import { calcRefund } from '../services/seats.js';
import { enqueueOutbound, sendText, upsertCustomer } from '../services/messaging.js';
import { notifyBooking, portalLink, baseVars } from '../services/notify.js';
import { renderTemplate } from '../services/templates.js';
import { vary } from '../services/antiban.js';
import type { Booking, Trip } from '../types.js';

const owner = staff('owner');
const anyStaff = staff('owner', 'captain');
const strList = z.array(z.string().trim().min(1).max(200)).max(50);

const tripBody = z.object({
  title: z.string().trim().min(2).max(120), destination: z.string().trim().min(2).max(80), description: z.string().max(3000).optional(),
  start_date: z.coerce.date(), end_date: z.coerce.date(), price: z.number().int().min(0).max(10_000_000), advance_amount: z.number().int().min(0).default(0),
  balance_due_date: z.coerce.date().optional().nullable(), seats_total: z.number().int().min(1).max(500),
  itinerary: z.array(z.object({ day: z.number().int().min(1), title: z.string().max(120), details: z.string().max(1500).default('') })).max(60).default([]),
  inclusions: strList.default([]), exclusions: strList.default([]), pickup_points: z.array(z.object({ name: z.string().min(1).max(100), time: z.string().max(40).optional(), city: z.string().max(60).optional() })).max(20).default([]),
  policy: z.object({ cancellation: z.array(z.object({ daysBefore: z.number().int().min(0), refundPercent: z.number().min(0).max(100) })).max(10).default([]), text: z.string().max(2000).default(''), refundText: z.string().max(1000).optional(), safetyText: z.string().max(1000).optional(), packingList: z.string().max(1500).optional() }).default({ cancellation: [], text: '' }),
  captainContact: z.string().max(40).optional(), emergencyNumber: z.string().max(40).optional(), packingList: z.string().max(1500).optional(), weatherNote: z.string().max(300).optional(),
  variants: z.array(z.object({ name: z.string().min(1).max(60), priceDelta: z.number().int() })).max(10).optional(),
}).refine((t) => t.end_date >= t.start_date, { message: 'End date must be on/after start date' }).refine((t) => t.advance_amount <= t.price, { message: 'Advance cannot exceed price' });

function publishErrors(t: Trip): string[] {
  const e: string[] = [];
  if (!t.title) e.push('Title is required'); if (!t.price) e.push('Price is required'); if (t.seats_total < 1) e.push('Seats are required');
  if (t.start_date.getTime() < Date.now()) e.push('Start date is in the past');
  if (!t.pickup_points.length) e.push('Add at least one pickup point');
  if (!t.inclusions.length) e.push('Add inclusions');
  if (!t.policy?.text && !t.policy?.cancellation?.length) e.push('Add a cancellation policy');
  if (t.advance_amount > 0 && !t.balance_due_date) e.push('Set a balance due date');
  return e;
}

export function sendCsv(reply: import('fastify').FastifyReply, name: string, body: string) {
  return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name.replace(/[^\w.-]+/g, '_')}"`).send(body);
}

export async function loadTrip(req: any, id?: string): Promise<Trip> {
  const a = staffOf(req); const t = tenantOf(req);
  const trip = await col.trips().findOne({ _id: oid(id ?? req.params.id), tenant_id: t });
  if (!trip) throw new HttpError(404, 'Trip not found');
  assertTripAccess(a, trip._id);
  return trip;
}
async function loadBooking(req: any): Promise<Booking> {
  const b = await col.bookings().findOne({ _id: oid(req.params.id), tenant_id: tenantOf(req) });
  if (!b) throw new HttpError(404, 'Booking not found');
  assertTripAccess(staffOf(req), b.trip_id);
  return b;
}

export async function tripRoutes(app: FastifyInstance) {
  // ---------- Trips (S-06/S-07) ----------
  app.get('/trips', { preHandler: anyStaff }, async (req) => {
    const a = staffOf(req); const t = tenantOf(req);
    const trips = await col.trips().find({ tenant_id: t, ...(a.role === 'captain' ? { _id: { $in: a.tripIds.map((x) => new ObjectId(x)) } } : {}) }).sort({ start_date: -1 }).toArray();
    const rev = await col.payments().aggregate([{ $match: { tenant_id: t, status: 'paid' } }, { $group: { _id: '$trip_id', revenue: { $sum: '$amount' } } }]).toArray();
    const rm = new Map(rev.map((r) => [String(r._id), r.revenue as number]));
    const cap = isCaptain(a);
    return trips.map((tr) => ({ ...tr, seats_available: seatsAvailable(tr), revenue: cap ? undefined : rm.get(String(tr._id)) ?? 0, portalCode: undefined }));
  });
  app.post('/trips', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const b = bodyOf(req, tripBody);
    const doc: Trip = { _id: new ObjectId(), tenant_id: t, ...b, balance_due_date: b.balance_due_date ?? undefined, seats_held: 0, seats_booked: 0, status: 'draft', published: false, announcements: [], roomsPublished: false, createdAt: new Date(), waitlist: [], portalCode: token(9) };
    await col.trips().insertOne(doc);
    await audit(t, staffOf(req).userId, 'trip.create', 'trip', String(doc._id));
    return doc;
  });
  app.get('/trips/:id', { preHandler: anyStaff }, async (req) => {
    const trip = await loadTrip(req);
    const [bookings, pays, docs, travelers, rooms] = await Promise.all([
      col.bookings().find({ trip_id: trip._id }).toArray(), col.payments().find({ trip_id: trip._id, status: 'paid' }).toArray(),
      col.documents().find({ trip_id: trip._id }).toArray(), col.travelers().find({ trip_id: trip._id }).toArray(), col.rooms().find({ trip_id: trip._id }).toArray(),
    ]);
    const active = bookings.filter((b) => b.status === 'confirmed' || b.status === 'held');
    const revenue = pays.reduce((s, p) => s + p.amount, 0);
    const refunded = bookings.reduce((s, b) => s + b.amount_refunded, 0);
    const outstanding = bookings.filter((b) => b.status === 'confirmed').reduce((s, b) => s + balanceDue(b), 0);
    const confirmedTravelers = travelers.filter((t) => bookings.find((b) => String(b._id) === String(t.booking_id))?.status === 'confirmed');
    const roomed = new Set(rooms.flatMap((r) => r.occupants.map(String)));
    const readiness = [
      { key: 'published', label: 'Trip published', done: trip.published },
      { key: 'payments', label: 'All balances collected', done: outstanding === 0 && active.length > 0 },
      { key: 'details', label: 'All traveler details complete', done: confirmedTravelers.length > 0 && confirmedTravelers.every((t) => t.detailsComplete) },
      { key: 'docs', label: 'All documents verified', done: confirmedTravelers.length > 0 && confirmedTravelers.every((t) => docs.some((d) => String(d.traveler_id) === String(t._id) && d.status === 'verified')) },
      { key: 'rooms', label: 'Rooms allocated & published', done: trip.roomsPublished && confirmedTravelers.every((t) => roomed.has(String(t._id))) },
      { key: 'captain', label: 'Captain contact set', done: !!trip.captainContact },
    ];
    return { trip: { ...trip, seats_available: seatsAvailable(trip), itineraryDocUrl: trip.itineraryDocKey ? signedUrl(trip.itineraryDocKey, 600, trip.itineraryDocName) : undefined, portalCode: undefined }, stats: isCaptain(staffOf(req)) ? { bookings: active.length, travelers: confirmedTravelers.length, pendingDocs: docs.filter((d) => d.status === 'pending').length } : { revenue, refunded, outstanding, bookings: active.length, travelers: confirmedTravelers.length, pendingDocs: docs.filter((d) => d.status === 'pending').length }, readiness: isCaptain(staffOf(req)) ? readiness.filter((r) => r.key !== 'payments') : readiness };
  });
  app.put('/trips/:id', { preHandler: owner }, async (req) => {
    const trip = await loadTrip(req);
    const b = bodyOf(req, tripBody);
    if (b.seats_total < trip.seats_held + trip.seats_booked) throw new HttpError(409, `Seats cannot go below ${trip.seats_held + trip.seats_booked} (already booked/held)`);
    const { balance_due_date, ...rest } = b;
    await col.trips().updateOne({ _id: trip._id }, { $set: { ...rest, ...(balance_due_date ? { balance_due_date } : {}) }, ...(balance_due_date ? {} : { $unset: { balance_due_date: '' } }) } as never);
    await audit(trip.tenant_id, staffOf(req).userId, 'trip.update', 'trip', String(trip._id));
    return { ok: true };
  });
  app.post('/trips/:id/publish', { preHandler: owner }, async (req) => {
    const trip = await loadTrip(req);
    const { published } = bodyOf(req, z.object({ published: z.boolean() }));
    if (published) {
      const errs = publishErrors(trip);
      if (errs.length) throw new HttpError(422, 'Trip is not ready to publish', errs);
    }
    await col.trips().updateOne({ _id: trip._id }, { $set: { published, status: published ? (seatsAvailable(trip) === 0 ? 'full' : 'open') : trip.seats_booked + trip.seats_held > 0 ? trip.status : 'draft' } });
    if (published) await col.tenants().updateOne({ _id: trip.tenant_id }, { $set: { 'settings.onboarding.trip': true } });
    await audit(trip.tenant_id, staffOf(req).userId, published ? 'trip.publish' : 'trip.unpublish', 'trip', String(trip._id));
    return { ok: true };
  });
  app.post('/trips/:id/status', { preHandler: owner }, async (req) => {
    const trip = await loadTrip(req);
    const { status } = bodyOf(req, z.object({ status: z.enum(['closed', 'completed', 'open']) }));
    await col.trips().updateOne({ _id: trip._id }, { $set: { status } }); return { ok: true };
  });
  app.post('/trips/:id/duplicate', { preHandler: owner }, async (req) => {
    const trip = await loadTrip(req);
    const { _id, seats_held, seats_booked, announcements, waitlist, portalCode, createdAt, itineraryDocKey, ...rest } = trip; void _id; void seats_held; void seats_booked; void announcements; void waitlist; void portalCode; void createdAt; void itineraryDocKey;
    const shift = 365 * 86400_000;
    const doc: Trip = { ...rest, _id: new ObjectId(), title: trip.title + ' (copy)', start_date: new Date(trip.start_date.getTime() + shift), end_date: new Date(trip.end_date.getTime() + shift), balance_due_date: trip.balance_due_date && new Date(trip.balance_due_date.getTime() + shift), seats_held: 0, seats_booked: 0, status: 'draft', published: false, announcements: [], waitlist: [], roomsPublished: false, createdAt: new Date(), portalCode: token(9) };
    await col.trips().insertOne(doc); return doc;
  });
  app.delete('/trips/:id', { preHandler: owner }, async (req) => {
    const trip = await loadTrip(req);
    if (await col.bookings().findOne({ trip_id: trip._id })) throw new HttpError(409, 'Trip has bookings. Close it instead of deleting.');
    await col.trips().deleteOne({ _id: trip._id });
    await audit(trip.tenant_id, staffOf(req).userId, 'trip.delete', 'trip', String(trip._id)); return { ok: true };
  });
  app.post('/trips/:id/itinerary-file', { preHandler: owner }, async (req) => { // FR-KB-3
    const trip = await loadTrip(req);
    const f = await readUpload(req);
    if (f.mime !== 'application/pdf' && !f.mime.startsWith('image/')) throw new HttpError(415, 'PDF or image only');
    const key = await putFile(f.buf, { prefix: `itinerary/${trip.tenant_id}`, mime: f.mime });
    await col.trips().updateOne({ _id: trip._id }, { $set: { itineraryDocKey: key, itineraryDocName: f.filename } });
    return { ok: true, name: f.filename };
  });
  app.post('/trips/:id/announce', { preHandler: owner }, async (req) => { // FR-MSG-2
    const trip = await loadTrip(req);
    const { text } = bodyOf(req, z.object({ text: z.string().trim().min(1).max(1000) }));
    const bookings = await col.bookings().find({ trip_id: trip._id, status: 'confirmed' }).toArray();
    await col.trips().updateOne({ _id: trip._id }, { $push: { announcements: { $each: [{ text, at: new Date() }], $position: 0 } } } as never);
    const tenant = (await col.tenants().findOne({ _id: trip.tenant_id }))!;
    let queued = 0, skipped = 0;
    for (const b of bookings) {
      const c = await col.customers().findOne({ _id: b.customer_id });
      if (!c) continue;
      const msg = await renderTemplate(tenant._id, 'announcement', { ...baseVars(tenant, trip, c, b), text });
      const r = await sendText(tenant, c, vary(msg), { sender: 'system', proactive: true, critical: false, idempotencyKey: `ann:${trip._id}:${b._id}:${trip.announcements.length}` });
      r.queued ? queued++ : skipped++;
    }
    await audit(trip.tenant_id, staffOf(req).userId, 'trip.announce', 'trip', String(trip._id), { queued, skipped });
    return { queued, skipped };
  });
  app.get('/trips/:id/scheduled', { preHandler: anyStaff }, async (req) => {
    const trip = await loadTrip(req);
    return col.scheduled().find({ trip_id: trip._id }).sort({ send_at: 1 }).limit(300).toArray();
  });
  app.post('/trips/:id/scheduled', { preHandler: owner }, async (req) => { // organizer-scheduled message to all confirmed travelers
    const trip = await loadTrip(req);
    const b = bodyOf(req, z.object({ body: z.string().min(1).max(1000), send_at: z.coerce.date() }));
    if (b.send_at.getTime() < Date.now()) throw new HttpError(400, 'send_at must be in the future');
    const bookings = await col.bookings().find({ trip_id: trip._id, status: 'confirmed' }).toArray();
    const tenant = (await col.tenants().findOne({ _id: trip.tenant_id }))!;
    const bid = new ObjectId();
    for (const bk of bookings) {
      const c = await col.customers().findOne({ _id: bk.customer_id }); if (!c) continue;
      await col.scheduled().insertOne({ _id: new ObjectId(), tenant_id: trip.tenant_id, customer_id: c._id, trip_id: trip._id, template_key: 'custom', body: await renderTemplate(tenant._id, 'announcement', { ...baseVars(tenant, trip, c, bk), text: b.body }), send_at: b.send_at, status: 'pending', kind: 'custom', broadcast_id: bid, dedupeKey: `cust:${bid}:${bk._id}` });
    }
    return { scheduled: bookings.length };
  });
  app.delete('/scheduled/:id', { preHandler: owner }, async (req) => { await col.scheduled().updateOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req), status: 'pending' }, { $set: { status: 'cancelled' } }); return { ok: true }; });

  // ---------- Bookings ----------
  app.get('/trips/:id/bookings', { preHandler: owner }, async (req) => {
    const trip = await loadTrip(req);
    const bookings = await col.bookings().find({ trip_id: trip._id }).sort({ createdAt: -1 }).toArray();
    const cs = new Map((await col.customers().find({ _id: { $in: bookings.map((b) => b.customer_id) } }).toArray()).map((c) => [String(c._id), c]));
    return bookings.map((b) => ({ ...b, customer: cs.get(String(b.customer_id)), balance: balanceDue(b), portalLink: portalLink(b) }));
  });
  app.post('/trips/:id/bookings', { preHandler: owner }, async (req) => { // FR-BK-3 manual booking
    const trip = await loadTrip(req);
    const b = bodyOf(req, z.object({ name: z.string().min(1).max(80), phone: z.string().min(8).max(20), seats: z.number().int().min(1).max(20), pickup: z.string().optional(), variant: z.string().optional(), travelers: z.array(z.object({ name: z.string().min(1), age: z.number().optional(), gender: z.enum(['male', 'female', 'other']).optional() })).optional() }));
    const tenant = (await col.tenants().findOne({ _id: trip.tenant_id }))!;
    const customer = await upsertCustomer(trip.tenant_id, b.phone, b.name);
    const booking = await createBooking({ tenant, trip, customer, seats: b.seats, pickup: b.pickup, variant: b.variant, source: 'manual', travelers: b.travelers });
    await audit(trip.tenant_id, staffOf(req).userId, 'booking.create', 'booking', String(booking._id));
    return { ...booking, portalLink: portalLink(booking) };
  });
  app.get('/bookings/:id', { preHandler: owner }, async (req) => {
    const b = await loadBooking(req);
    const [customer, trip, payments, refunds, travelers] = await Promise.all([col.customers().findOne({ _id: b.customer_id }), col.trips().findOne({ _id: b.trip_id }), col.payments().find({ booking_id: b._id }).sort({ createdAt: -1 }).toArray(), col.refunds().find({ booking_id: b._id }).toArray(), col.travelers().find({ booking_id: b._id }).toArray()]);
    return {
      booking: { ...b, balance: balanceDue(b), portalLink: portalLink(b) }, customer, trip: trip && { _id: trip._id, title: trip.title, start_date: trip.start_date },
      payments: payments.map((p) => ({ ...p, proofUrl: p.proof_key ? signedUrl(p.proof_key, 600) : undefined })), refunds, travelers: travelers.map((t) => ({ ...t, id_number_enc: undefined, id_number_masked: t.id_number_enc ? maskId(decrypt(t.id_number_enc)) : '' })),
      refundSuggestion: trip ? calcRefund(trip.policy, b.amount_paid - b.amount_refunded, trip.start_date) : null,
    };
  });
  app.post('/bookings/:id/payment-link', { preHandler: owner }, async (req) => {
    const b = await loadBooking(req);
    const { purpose, send } = bodyOf(req, z.object({ purpose: z.enum(['advance', 'balance', 'full']).default('advance'), send: z.boolean().default(false) }));
    const p = await createPaymentLink(b, purpose);
    if (send) await notifyBooking(b, 'payment_link', { link: p.link_url, amount: `₹${p.amount.toLocaleString('en-IN')}` }, { critical: true });
    return p;
  });
  app.post('/bookings/:id/manual-payment', { preHandler: owner }, async (req) => { // FR-PAY-4
    const b = await loadBooking(req);
    const f = (req as any).isMultipart?.() ? await readUpload(req) : null;
    const raw = f ? f.fields : (req.body as any);
    const d = z.object({ amount: z.coerce.number().int().min(1), method: z.enum(['cash', 'upi', 'bank', 'other']), note: z.string().max(300).optional() }).parse(raw);
    const proofKey = f ? await putFile(f.buf, { prefix: `proof/${b.tenant_id}`, mime: f.mime, encrypt: true }) : undefined;
    const r = await recordManualPayment(b, { ...d, proofKey, by: staffOf(req).userId });
    await audit(b.tenant_id, staffOf(req).userId, 'payment.manual', 'booking', String(b._id), { amount: d.amount, method: d.method });
    return r;
  });
  app.post('/payments/:id/approve', { preHandler: owner }, async (req) => { // WhatsApp screenshot review (FR-PAY-8)
    const t = tenantOf(req);
    const p = await col.payments().findOne({ _id: oid((req.params as any).id), tenant_id: t, status: 'pending', method: 'upi', amount: 0 });
    if (!p) throw new HttpError(404, 'No reviewable payment');
    const { amount } = bodyOf(req, z.object({ amount: z.number().int().min(1) }));
    const b = await col.bookings().findOne({ _id: p.booking_id });
    if (!b || amount > balanceDue(b)) throw new HttpError(400, 'Invalid amount');
    const r = await applyPayment(p._id, { amount, paidAt: new Date(), eventId: `review:${p._id}` });
    await audit(t, staffOf(req).userId, 'payment.approve_proof', 'payment', String(p._id), { amount });
    return r;
  });
  app.post('/payments/:id/reject', { preHandler: owner }, async (req) => { await col.payments().updateOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req), status: 'pending' }, { $set: { status: 'failed', note: 'Proof rejected' } }); return { ok: true }; });
  app.post('/bookings/:id/cancel', { preHandler: owner }, async (req) => {
    const b = await loadBooking(req);
    const { reason, refundAmount } = bodyOf(req, z.object({ reason: z.string().max(300).default('Cancelled by organizer'), refundAmount: z.number().int().min(0).optional() }));
    const r = await cancelBooking(b, reason, staffOf(req).userId);
    const toRefund = refundAmount ?? r.suggestedRefund.amount;
    if (toRefund > 0) await recordRefund({ ...b, status: 'cancelled' }, toRefund, `Cancellation (${r.suggestedRefund.percent}% per policy)`, staffOf(req).userId);
    else {
      const cb = (await col.bookings().findOne({ _id: b._id }))!;
      await notifyBooking(cb, 'cancellation_nofund', {}, { critical: false, dedupe: `cancel:${b._id}` });
    }
    await audit(b.tenant_id, staffOf(req).userId, 'booking.cancel', 'booking', String(b._id), { refunded: toRefund });
    return { cancelled: true, suggestion: r.suggestedRefund, refunded: toRefund };
  });
  app.post('/bookings/:id/refund', { preHandler: owner }, async (req) => {
    const b = await loadBooking(req);
    const d = bodyOf(req, z.object({ amount: z.number().int().min(1), reason: z.string().min(1).max(300) }));
    await recordRefund(b, d.amount, d.reason, staffOf(req).userId);
    await audit(b.tenant_id, staffOf(req).userId, 'refund.record', 'booking', String(b._id), d); return { ok: true };
  });
  app.post('/bookings/:id/transfer', { preHandler: owner }, async (req) => {
    const b = await loadBooking(req);
    const { tripId } = bodyOf(req, z.object({ tripId: z.string() }));
    await transferBooking(b, oid(tripId));
    await audit(b.tenant_id, staffOf(req).userId, 'booking.transfer', 'booking', String(b._id), { to: tripId }); return { ok: true };
  });
  app.post('/bookings/:id/release-hold', { preHandler: owner }, async (req) => { const b = await loadBooking(req); return { released: await expireHold(b, false) }; });
  app.get('/trips/:id/waitlist', { preHandler: owner }, async (req) => {
    const trip = await loadTrip(req);
    await requireFeature(trip.tenant_id, 'waitlist');
    const cs = new Map((await col.customers().find({ _id: { $in: trip.waitlist.map((w) => w.customer_id) } }).toArray()).map((c) => [String(c._id), c]));
    return trip.waitlist.map((w) => ({ ...w, customer: cs.get(String(w.customer_id)) }));
  });
  app.post('/trips/:id/waitlist', { preHandler: owner }, async (req) => { // FR-BK-5
    const trip = await loadTrip(req);
    await requireFeature(trip.tenant_id, 'waitlist');
    const b = bodyOf(req, z.object({ name: z.string().optional(), phone: z.string().min(8), seats: z.number().int().min(1).max(20).default(1) }));
    const c = await upsertCustomer(trip.tenant_id, b.phone, b.name);
    await col.trips().updateOne({ _id: trip._id, 'waitlist.customer_id': { $ne: c._id } }, { $push: { waitlist: { customer_id: c._id, seats: b.seats, at: new Date() } } } as never);
    return { ok: true };
  });

  // ---------- Payments ledger (S-08 Payments) ----------
  app.get('/trips/:id/payments', { preHandler: owner }, async (req) => {
    const trip = await loadTrip(req);
    const [pays, refunds, bookings] = await Promise.all([col.payments().find({ trip_id: trip._id }).sort({ createdAt: -1 }).toArray(), col.refunds().find({ trip_id: trip._id }).toArray(), col.bookings().find({ trip_id: trip._id }).toArray()]);
    const cs = new Map((await col.customers().find({ _id: { $in: bookings.map((b) => b.customer_id) } }).toArray()).map((c) => [String(c._id), c]));
    const bm = new Map(bookings.map((b) => [String(b._id), b]));
    const withC = (p: { booking_id: ObjectId }) => { const bk = bm.get(String(p.booking_id)); return { bookingId: bk?._id, customerName: bk && (cs.get(String(bk.customer_id))?.name ?? cs.get(String(bk.customer_id))?.phone) }; };
    return {
      payments: pays.map((p) => ({ ...p, ...withC(p), proofUrl: p.proof_key ? signedUrl(p.proof_key, 600) : undefined })), refunds: refunds.map((r) => ({ ...r, ...withC(r) })),
      pending: bookings.filter((b) => b.status === 'confirmed' && balanceDue(b) > 0).map((b) => ({ bookingId: b._id, customerName: cs.get(String(b.customer_id))?.name, phone: cs.get(String(b.customer_id))?.phone, balance: balanceDue(b) })),
      totals: { collected: pays.filter((p) => p.status === 'paid').reduce((s, p) => s + p.amount, 0), refunded: refunds.reduce((s, r) => s + r.amount, 0), pending: bookings.filter((b) => b.status === 'confirmed').reduce((s, b) => s + balanceDue(b), 0) },
    };
  });

  // ---------- Manifest (S-08 Travelers) ----------
  async function manifest(tripId: ObjectId, redact = false) {
    const [bookings, travelers, docs, rooms] = await Promise.all([col.bookings().find({ trip_id: tripId, status: { $in: ['confirmed', 'held'] } }).toArray(), col.travelers().find({ trip_id: tripId }).toArray(), col.documents().find({ trip_id: tripId }).toArray(), col.rooms().find({ trip_id: tripId }).toArray()]);
    const bm = new Map(bookings.map((b) => [String(b._id), b]));
    const cs = new Map((await col.customers().find({ _id: { $in: bookings.map((b) => b.customer_id) } }).toArray()).map((c) => [String(c._id), c]));
    return travelers.filter((t) => bm.has(String(t.booking_id))).map((t) => {
      const b = bm.get(String(t.booking_id))!;
      const myDocs = docs.filter((d) => String(d.traveler_id) === String(t._id) && !d.sharedWithTravelers);
      const room = rooms.find((r) => r.occupants.some((o) => String(o) === String(t._id)));
      const docStatus = !myDocs.length ? 'missing' : myDocs.some((d) => d.status === 'rejected') ? 'rejected' : myDocs.every((d) => d.status === 'verified') ? 'verified' : 'pending';
      return {
        travelerId: t._id, bookingId: b._id, name: t.name, age: t.age, gender: t.gender, phone: t.phone ?? cs.get(String(b.customer_id))?.phone, bookingStatus: b.status,
        paid: redact ? undefined : b.amount_paid, total: redact ? undefined : b.amount_total, balance: redact ? undefined : balanceDue(b), payStatus: b.status === 'held' ? 'held' : balanceDue(b) === 0 ? 'paid' : b.amount_paid > 0 ? 'partial' : 'unpaid',
        docStatus, detailsComplete: t.detailsComplete, emergencyContact: t.emergency_contact, dietary: t.dietary_notes, medical: t.medical_notes, idType: t.id_type, idMasked: t.id_number_enc ? maskId(decrypt(t.id_number_enc)) : '',
        waiver: !!t.waiver_accepted_at, room: room?.name, pickup: b.pickup,
      };
    });
  }
  app.get('/trips/:id/manifest', { preHandler: anyStaff }, async (req, reply) => {
    const trip = await loadTrip(req);
    const q = queryOf(req, z.object({ format: z.enum(['json', 'csv']).default('json') }));
    const rows = await manifest(trip._id, isCaptain(staffOf(req)));
    if (q.format === 'csv') {
      await audit(trip.tenant_id, staffOf(req).userId, 'export.manifest', 'trip', String(trip._id));
      return sendCsv(reply, `manifest-${trip.title}.csv`, toCsv(rows.map((r) => ({ Name: r.name, Age: r.age, Gender: r.gender, Phone: r.phone, Pickup: r.pickup, Paid: r.paid, Balance: r.balance, 'Pay status': r.payStatus, Documents: r.docStatus, Room: r.room, 'Emergency contact': r.emergencyContact ? `${r.emergencyContact.name} ${r.emergencyContact.phone}` : '', Dietary: r.dietary, Medical: r.medical, 'ID type': r.idType, 'ID (masked)': r.idMasked }))));
    }
    return rows;
  });
  app.get('/travelers/:id', { preHandler: anyStaff }, async (req) => { // S-09
    const t = await col.travelers().findOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) });
    if (!t) throw new HttpError(404, 'Traveler not found');
    assertTripAccess(staffOf(req), t.trip_id);
    const [b, docs] = await Promise.all([col.bookings().findOne({ _id: t.booking_id }), col.documents().find({ traveler_id: t._id }).toArray()]);
    const customer = b && (await col.customers().findOne({ _id: b.customer_id }));
    await audit(t.tenant_id, staffOf(req).userId, 'traveler.view_id', 'traveler', String(t._id));
    const cap = isCaptain(staffOf(req));
    return { traveler: { ...t, id_number_enc: undefined, id_number: t.id_number_enc ? decrypt(t.id_number_enc) : undefined }, booking: b && { _id: b._id, status: b.status, seats: b.seats, pickup: b.pickup, ...(cap ? {} : { amount_total: b.amount_total, amount_paid: b.amount_paid }) }, customer: customer && { _id: customer._id, name: customer.name, phone: customer.phone }, documents: docs.map((d) => ({ ...d, url: signedUrl(d.file_key, 300, d.file_name) })) };
  });

  // ---------- Documents (FR-DOC) ----------
  app.get('/trips/:id/documents', { preHandler: anyStaff }, async (req) => {
    const trip = await loadTrip(req);
    const docs = await col.documents().find({ trip_id: trip._id }).sort({ uploadedAt: -1 }).toArray();
    const tv = new Map((await col.travelers().find({ trip_id: trip._id }).toArray()).map((t) => [String(t._id), t.name]));
    return docs.map((d) => ({ ...d, travelerName: d.traveler_id ? tv.get(String(d.traveler_id)) : undefined, url: signedUrl(d.file_key, 300, d.file_name) }));
  });
  async function docOf(req: any) {
    const d = await col.documents().findOne({ _id: oid(req.params.id), tenant_id: tenantOf(req) });
    if (!d) throw new HttpError(404, 'Document not found');
    assertTripAccess(staffOf(req), d.trip_id); return d;
  }
  app.post('/documents/:id/verify', { preHandler: anyStaff }, async (req) => {
    const d = await docOf(req);
    await col.documents().updateOne({ _id: d._id }, { $set: { status: 'verified' }, $unset: { reason: '' } });
    if (d.traveler_id) await col.travelers().updateOne({ _id: d.traveler_id, 'tasks.key': 'id_document' }, { $set: { 'tasks.$.done': true } });
    await audit(d.tenant_id, staffOf(req).userId, 'document.verify', 'document', String(d._id)); return { ok: true };
  });
  app.post('/documents/:id/reject', { preHandler: anyStaff }, async (req) => {
    const d = await docOf(req);
    const { reason } = bodyOf(req, z.object({ reason: z.string().min(2).max(300) }));
    await col.documents().updateOne({ _id: d._id }, { $set: { status: 'rejected', reason } });
    if (d.traveler_id) await col.travelers().updateOne({ _id: d.traveler_id, 'tasks.key': 'id_document' }, { $set: { 'tasks.$.done': false } });
    const b = d.booking_id && (await col.bookings().findOne({ _id: d.booking_id }));
    if (b) await notifyBooking(b, 'doc_rejected', { doctype: d.type, reason }, { critical: false, dedupe: `docrej:${d._id}:${reason.length}` });
    await audit(d.tenant_id, staffOf(req).userId, 'document.reject', 'document', String(d._id)); return { ok: true };
  });
  app.post('/trips/:id/documents', { preHandler: owner }, async (req) => { // FR-DOC-4: share tickets / vouchers
    const trip = await loadTrip(req);
    const f = await readUpload(req);
    const key = await putFile(f.buf, { prefix: `shared/${trip.tenant_id}`, mime: f.mime, encrypt: true });
    const bookingId = f.fields.bookingId && ObjectId.isValid(f.fields.bookingId) ? new ObjectId(f.fields.bookingId) : undefined;
    const doc = { _id: new ObjectId(), tenant_id: trip.tenant_id, trip_id: trip._id, booking_id: bookingId, type: f.fields.type || 'ticket', file_key: key, file_name: f.filename, mime: f.mime, size: f.buf.length, status: 'verified' as const, uploadedAt: new Date(), source: 'organizer' as const, sharedWithTravelers: true };
    await col.documents().insertOne(doc);
    if (f.fields.sendWhatsApp === 'true' && bookingId) {
      const b = await col.bookings().findOne({ _id: bookingId }); const c = b && (await col.customers().findOne({ _id: b.customer_id })); const tenant = await col.tenants().findOne({ _id: trip.tenant_id });
      if (c && tenant) await enqueueOutbound(tenant, c, { kind: 'document', mediaKey: key, filename: f.filename }, { sender: 'system', proactive: true, critical: true });
    }
    return doc;
  });
  app.delete('/documents/:id', { preHandler: owner }, async (req) => { const d = await docOf(req); await col.documents().deleteOne({ _id: d._id }); await audit(d.tenant_id, staffOf(req).userId, 'document.delete', 'document', String(d._id)); return { ok: true }; });

  // ---------- Rooms (FR-ROOM) ----------
  app.get('/trips/:id/rooms', { preHandler: anyStaff }, async (req) => {
    const trip = await loadTrip(req);
    const [rooms, mf] = await Promise.all([col.rooms().find({ trip_id: trip._id }).sort({ name: 1 }).toArray(), manifest(trip._id, true)]);
    const tm = new Map(mf.map((m) => [String(m.travelerId), m]));
    const assigned = new Set(rooms.flatMap((r) => r.occupants.map(String)));
    const view = rooms.map((r) => {
      const occ = r.occupants.map((o) => tm.get(String(o))).filter(Boolean) as typeof mf;
      const genders = new Set(occ.map((o) => o.gender).filter(Boolean));
      const warnings: string[] = [];
      if (r.occupants.length > r.capacity) warnings.push('Over capacity');
      if (r.genderRule === 'male' && occ.some((o) => o.gender && o.gender !== 'male')) warnings.push('Non-male in male-only room');
      if (r.genderRule === 'female' && occ.some((o) => o.gender && o.gender !== 'female')) warnings.push('Non-female in female-only room');
      if ((!r.genderRule || r.genderRule === 'any') && genders.size > 1) { const bookingGroups = new Set(occ.map((o) => String(o.bookingId))); if (bookingGroups.size > 1) warnings.push('Mixed genders from different bookings'); }
      return { ...r, occupantsDetail: occ.map((o) => ({ travelerId: o.travelerId, name: o.name, gender: o.gender, bookingId: o.bookingId })), warnings };
    });
    return { rooms: view, unassigned: mf.filter((m) => m.bookingStatus === 'confirmed' && !assigned.has(String(m.travelerId))).map((m) => ({ travelerId: m.travelerId, name: m.name, gender: m.gender, bookingId: m.bookingId })), published: trip.roomsPublished };
  });
  app.post('/trips/:id/rooms', { preHandler: anyStaff }, async (req) => { // FR-ROOM-1
    const trip = await loadTrip(req);
    const b = bodyOf(req, z.object({ type: z.string().min(1).max(40), capacity: z.number().int().min(1).max(20), count: z.number().int().min(1).max(50).default(1), genderRule: z.enum(['any', 'male', 'female', 'mixed_ok']).default('any') }));
    const existing = await col.rooms().countDocuments({ trip_id: trip._id });
    const docs = Array.from({ length: b.count }, (_, i) => ({ _id: new ObjectId(), tenant_id: trip.tenant_id, trip_id: trip._id, name: `${b.type} ${existing + i + 1}`, type: b.type, capacity: b.capacity, occupants: [] as ObjectId[], genderRule: b.genderRule }));
    await col.rooms().insertMany(docs); return docs;
  });
  app.put('/rooms/:id', { preHandler: anyStaff }, async (req) => {
    const r = await col.rooms().findOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) }); if (!r) throw new HttpError(404, 'Room not found'); assertTripAccess(staffOf(req), r.trip_id);
    const b = bodyOf(req, z.object({ name: z.string().min(1).max(60).optional(), capacity: z.number().int().min(1).max(20).optional(), genderRule: z.enum(['any', 'male', 'female', 'mixed_ok']).optional() }));
    await col.rooms().updateOne({ _id: r._id }, { $set: b }); return { ok: true };
  });
  app.delete('/rooms/:id', { preHandler: anyStaff }, async (req) => {
    const r = await col.rooms().findOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) }); if (!r) throw new HttpError(404, 'Room not found'); assertTripAccess(staffOf(req), r.trip_id);
    await col.rooms().deleteOne({ _id: r._id }); return { ok: true };
  });
  app.post('/rooms/:id/assign', { preHandler: anyStaff }, async (req) => { // FR-ROOM-2 (drag & drop target)
    const r = await col.rooms().findOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) }); if (!r) throw new HttpError(404, 'Room not found'); assertTripAccess(staffOf(req), r.trip_id);
    const { travelerId, force } = bodyOf(req, z.object({ travelerId: z.string(), force: z.boolean().default(false) }));
    const tid = oid(travelerId);
    const tv = await col.travelers().findOne({ _id: tid, trip_id: r.trip_id }); if (!tv) throw new HttpError(404, 'Traveler not on this trip');
    if (r.occupants.length >= r.capacity && !force && !r.occupants.some((o) => String(o) === travelerId)) throw new HttpError(409, 'Room is full');
    await col.rooms().updateMany({ trip_id: r.trip_id }, { $pull: { occupants: tid } } as never);
    await col.rooms().updateOne({ _id: r._id }, { $addToSet: { occupants: tid } }); return { ok: true };
  });
  app.post('/trips/:id/rooms/unassign', { preHandler: anyStaff }, async (req) => {
    const trip = await loadTrip(req);
    const { travelerId } = bodyOf(req, z.object({ travelerId: z.string() }));
    await col.rooms().updateMany({ trip_id: trip._id }, { $pull: { occupants: oid(travelerId) } } as never); return { ok: true };
  });
  app.post('/trips/:id/rooms/publish', { preHandler: owner }, async (req) => { // FR-ROOM-5
    const trip = await loadTrip(req);
    const { published } = bodyOf(req, z.object({ published: z.boolean() }));
    await col.trips().updateOne({ _id: trip._id }, { $set: { roomsPublished: published } }); return { ok: true };
  });
  app.get('/trips/:id/rooms/export', { preHandler: anyStaff }, async (req, reply) => { // FR-ROOM-6
    const trip = await loadTrip(req);
    const rooms = await col.rooms().find({ trip_id: trip._id }).sort({ name: 1 }).toArray();
    const tv = new Map((await col.travelers().find({ trip_id: trip._id }).toArray()).map((t) => [String(t._id), t]));
    const rows = rooms.flatMap((r) => (r.occupants.length ? r.occupants : [null]).map((o) => ({ Room: r.name, Type: r.type, Capacity: r.capacity, Traveler: o ? tv.get(String(o))?.name : '', Gender: o ? tv.get(String(o))?.gender : '' })));
    return sendCsv(reply, `rooming-${trip.title}.csv`, toCsv(rows));
  });

  // ---------- Expenses (S-08 Expenses, FR-SPACE-5) ----------
  app.get('/trips/:id/expenses', { preHandler: anyStaff }, async (req) => {
    const trip = await loadTrip(req);
    const [exps, tv] = await Promise.all([col.expenses().find({ trip_id: trip._id }).sort({ createdAt: -1 }).toArray(), col.travelers().find({ trip_id: trip._id }).toArray()]);
    const names = Object.fromEntries(tv.map((t) => [String(t._id), t.name]));
    const shared = exps.filter((e) => e.kind === 'shared');
    const s = settle(shared.map((e) => ({ amount: e.amount, paid_by: String(e.paid_by), split_among: e.split_among.map(String) })));
    const costs = exps.filter((e) => e.kind === 'trip_cost');
    const revenue = (await col.payments().find({ trip_id: trip._id, status: 'paid' }).toArray()).reduce((a, p) => a + p.amount, 0);
    const byCat: Record<string, number> = {}; for (const c of costs) byCat[c.category ?? 'other'] = (byCat[c.category ?? 'other'] ?? 0) + c.amount;
    return { expenses: exps, names, settlement: s, tripCosts: { total: costs.reduce((a, e) => a + e.amount, 0), byCategory: byCat, ...(isCaptain(staffOf(req)) ? {} : { revenue, margin: revenue - costs.reduce((a, e) => a + e.amount, 0) }) } };
  });
  app.post('/trips/:id/expenses', { preHandler: anyStaff }, async (req) => {
    const trip = await loadTrip(req);
    const b = bodyOf(req, z.object({ description: z.string().min(1).max(200), amount: z.number().positive().max(10_000_000), kind: z.enum(['shared', 'trip_cost']).default('trip_cost'), category: z.string().max(40).optional(), paid_by: z.string().optional(), split_among: z.array(z.string()).default([]) }));
    const doc = { _id: new ObjectId(), tenant_id: trip.tenant_id, trip_id: trip._id, description: b.description, amount: b.amount, kind: b.kind, category: b.category, paid_by: b.paid_by ? oid(b.paid_by) : staffOf(req).userId, split_among: b.split_among.map(oid), createdAt: new Date(), addedBy: staffOf(req).userId };
    await col.expenses().insertOne(doc); return doc;
  });
  app.delete('/expenses/:id', { preHandler: anyStaff }, async (req) => {
    const e = await col.expenses().findOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) }); if (!e) throw new HttpError(404, 'Not found'); assertTripAccess(staffOf(req), e.trip_id);
    await col.expenses().deleteOne({ _id: e._id }); await audit(e.tenant_id, staffOf(req).userId, 'expense.delete', 'expense', String(e._id)); return { ok: true };
  });

  // ---------- Photos moderation (FR-SPACE-6) ----------
  app.get('/trips/:id/photos', { preHandler: anyStaff }, async (req) => {
    const trip = await loadTrip(req);
    const ph = await col.photos().find({ trip_id: trip._id }).sort({ createdAt: -1 }).limit(500).toArray();
    return ph.map((p) => ({ ...p, url: signedUrl(p.file_key, 900) }));
  });
  app.post('/photos/:id/status', { preHandler: anyStaff }, async (req) => {
    const p = await col.photos().findOne({ _id: oid((req.params as any).id), tenant_id: tenantOf(req) }); if (!p) throw new HttpError(404, 'Not found'); assertTripAccess(staffOf(req), p.trip_id);
    const { status } = bodyOf(req, z.object({ status: z.enum(['visible', 'removed']) }));
    await col.photos().updateOne({ _id: p._id }, { $set: { status } }); return { ok: true };
  });
  void fmtDate;
}
