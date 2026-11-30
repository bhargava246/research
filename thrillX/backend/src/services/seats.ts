import type { ObjectId } from 'mongodb';
import { col } from '../db.js';
import type { Policy, Trip } from '../types.js';

export const seatsAvailable = (t: Pick<Trip, 'seats_total' | 'seats_held' | 'seats_booked'>) => Math.max(0, t.seats_total - t.seats_held - t.seats_booked);

/** Atomically hold seats. Fails (null) if not enough remain — prevents overselling under concurrency. */
export async function holdSeats(tripId: ObjectId, seats: number): Promise<Trip | null> {
  return col.trips().findOneAndUpdate(
    { _id: tripId, status: 'open', published: true, $expr: { $gte: [{ $subtract: ['$seats_total', { $add: ['$seats_held', '$seats_booked'] }] }, seats] } },
    { $inc: { seats_held: seats } }, { returnDocument: 'after' },
  );
}
export async function releaseHeld(tripId: ObjectId, seats: number) {
  await col.trips().updateOne({ _id: tripId, seats_held: { $gte: seats } }, { $inc: { seats_held: -seats } });
  await refreshTripStatus(tripId);
}
/** held → booked */
export async function convertHeldToBooked(tripId: ObjectId, seats: number) {
  await col.trips().updateOne({ _id: tripId, seats_held: { $gte: seats } }, { $inc: { seats_held: -seats, seats_booked: seats } });
  await refreshTripStatus(tripId);
}
/** Directly book seats (when hold had already expired but payment came in). */
export async function bookSeatsDirect(tripId: ObjectId, seats: number): Promise<boolean> {
  const r = await col.trips().findOneAndUpdate(
    { _id: tripId, $expr: { $gte: [{ $subtract: ['$seats_total', { $add: ['$seats_held', '$seats_booked'] }] }, seats] } },
    { $inc: { seats_booked: seats } }, { returnDocument: 'after' });
  if (r) await refreshTripStatus(tripId);
  return !!r;
}
export async function releaseBooked(tripId: ObjectId, seats: number) {
  await col.trips().updateOne({ _id: tripId, seats_booked: { $gte: seats } }, { $inc: { seats_booked: -seats } });
  await refreshTripStatus(tripId);
}
export async function refreshTripStatus(tripId: ObjectId) {
  const t = await col.trips().findOne({ _id: tripId });
  if (!t || t.status === 'draft' || t.status === 'completed' || t.status === 'closed') return;
  const full = seatsAvailable(t) === 0;
  if (full && t.status === 'open') await col.trips().updateOne({ _id: tripId }, { $set: { status: 'full' } });
  if (!full && t.status === 'full') await col.trips().updateOne({ _id: tripId }, { $set: { status: 'open' } });
}

/** Refund per cancellation policy tiers: e.g. [{daysBefore:30,refundPercent:90},{daysBefore:15,refundPercent:50}] */
export function calcRefund(policy: Policy, amountPaid: number, tripStart: Date, at = new Date()) {
  const days = Math.floor((tripStart.getTime() - at.getTime()) / 86400_000);
  const tiers = [...(policy.cancellation ?? [])].sort((a, b) => b.daysBefore - a.daysBefore);
  const tier = tiers.find((t) => days >= t.daysBefore);
  const percent = tier?.refundPercent ?? 0;
  return { percent, amount: Math.round((amountPaid * percent) / 100), daysBefore: days };
}
