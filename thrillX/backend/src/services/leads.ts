import { ObjectId } from 'mongodb';
import { col } from '../db.js';
import type { Lead } from '../types.js';

const ORDER: Lead['stage'][] = ['new', 'engaged', 'payment_pending', 'booked', 'lost'];

/** Create-or-update the lead for (customer, trip). Never moves a Booked lead backwards unless explicit. */
export async function upsertLeadStage(tenantId: ObjectId, customerId: ObjectId, a: { stage: Lead['stage']; tripId?: ObjectId | null; source?: string; seats?: number; pickup?: string; botHandled?: boolean; force?: boolean }) {
  const q: Record<string, unknown> = { tenant_id: tenantId, customer_id: customerId };
  const open = await col.leads().findOne({ ...q, ...(a.tripId ? { trip_id: a.tripId } : {}), stage: { $nin: ['lost'] } }, { sort: { createdAt: -1 } })
    ?? await col.leads().findOne({ ...q, trip_id: null, stage: { $nin: ['lost', 'booked'] } });
  const now = new Date();
  if (open) {
    const regress = ORDER.indexOf(a.stage) < ORDER.indexOf(open.stage) && a.stage !== 'lost' && !a.force;
    const stage = regress && !(open.stage === 'payment_pending' && a.stage === 'engaged') ? open.stage : a.stage;
    await col.leads().updateOne({ _id: open._id }, { $set: { stage, updatedAt: now, ...(a.tripId ? { trip_id: a.tripId } : {}), ...(a.seats ? { seats: a.seats } : {}), ...(a.pickup ? { pickup: a.pickup } : {}), ...(a.source && !open.source ? { source: a.source } : {}) } });
    return open._id;
  }
  const id = new ObjectId();
  await col.leads().insertOne({ _id: id, tenant_id: tenantId, customer_id: customerId, trip_id: a.tripId ?? null, stage: a.stage, source: a.source, createdAt: now, updatedAt: now, firstInboundAt: now, seats: a.seats, pickup: a.pickup, botHandled: !!a.botHandled });
  return id;
}
