import { ObjectId } from 'mongodb';
import { config } from '../config.js';
import { col } from '../db.js';
import { token } from '../lib/crypto.js';
import { HttpError, log, money } from '../lib/util.js';
import type { Booking, BookingTraveler, Customer, Payment, Tenant, Trip } from '../types.js';
import { gatewayFor } from './gateway-pay.js';
import { bookSeatsDirect, calcRefund, convertHeldToBooked, holdSeats, releaseBooked, releaseHeld, seatsAvailable } from './seats.js';
import { notifyBooking, ctxFor } from './notify.js';
import { upsertLeadStage } from './leads.js';
import { sendText } from './messaging.js';
import { renderTemplate } from './templates.js';
import { baseVars } from './notify.js';

const REQUIRED_TASKS = ['details', 'emergency_contact', 'id_document', 'waiver'];

export async function createBooking(a: {
  tenant: Tenant; trip: Trip; customer: Customer; seats: number; pickup?: string; variant?: string; source: Booking['source'];
  travelers?: { name: string; age?: number; gender?: BookingTraveler['gender']; phone?: string }[];
}): Promise<Booking> {
  if (!Number.isInteger(a.seats) || a.seats < 1 || a.seats > 20) throw new HttpError(400, 'Seats must be 1-20');
  if (a.trip.status !== 'open' || !a.trip.published) throw new HttpError(409, 'Trip is not open for booking');
  const held = await holdSeats(a.trip._id, a.seats);
  if (!held) throw new HttpError(409, 'Not enough seats available');
  const delta = a.trip.variants?.find((v) => v.name === a.variant)?.priceDelta ?? 0;
  const travelers: BookingTraveler[] = Array.from({ length: a.seats }, (_, i) => ({
    _id: new ObjectId(), name: a.travelers?.[i]?.name ?? (i === 0 ? a.customer.name ?? 'Traveler 1' : `Traveler ${i + 1}`),
    age: a.travelers?.[i]?.age, gender: a.travelers?.[i]?.gender, phone: a.travelers?.[i]?.phone ?? (i === 0 ? a.customer.phone : undefined),
  }));
  const b: Booking = {
    _id: new ObjectId(), tenant_id: a.tenant._id, trip_id: a.trip._id, customer_id: a.customer._id, travelers, seats: a.seats,
    amount_total: (a.trip.price + delta) * a.seats, amount_paid: 0, amount_refunded: 0, status: 'held',
    hold_expires_at: new Date(Date.now() + (a.tenant.settings.holdMinutes || config.holdMinutes) * 60_000), pickup: a.pickup, variant: a.variant,
    createdAt: new Date(), source: a.source, portalToken: token(18), balanceRemindersSent: [],
  };
  await col.bookings().insertOne(b);
  await col.travelers().insertMany(travelers.map((t) => ({
    _id: new ObjectId(), tenant_id: b.tenant_id, booking_id: b._id, trip_id: b.trip_id, booking_traveler_id: t._id, name: t.name, age: t.age, gender: t.gender, phone: t.phone,
    detailsComplete: false, tasks: REQUIRED_TASKS.map((key) => ({ key, done: false })),
  })));
  await upsertLeadStage(a.tenant._id, a.customer._id, { stage: 'payment_pending', tripId: a.trip._id, seats: a.seats, pickup: a.pickup });
  return b;
}

export function advanceDue(trip: Trip, b: Booking): number {
  const adv = trip.advance_amount > 0 ? trip.advance_amount * b.seats : b.amount_total;
  return Math.max(0, Math.min(b.amount_total, adv) - b.amount_paid);
}
export const balanceDue = (b: Booking) => Math.max(0, b.amount_total - b.amount_paid);

/** Creates a payment record + gateway link. purpose=advance charges the advance (or the rest of it), balance charges everything remaining. */
export async function createPaymentLink(booking: Booking, purpose: 'advance' | 'balance' | 'full'): Promise<Payment> {
  const { tenant, trip, customer } = await ctxFor(booking);
  if (!tenant || !trip || !customer) throw new HttpError(404, 'Booking context missing');
  if (booking.status === 'cancelled' || booking.status === 'expired') throw new HttpError(409, `Booking is ${booking.status}`);
  const amount = purpose === 'advance' ? advanceDue(trip, booking) : balanceDue(booking);
  if (amount <= 0) throw new HttpError(409, 'Nothing to pay');
  const p: Payment = { _id: new ObjectId(), tenant_id: booking.tenant_id, booking_id: booking._id, trip_id: booking.trip_id, amount, method: 'gateway', status: 'created', purpose, createdAt: new Date(), eventIds: [] };
  const gw = gatewayFor(tenant);
  const link = await gw.createLink({
    amountPaise: amount * 100, referenceId: String(p._id), description: `${trip.title} – ${purpose}`, customer: { name: customer.name, phone: customer.phone },
    expiresAt: new Date(Math.max(Date.now() + 20 * 60_000, (booking.hold_expires_at?.getTime() ?? 0) + 3600_000, Date.now() + 24 * 3600_000)),
    callbackUrl: `${config.dashboardUrl}/t/${booking.portalToken}`,
  });
  p.gateway_link_id = link.linkId; p.link_url = link.url; p.status = 'pending';
  await col.payments().insertOne(p);
  return p;
}

/** Idempotent. Applies a successful payment exactly once. Used by webhooks, reconciliation and manual entry. */
export async function applyPayment(paymentId: ObjectId, info: { gatewayRef?: string; paidAt?: Date; eventId?: string; amount?: number; method?: Payment['method'] }): Promise<{ applied: boolean; reason?: string }> {
  // Atomic claim: only the first caller flips status to paid.
  const claimed = await col.payments().findOneAndUpdate(
    { _id: paymentId, status: { $in: ['created', 'pending', 'failed', 'expired'] }, ...(info.eventId ? { eventIds: { $ne: info.eventId } } : {}) },
    { $set: { status: 'paid', paid_at: info.paidAt ?? new Date(), ...(info.gatewayRef ? { gateway_ref: info.gatewayRef } : {}), ...(info.amount ? { amount: info.amount } : {}) }, ...(info.eventId ? { $push: { eventIds: info.eventId } } : {}) } as never,
    { returnDocument: 'after' },
  );
  if (!claimed) return { applied: false, reason: 'already processed' };
  const booking = await col.bookings().findOne({ _id: claimed.booking_id });
  if (!booking) return { applied: false, reason: 'booking missing' };

  // Already fully paid or cancelled → overpayment/duplicate; flag for refund and don't count.
  if (booking.paidInFull || booking.status === 'cancelled') {
    await col.payments().updateOne({ _id: claimed._id }, { $set: { status: 'duplicate', note: 'Duplicate/late payment — refund needed' } });
    const { alertOrganizer } = await import('./notify.js');
    await alertOrganizer(booking.tenant_id, 'Duplicate payment needs refund', `Payment ${money(claimed.amount)} on booking ${booking._id} was received after the booking was ${booking.status === 'cancelled' ? 'cancelled' : 'fully paid'}. Please refund.`);
    return { applied: false, reason: 'duplicate' };
  }

  let wasHeld = booking.status === 'held';
  if (booking.status === 'expired') {
    // Hold expired before payment arrived: try to take seats directly.
    if (await bookSeatsDirect(booking.trip_id, booking.seats)) wasHeld = false;
    else {
      await col.payments().updateOne({ _id: claimed._id }, { $set: { status: 'duplicate', note: 'Paid after hold expired and trip is full — refund needed' } });
      const { alertOrganizer } = await import('./notify.js');
      await alertOrganizer(booking.tenant_id, 'Payment on expired hold, trip full', `Payment ${money(claimed.amount)} arrived after the hold expired and seats are gone. Please refund booking ${booking._id}.`);
      return { applied: false, reason: 'trip full' };
    }
  }
  const paid = booking.amount_paid + claimed.amount;
  const full = paid >= booking.amount_total;
  const upd = await col.bookings().findOneAndUpdate({ _id: booking._id }, {
    $inc: { amount_paid: claimed.amount }, $set: { status: 'confirmed', paidInFull: full }, $unset: { hold_expires_at: '' },
  }, { returnDocument: 'after' });
  if (wasHeld) await convertHeldToBooked(booking.trip_id, booking.seats);
  await upsertLeadStage(booking.tenant_id, booking.customer_id, { stage: 'booked', tripId: booking.trip_id });
  const trip = await col.trips().findOne({ _id: booking.trip_id });
  if (trip) await col.customers().updateOne({ _id: booking.customer_id }, { $addToSet: { tags: `${trip.destination} ${trip.start_date.getFullYear()}` } });
  if (upd) {
    const first = booking.amount_paid === 0;
    await notifyBooking(upd, first ? 'booking_confirmation' : 'payment_received', {}, { critical: true, dedupe: `pay:${claimed._id}` });
    await ensureReminderSchedule(upd).catch((e) => log.error('schedule failed', e));
  }
  return { applied: true };
}

export async function recordManualPayment(booking: Booking, a: { amount: number; method: Payment['method']; note?: string; proofKey?: string; by?: ObjectId; purpose?: Payment['purpose'] }) {
  if (a.amount <= 0) throw new HttpError(400, 'Amount must be positive');
  if (a.amount > balanceDue(booking) && booking.status !== 'cancelled') throw new HttpError(400, `Amount exceeds balance (${money(balanceDue(booking))})`);
  const p: Payment = { _id: new ObjectId(), tenant_id: booking.tenant_id, booking_id: booking._id, trip_id: booking.trip_id, amount: a.amount, method: a.method, status: 'pending', purpose: a.purpose ?? 'other', createdAt: new Date(), note: a.note, proof_key: a.proofKey, eventIds: [], createdBy: a.by };
  await col.payments().insertOne(p);
  const r = await applyPayment(p._id, { paidAt: new Date(), method: a.method });
  return { payment: await col.payments().findOne({ _id: p._id }), ...r };
}

/** Releases held seats of an unpaid booking (hold expiry job or manual). */
export async function expireHold(b: Booking, notify = true) {
  const r = await col.bookings().findOneAndUpdate({ _id: b._id, status: 'held' }, { $set: { status: 'expired' }, $unset: { hold_expires_at: '' } }, { returnDocument: 'after' });
  if (!r) return false;
  await releaseHeld(b.trip_id, b.seats);
  await col.payments().updateMany({ booking_id: b._id, status: { $in: ['created', 'pending'] } }, { $set: { status: 'expired' } });
  await upsertLeadStage(b.tenant_id, b.customer_id, { stage: 'engaged', tripId: b.trip_id });
  if (notify) await notifyBooking(r, 'hold_expired', {}, { critical: false, dedupe: `holdexp:${b._id}` });
  await notifyWaitlist(b.trip_id);
  return true;
}

export async function cancelBooking(b: Booking, reason: string, by?: ObjectId) {
  if (b.status === 'cancelled') throw new HttpError(409, 'Already cancelled');
  const trip = await col.trips().findOne({ _id: b.trip_id });
  if (!trip) throw new HttpError(404, 'Trip missing');
  const refund = calcRefund(trip.policy, b.amount_paid - b.amount_refunded, trip.start_date);
  const wasHeld = b.status === 'held';
  await col.bookings().updateOne({ _id: b._id }, { $set: { status: 'cancelled', cancelledAt: new Date(), cancelReason: reason }, $unset: { hold_expires_at: '' } });
  if (wasHeld) await releaseHeld(b.trip_id, b.seats); else if (b.status === 'confirmed') await releaseBooked(b.trip_id, b.seats);
  await col.payments().updateMany({ booking_id: b._id, status: { $in: ['created', 'pending'] } }, { $set: { status: 'expired' } });
  // free rooms
  const tv = await col.travelers().find({ booking_id: b._id }).toArray();
  if (tv.length) await col.rooms().updateMany({ trip_id: b.trip_id }, { $pull: { occupants: { $in: tv.map((t) => t._id) } } } as never);
  await upsertLeadStage(b.tenant_id, b.customer_id, { stage: 'lost', tripId: b.trip_id });
  await col.scheduled().updateMany({ booking_id: b._id, status: 'pending' }, { $set: { status: 'cancelled' } });
  await notifyWaitlist(b.trip_id);
  return { suggestedRefund: refund, by };
}

export async function recordRefund(b: Booking, amount: number, reason: string, by?: ObjectId) {
  const refundable = b.amount_paid - b.amount_refunded;
  if (amount <= 0 || amount > refundable) throw new HttpError(400, `Refund must be between 1 and ${refundable}`);
  await col.refunds().insertOne({ _id: new ObjectId(), tenant_id: b.tenant_id, booking_id: b._id, trip_id: b.trip_id, amount, reason, processed_at: new Date(), by });
  await col.bookings().updateOne({ _id: b._id }, { $inc: { amount_refunded: amount } });
  const { tenant, trip, customer } = await ctxFor(b);
  if (tenant && trip && customer && b.status === 'cancelled') {
    const text = await renderTemplate(tenant._id, 'refund_recorded', { ...baseVars(tenant, trip, customer, b), amount: money(amount) });
    await sendText(tenant, customer, text, { sender: 'system', proactive: true, critical: false, transactional: true, idempotencyKey: `refund:${b._id}:${amount}` });
  }
}

export async function transferBooking(b: Booking, toTripId: ObjectId) {
  if (b.status !== 'confirmed' && b.status !== 'held') throw new HttpError(409, 'Only active bookings can be transferred');
  const to = await col.trips().findOne({ _id: toTripId, tenant_id: b.tenant_id });
  if (!to || to.status !== 'open') throw new HttpError(409, 'Target trip is not open');
  if (String(to._id) === String(b.trip_id)) throw new HttpError(400, 'Same trip');
  if (seatsAvailable(to) < b.seats) throw new HttpError(409, 'Not enough seats on target trip');
  const held = await holdSeats(toTripId, b.seats);
  if (!held) throw new HttpError(409, 'Not enough seats on target trip');
  if (b.status === 'confirmed') { await convertHeldToBooked(toTripId, b.seats); await releaseBooked(b.trip_id, b.seats); } else await releaseHeld(b.trip_id, b.seats);
  // seats on a 'held' booking move as held on the new trip
  if (b.status === 'held') { /* held seats were taken on target via holdSeats above */ }
  const total = to.price * b.seats;
  await col.bookings().updateOne({ _id: b._id }, { $set: { trip_id: toTripId, amount_total: total, paidInFull: b.amount_paid >= total } });
  await col.travelers().updateMany({ booking_id: b._id }, { $set: { trip_id: toTripId } });
  await col.payments().updateMany({ booking_id: b._id }, { $set: { trip_id: toTripId } });
  await col.documents().updateMany({ booking_id: b._id }, { $set: { trip_id: toTripId } });
  const tv = await col.travelers().find({ booking_id: b._id }).toArray();
  await col.rooms().updateMany({ trip_id: b.trip_id }, { $pull: { occupants: { $in: tv.map((t) => t._id) } } } as never);
  await col.scheduled().updateMany({ booking_id: b._id, status: 'pending' }, { $set: { status: 'cancelled' } });
  const nb = await col.bookings().findOne({ _id: b._id });
  if (nb?.status === 'confirmed') await ensureReminderSchedule(nb);
  await notifyWaitlist(b.trip_id);
}

export async function notifyWaitlist(tripId: ObjectId) {
  const trip = await col.trips().findOne({ _id: tripId });
  if (!trip || trip.status !== 'open') return;
  const tn = await col.tenants().findOne({ _id: trip.tenant_id }, { projection: { settings: 1 } });
  if (!tn?.settings.features?.waitlist) return;
  let avail = seatsAvailable(trip);
  const tenant = await col.tenants().findOne({ _id: trip.tenant_id });
  if (!tenant) return;
  for (const w of trip.waitlist ?? []) {
    if (w.notified || w.seats > avail) continue;
    const customer = await col.customers().findOne({ _id: w.customer_id });
    if (!customer) continue;
    const text = await renderTemplate(tenant._id, 'waitlist_open', { ...baseVars(tenant, trip, customer) });
    // Waitlisted customers explicitly asked to be told → treat as opted in for this trip.
    await sendText(tenant, customer, text, { sender: 'system', proactive: true, critical: false, transactional: true, idempotencyKey: `wl:${tripId}:${w.customer_id}:${trip.seats_booked}` });
    await col.trips().updateOne({ _id: tripId, 'waitlist.customer_id': w.customer_id }, { $set: { 'waitlist.$.notified': true } });
    avail -= w.seats;
  }
}

/** Creates the automatic reminder schedule for a confirmed booking (UC-06, UC-09). Idempotent via dedupeKey. */
export async function ensureReminderSchedule(b: Booking) {
  const trip = await col.trips().findOne({ _id: b.trip_id });
  if (!trip) return;
  const D = 86400_000;
  const at9 = (d: Date, offsetDays: number) => { const x = new Date(d.getTime() + offsetDays * D); const ist = new Date(x.getTime() + 5.5 * 3600_000); return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 9, 0) - 5.5 * 3600_000); };
  const plan: { key: string; at: Date; critical?: boolean }[] = [
    { key: 'pre_trip_checklist', at: at9(trip.start_date, -3) }, { key: 'pickup_details', at: at9(trip.start_date, -1), critical: true },
    { key: 'departure_day', at: at9(trip.start_date, 0), critical: true }, { key: 'post_trip_review', at: at9(trip.end_date, 1) },
  ];
  if (trip.balance_due_date && !b.paidInFull) for (const d of [7, 3, 1]) plan.push({ key: 'balance_reminder', at: at9(trip.balance_due_date, -d) });
  for (const p of plan) {
    if (p.at.getTime() < Date.now() - 3600_000) continue;
    await col.scheduled().updateOne({ dedupeKey: `${b._id}:${p.key}:${p.at.toISOString().slice(0, 10)}` }, {
      $setOnInsert: { _id: new ObjectId(), tenant_id: b.tenant_id, booking_id: b._id, customer_id: b.customer_id, trip_id: b.trip_id, template_key: p.key, send_at: p.at, status: 'pending', kind: 'auto', critical: !!p.critical },
    }, { upsert: true });
  }
}
