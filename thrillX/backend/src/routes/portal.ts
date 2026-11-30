import type { FastifyInstance } from 'fastify';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { col } from '../db.js';
import { traveler, travelerOf } from '../auth.js';
import { HttpError, oid } from '../lib/util.js';
import { bodyOf, readUpload } from './helpers.js';
import { decrypt, encrypt, maskId } from '../lib/crypto.js';
import { putFile, signedUrl, deleteFile } from '../lib/storage.js';
import { settle } from '../services/split.js';
import { balanceDue, createPaymentLink } from '../services/bookings.js';
import { seatsAvailable } from '../services/seats.js';
import { featureOn, requireFeature } from '../services/features.js';
import type { Booking, Trip } from '../types.js';

const DEFAULT_WAIVER = 'I confirm that the information I have provided is correct, that I am medically fit to travel, and that I accept the risks of group travel and the trip rules and cancellation policy shared by the organizer.';

async function ctx(req: any) {
  const a = travelerOf(req);
  const [booking, trip, tenant, customer] = await Promise.all([col.bookings().findOne({ _id: a.bookingId, tenant_id: a.tenantId }), col.trips().findOne({ _id: a.tripId }), col.tenants().findOne({ _id: a.tenantId }), col.customers().findOne({ _id: a.customerId })]);
  if (!booking || !trip || !tenant) throw new HttpError(404, 'Booking not found');
  return { a, booking: booking as Booking, trip: trip as Trip, tenant, customer };
}
/** Trip space (FR-SPACE-1) only for confirmed travelers. */
function confirmed(b: Booking) { if (b.status !== 'confirmed') throw new HttpError(403, 'Your trip space opens once your booking is confirmed'); }
async function myTravelers(b: Booking) { return col.travelers().find({ booking_id: b._id }).toArray(); }

export async function portalRoutes(app: FastifyInstance) {
  const pre = { preHandler: traveler };

  app.get('/portal/trip', pre, async (req) => { // T-02
    const { booking, trip, tenant } = await ctx(req);
    const ok = booking.status === 'confirmed';
    return {
      brand: tenant.brand, logoUrl: tenant.logoUrl, bookingStatus: booking.status, holdExpiresAt: booking.hold_expires_at,
      trip: { title: trip.title, destination: trip.destination, start_date: trip.start_date, end_date: trip.end_date, description: trip.description, pickup_points: trip.pickup_points, status: trip.status },
      pickup: booking.pickup, seats: booking.seats, features: { expenses: featureOn(tenant, 'travelerExpenses') }, ...(ok ? { announcements: trip.announcements.slice(0, 20), contacts: { captain: trip.captainContact, emergency: trip.emergencyNumber } } : {}), confirmed: ok,
    };
  });
  app.get('/portal/itinerary', pre, async (req) => { // T-03
    const { booking, trip } = await ctx(req); confirmed(booking);
    return { days: trip.itinerary, inclusions: trip.inclusions, exclusions: trip.exclusions, packingList: trip.packingList ?? trip.policy.packingList, pdfUrl: trip.itineraryDocKey ? signedUrl(trip.itineraryDocKey, 900, trip.itineraryDocName) : undefined };
  });
  app.get('/portal/booking', pre, async (req) => { // T-04
    const { booking, trip } = await ctx(req);
    const pays = await col.payments().find({ booking_id: booking._id, status: 'paid' }).sort({ paid_at: 1 }).toArray();
    return {
      status: booking.status, total: booking.amount_total, paid: booking.amount_paid, balance: balanceDue(booking), refunded: booking.amount_refunded, balanceDueDate: trip.balance_due_date, seats: booking.seats,
      receipts: pays.map((p) => ({ id: p._id, amount: p.amount, method: p.method, paidAt: p.paid_at, ref: p.gateway_ref, receiptNo: `R-${String(p._id).slice(-6).toUpperCase()}` })),
    };
  });
  app.post('/portal/pay', pre, async (req) => { // pay-now link
    const { booking } = await ctx(req);
    if (booking.status !== 'held' && booking.status !== 'confirmed') throw new HttpError(409, `Booking is ${booking.status}`);
    const existing = await col.payments().findOne({ booking_id: booking._id, status: 'pending', method: 'gateway', createdAt: { $gt: new Date(Date.now() - 20 * 3600_000) } }, { sort: { createdAt: -1 } });
    const p = existing ?? (await createPaymentLink(booking, booking.status === 'held' ? 'advance' : 'balance'));
    return { url: p.link_url, amount: p.amount };
  });

  // T-05 details & documents
  app.get('/portal/travelers', pre, async (req) => {
    const { booking, trip } = await ctx(req);
    const [tv, docs] = await Promise.all([myTravelers(booking), col.documents().find({ booking_id: booking._id }).toArray()]);
    return {
      waiverText: trip.policy.safetyText ? `${DEFAULT_WAIVER}\n\n${trip.policy.safetyText}` : DEFAULT_WAIVER,
      travelers: tv.map((t) => ({
        id: t._id, name: t.name, age: t.age, gender: t.gender, phone: t.phone, id_type: t.id_type, id_number_masked: t.id_number_enc ? maskId(decrypt(t.id_number_enc)) : '', emergency_contact: t.emergency_contact,
        dietary_notes: t.dietary_notes, medical_notes: t.medical_notes, room_preference: t.room_preference, waiver_accepted_at: t.waiver_accepted_at, tasks: t.tasks, detailsComplete: t.detailsComplete,
        documents: docs.filter((d) => String(d.traveler_id) === String(t._id) && !d.sharedWithTravelers).map((d) => ({ id: d._id, type: d.type, status: d.status, reason: d.reason, name: d.file_name })),
      })),
    };
  });
  app.put('/portal/travelers/:id', pre, async (req) => { // FR-TRV-2
    const { booking, trip } = await ctx(req);
    const t = await col.travelers().findOne({ _id: oid((req.params as any).id), booking_id: booking._id });
    if (!t) throw new HttpError(404, 'Traveler not found'); // IDOR guard: only own booking's travelers
    const b = bodyOf(req, z.object({
      name: z.string().trim().min(2).max(80).optional(), age: z.number().int().min(1).max(110).optional(), gender: z.enum(['male', 'female', 'other']).optional(), phone: z.string().max(20).optional(),
      id_type: z.enum(['aadhaar', 'passport', 'driving_license', 'voter_id', 'pan']).optional(), id_number: z.string().trim().min(4).max(30).optional(),
      emergency_contact: z.object({ name: z.string().trim().min(2).max(80), phone: z.string().trim().min(8).max(20), relation: z.string().max(40).optional() }).optional(),
      dietary_notes: z.string().max(300).optional(), medical_notes: z.string().max(500).optional(), room_preference: z.string().max(100).optional(),
      accept_waiver: z.boolean().optional(), consent_ids: z.boolean().optional(),
    }));
    const set: Record<string, unknown> = {};
    for (const k of ['name', 'age', 'gender', 'phone', 'id_type', 'emergency_contact', 'dietary_notes', 'medical_notes', 'room_preference'] as const) if (b[k] !== undefined) set[k] = b[k];
    if (b.id_number) { if (!(b.consent_ids ?? t.consent_ids_at)) throw new HttpError(400, 'Consent to store ID is required'); set.id_number_enc = encrypt(b.id_number); }
    if (b.consent_ids) set.consent_ids_at = new Date();
    if (b.accept_waiver) set.waiver_accepted_at = new Date();
    const merged = { ...t, ...set } as typeof t;
    const detailsOk = !!(merged.name && merged.age && merged.gender && merged.id_type && merged.id_number_enc);
    const tasks = t.tasks.map((x) => x.key === 'details' ? { ...x, done: detailsOk } : x.key === 'emergency_contact' ? { ...x, done: !!merged.emergency_contact } : x.key === 'waiver' ? { ...x, done: !!merged.waiver_accepted_at } : x);
    set.tasks = tasks; set.detailsComplete = tasks.filter((x) => x.key !== 'id_document').every((x) => x.done);
    await col.travelers().updateOne({ _id: t._id }, { $set: set });
    if (b.name) await col.bookings().updateOne({ _id: booking._id, 'travelers._id': t.booking_traveler_id }, { $set: { 'travelers.$.name': b.name } });
    void trip; return { ok: true, tasks };
  });
  app.post('/portal/documents', pre, async (req) => { // FR-DOC-1
    const { booking, trip } = await ctx(req);
    const f = await readUpload(req);
    const tv = await col.travelers().findOne({ _id: oid(f.fields.travelerId ?? ''), booking_id: booking._id });
    if (!tv) throw new HttpError(404, 'Traveler not found');
    const count = await col.documents().countDocuments({ traveler_id: tv._id, source: 'portal' });
    if (count >= 10) throw new HttpError(429, 'Upload limit reached for this traveler');
    const key = await putFile(f.buf, { prefix: `docs/${booking.tenant_id}/${trip._id}`, mime: f.mime, encrypt: true });
    const doc = { _id: new ObjectId(), tenant_id: booking.tenant_id, trip_id: trip._id, booking_id: booking._id, traveler_id: tv._id, type: (f.fields.type || 'id').slice(0, 30), file_key: key, file_name: f.filename, mime: f.mime, size: f.buf.length, status: 'pending' as const, uploadedAt: new Date(), source: 'portal' as const };
    await col.documents().insertOne(doc);
    await col.travelers().updateOne({ _id: tv._id, 'tasks.key': 'id_document' }, { $set: { 'tasks.$.done': true } });
    return { id: doc._id, status: doc.status };
  });
  app.get('/portal/shared-documents', pre, async (req) => { // tickets, vouchers shared by organizer (FR-DOC-4)
    const { booking, trip } = await ctx(req); confirmed(booking);
    const docs = await col.documents().find({ trip_id: trip._id, sharedWithTravelers: true, $or: [{ booking_id: booking._id }, { booking_id: { $exists: false } }, { booking_id: null as never }] }).toArray();
    return docs.map((d) => ({ id: d._id, type: d.type, name: d.file_name, url: signedUrl(d.file_key, 600, d.file_name) }));
  });
  app.put('/portal/consent', pre, async (req) => {
    const { customer } = await ctx(req);
    const { updates } = bodyOf(req, z.object({ updates: z.boolean() }));
    if (customer) await col.customers().updateOne({ _id: customer._id }, { $set: updates ? { opted_in: true, opted_out: false } : { opted_in: false } });
    return { ok: true };
  });

  app.get('/portal/room', pre, async (req) => { // T-06
    const { booking, trip } = await ctx(req); confirmed(booking);
    if (!trip.roomsPublished) return { published: false };
    const mine = await myTravelers(booking);
    const rooms = await col.rooms().find({ trip_id: trip._id, occupants: { $in: mine.map((m) => m._id) } }).toArray();
    const names = new Map((await col.travelers().find({ _id: { $in: rooms.flatMap((r) => r.occupants) } }).toArray()).map((t) => [String(t._id), t.name.split(' ')[0] + (t.name.split(' ')[1] ? ' ' + t.name.split(' ')[1][0] + '.' : '')]));
    return { published: true, rooms: rooms.map((r) => ({ name: r.name, type: r.type, members: r.occupants.map((o) => names.get(String(o)) ?? '?'), mine: r.occupants.filter((o) => mine.some((m) => String(m._id) === String(o))).map((o) => names.get(String(o))) })) };
  });

  // T-07 photos
  app.get('/portal/photos', pre, async (req) => {
    const { booking, trip } = await ctx(req); confirmed(booking);
    const ph = await col.photos().find({ trip_id: trip._id, status: 'visible' }).sort({ createdAt: -1 }).limit(300).toArray();
    return ph.map((p) => ({ id: p._id, url: signedUrl(p.file_key, 1800), mine: String(p.uploaded_by) === String(booking._id), createdAt: p.createdAt }));
  });
  app.post('/portal/photos', pre, async (req) => { // FR-SPACE-2
    const { booking, trip } = await ctx(req); confirmed(booking);
    const f = await readUpload(req);
    if (!f.mime.startsWith('image/')) throw new HttpError(415, 'Photos only');
    if (await col.photos().countDocuments({ trip_id: trip._id, uploaded_by: booking._id }) >= 200) throw new HttpError(429, 'Photo limit reached');
    const key = await putFile(f.buf, { prefix: `photos/${booking.tenant_id}/${trip._id}`, mime: f.mime });
    const doc = { _id: new ObjectId(), tenant_id: booking.tenant_id, trip_id: trip._id, uploaded_by: booking._id, file_key: key, status: 'visible' as const, mime: f.mime, createdAt: new Date() };
    await col.photos().insertOne(doc); return { id: doc._id };
  });
  app.delete('/portal/photos/:id', pre, async (req) => {
    const { booking } = await ctx(req);
    const p = await col.photos().findOneAndDelete({ _id: oid((req.params as any).id), uploaded_by: booking._id });
    if (p) await deleteFile(p.file_key); return { ok: true };
  });
  app.post('/portal/photos/:id/report', pre, async (req) => {
    const { booking, trip } = await ctx(req); confirmed(booking);
    await col.photos().updateOne({ _id: oid((req.params as any).id), trip_id: trip._id }, { $set: { status: 'reported' } }); return { ok: true };
  });

  // T-08 expenses
  app.get('/portal/people', pre, async (req) => {
    const { booking, trip } = await ctx(req); confirmed(booking);
    await requireFeature(booking.tenant_id, 'travelerExpenses');
    const tv = await col.travelers().find({ trip_id: trip._id }).toArray();
    const bookings = new Map((await col.bookings().find({ trip_id: trip._id, status: 'confirmed' }).toArray()).map((b) => [String(b._id), b]));
    return { me: (await myTravelers(booking)).map((t) => String(t._id)), people: tv.filter((t) => bookings.has(String(t.booking_id))).map((t) => ({ id: t._id, name: t.name })) };
  });
  app.get('/portal/expenses', pre, async (req) => {
    const { booking, trip } = await ctx(req); confirmed(booking);
    await requireFeature(booking.tenant_id, 'travelerExpenses');
    const [exps, tv, mine] = await Promise.all([col.expenses().find({ trip_id: trip._id, kind: 'shared' }).sort({ createdAt: -1 }).toArray(), col.travelers().find({ trip_id: trip._id }).toArray(), myTravelers(booking)]);
    const names = Object.fromEntries(tv.map((t) => [String(t._id), t.name]));
    const s = settle(exps.map((e) => ({ amount: e.amount, paid_by: String(e.paid_by), split_among: e.split_among.map(String) })));
    return { expenses: exps.map((e) => ({ ...e, mine: mine.some((m) => String(m._id) === String(e.paid_by)) })), names, balances: s.balances, settlements: s.settlements };
  });
  app.post('/portal/expenses', pre, async (req) => { // UC-11
    const { booking, trip } = await ctx(req); confirmed(booking);
    await requireFeature(booking.tenant_id, 'travelerExpenses');
    const b = bodyOf(req, z.object({ description: z.string().trim().min(1).max(150), amount: z.number().positive().max(1_000_000), paid_by: z.string(), split_among: z.array(z.string()).min(1).max(60) }));
    const mine = await myTravelers(booking);
    if (!mine.some((m) => String(m._id) === b.paid_by)) throw new HttpError(403, 'You can only add expenses paid by your own travelers');
    const valid = new Set((await col.travelers().find({ trip_id: trip._id }, { projection: { _id: 1 } }).toArray()).map((t) => String(t._id)));
    if (b.split_among.some((x) => !valid.has(x))) throw new HttpError(400, 'Unknown traveler in split');
    const doc = { _id: new ObjectId(), tenant_id: booking.tenant_id, trip_id: trip._id, description: b.description, amount: b.amount, paid_by: oid(b.paid_by), split_among: [...new Set(b.split_among)].map(oid), kind: 'shared' as const, createdAt: new Date() };
    await col.expenses().insertOne(doc); return doc;
  });
  app.delete('/portal/expenses/:id', pre, async (req) => {
    const { booking, trip } = await ctx(req);
    const mine = (await myTravelers(booking)).map((t) => t._id);
    await col.expenses().deleteOne({ _id: oid((req.params as any).id), trip_id: trip._id, kind: 'shared', paid_by: { $in: mine } }); return { ok: true };
  });

  // T-09 help
  app.get('/portal/help', pre, async (req) => {
    const { tenant, trip } = await ctx(req);
    const [faqs, session] = await Promise.all([col.faqs().find({ tenant_id: tenant._id }).limit(50).toArray(), col.sessions().findOne({ tenant_id: tenant._id })]);
    return { faqs: faqs.map((f) => ({ q: f.question, a: f.answer, category: f.category })), whatsappUrl: session?.number ? `https://wa.me/${session.number}` : undefined, emergency: trip.emergencyNumber, captain: trip.captainContact, cancellation: trip.policy };
  });
  void seatsAvailable;
}
