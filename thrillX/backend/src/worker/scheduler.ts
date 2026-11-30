import { ObjectId } from 'mongodb';
import { col } from '../db.js';
import { log, sleep, istHour } from '../lib/util.js';
import { processInbound } from './inbound.js';
import { applyPayment, balanceDue, createPaymentLink, expireHold } from '../services/bookings.js';
import { notifyBooking, alertOrganizer, ctxFor, baseVars } from '../services/notify.js';
import { gatewayFor } from '../services/gateway-pay.js';
import { sendText } from '../services/messaging.js';
import { renderTemplate } from '../services/templates.js';
import { vary } from '../services/antiban.js';

let stopped = false;
export const stopWorker = () => { stopped = true; };

/** Worker: bot inbound consumer (durable queue with retries + dead-letter) and the scheduler tick. */
export async function startWorker() {
  void inboundLoop();
  void schedulerLoop();
  log.info('Worker started (bot + scheduler)');
}

async function inboundLoop() {
  while (!stopped) {
    try {
      await col.inbound().updateMany({ status: 'processing', lockedAt: { $lt: new Date(Date.now() - 120_000) } }, { $set: { status: 'pending' } });
      for (let i = 0; i < 20; i++) {
        const item = await col.inbound().findOneAndUpdate({ status: 'pending' }, { $set: { status: 'processing', lockedAt: new Date() }, $inc: { attempts: 1 } }, { sort: { createdAt: 1 }, returnDocument: 'after' });
        if (!item) break;
        try { await processInbound(item.msg); await col.inbound().updateOne({ _id: item._id }, { $set: { status: 'done' } }); }
        catch (e) {
          log.error('inbound failed', (e as Error).message);
          await col.inbound().updateOne({ _id: item._id }, { $set: { status: item.attempts >= 5 ? 'dead' : 'pending', error: (e as Error).message } });
        }
      }
    } catch (e) { log.error('inbound loop', e); }
    await sleep(700);
  }
}

async function schedulerLoop() {
  let n = 0;
  while (!stopped) {
    try {
      await expireHolds(); await dueScheduled(); await handoffHolding();
      if (n % 12 === 0) { await reconcilePayments(); await detailsReminders(); await leadFollowups(); await completeTrips(); }
    } catch (e) { log.error('scheduler tick', e); }
    n++;
    await sleep(5000);
  }
}

export async function expireHolds() {
  const now = new Date();
  // one reminder shortly before expiry
  const soon = await col.bookings().find({ status: 'held', holdReminderSent: { $ne: true }, hold_expires_at: { $lte: new Date(now.getTime() + 10 * 60_000), $gt: now } }).limit(50).toArray();
  for (const b of soon) {
    const claimed = await col.bookings().updateOne({ _id: b._id, holdReminderSent: { $ne: true } }, { $set: { holdReminderSent: true } });
    if (!claimed.modifiedCount) continue;
    const p = await col.payments().findOne({ booking_id: b._id, status: 'pending', method: 'gateway' }, { sort: { createdAt: -1 } });
    await notifyBooking(b, 'hold_reminder', { link: p?.link_url ?? '' }, { critical: false, dedupe: `holdrem:${b._id}` });
  }
  const due = await col.bookings().find({ status: 'held', hold_expires_at: { $lte: now } }).limit(100).toArray();
  for (const b of due) {
    // Last-chance reconciliation: the webhook may be late (UC-05 alt flow).
    if (await reconcileBooking(b._id)) continue;
    await expireHold(b);
  }
}

async function reconcileBooking(bookingId: ObjectId): Promise<boolean> {
  const pays = await col.payments().find({ booking_id: bookingId, status: 'pending', method: 'gateway', gateway_link_id: { $exists: true } }).toArray();
  for (const p of pays) {
    const tenant = await col.tenants().findOne({ _id: p.tenant_id });
    if (!tenant) continue;
    try {
      const st = await gatewayFor(tenant).fetchLinkStatus(p.gateway_link_id!);
      if (st.paid) { const r = await applyPayment(p._id, { gatewayRef: st.paymentId, eventId: `reconcile:${p._id}`, paidAt: new Date() }); if (r.applied) return true; }
    } catch (e) { log.warn('reconcile failed', (e as Error).message); }
  }
  return false;
}

/** Periodic reconciliation of pending gateway payments older than 10 minutes. */
export async function reconcilePayments() {
  const old = await col.payments().find({ status: 'pending', method: 'gateway', createdAt: { $lt: new Date(Date.now() - 10 * 60_000), $gt: new Date(Date.now() - 3 * 86400_000) } }).limit(100).toArray();
  for (const p of old) await reconcileBooking(p.booking_id);
}

export async function dueScheduled() {
  const now = new Date();
  for (let i = 0; i < 100; i++) {
    const s = await col.scheduled().findOneAndUpdate({ status: 'pending', send_at: { $lte: now } }, { $set: { status: 'sent' } }, { sort: { send_at: 1 } });
    if (!s) return;
    try {
      const customer = await col.customers().findOne({ _id: s.customer_id });
      const tenant = await col.tenants().findOne({ _id: s.tenant_id });
      if (!customer || !tenant) { await col.scheduled().updateOne({ _id: s._id }, { $set: { status: 'skipped' } }); continue; }
      if (s.broadcast_id && s.body) { // broadcast item
        const r = await sendText(tenant, customer, vary(s.body), { sender: 'system', proactive: true, critical: false, broadcast: true, idempotencyKey: `sch:${s._id}` });
        if (!r.queued) await col.scheduled().updateOne({ _id: s._id }, { $set: { status: 'skipped', error: r.reason } });
        continue;
      }
      const booking = s.booking_id ? await col.bookings().findOne({ _id: s.booking_id }) : null;
      if (booking) {
        if (booking.status !== 'confirmed') { await col.scheduled().updateOne({ _id: s._id }, { $set: { status: 'skipped', error: `booking ${booking.status}` } }); continue; }
        if (s.template_key === 'balance_reminder') {
          if (balanceDue(booking) <= 0) { await col.scheduled().updateOne({ _id: s._id }, { $set: { status: 'skipped', error: 'paid' } }); continue; }
          if (customer.opted_out) { await col.scheduled().updateOne({ _id: s._id }, { $set: { status: 'skipped', error: 'opted out' } }); await alertOrganizer(s.tenant_id, 'Follow up personally: balance due', `${customer.name ?? customer.phone} opted out of reminders but has a balance due on booking ${booking._id}.`); continue; }
          const p = await createPaymentLink(booking, 'balance').catch(() => null);
          const r = await notifyBooking(booking, 'balance_reminder', { link: p?.link_url ?? '' }, { critical: false, dedupe: `sch:${s._id}` });
          if (r && !r.queued) await col.scheduled().updateOne({ _id: s._id }, { $set: { status: 'skipped', error: r.reason } });
          continue;
        }
        const r = await notifyBooking(booking, s.template_key, {}, { critical: !!s.critical, dedupe: `sch:${s._id}` });
        if (r && !r.queued) await col.scheduled().updateOne({ _id: s._id }, { $set: { status: 'skipped', error: r.reason } });
      }
    } catch (e) { log.error('scheduled failed', e); await col.scheduled().updateOne({ _id: s._id }, { $set: { status: 'failed', error: (e as Error).message } }); }
  }
}

/** UC-03 alt flow: one gentle holding message if staff have not replied, and re-alert. */
export async function handoffHolding() {
  const convs = await col.conversations().find({ status: 'human', needsHuman: true, holdingSentAt: { $exists: false }, handoffAt: { $lte: new Date(Date.now() - 10 * 60_000) } }).limit(30).toArray();
  for (const c of convs) {
    const tenant = await col.tenants().findOne({ _id: c.tenant_id });
    const customer = await col.customers().findOne({ _id: c.customer_id });
    if (!tenant || !customer) continue;
    const mins = tenant.settings.holdingMessageMinutes ?? 10;
    if (c.handoffAt && Date.now() - c.handoffAt.getTime() < mins * 60_000) continue;
    const staffReplied = await col.messages().findOne({ conversation_id: c._id, sender: 'human', timestamp: { $gt: c.handoffAt ?? new Date(0) } });
    await col.conversations().updateOne({ _id: c._id }, { $set: { holdingSentAt: new Date() } });
    if (staffReplied) continue;
    await sendText(tenant, customer, await renderTemplate(tenant._id, 'holding_message', {}), { sender: 'system' });
    await alertOrganizer(c.tenant_id, `Still waiting: ${customer.name ?? customer.phone}`, `A customer has been waiting ${mins}+ minutes for a human reply. Reason: ${c.handoffReason}`);
  }
}

/** FR-TRV-3: remind travelers with incomplete tasks, at most every 3 days, only inside 21 days of departure. */
export async function detailsReminders() {
  const soon = await col.trips().find({ status: { $in: ['open', 'full'] }, start_date: { $gt: new Date(), $lt: new Date(Date.now() + 21 * 86400_000) } }).toArray();
  for (const trip of soon) {
    const incomplete = await col.travelers().find({ trip_id: trip._id, 'tasks.done': false }).toArray();
    const bookingIds = [...new Set(incomplete.map((t) => String(t.booking_id)))];
    const bucket = Math.floor(Date.now() / (3 * 86400_000));
    for (const bid of bookingIds) {
      const b = await col.bookings().findOne({ _id: new ObjectId(bid), status: 'confirmed' });
      if (b) await notifyBooking(b, 'details_reminder', {}, { critical: false, dedupe: `details:${bid}:${bucket}` });
    }
  }
}

/** FR-BOT-8: one gentle follow-up to a quiet lead, inside the 24h reply window and outside quiet hours. */
export async function leadFollowups() {
  const h = istHour();
  if (h >= 21 || h < 9) return;
  const leads = await col.leads().find({ stage: { $in: ['engaged', 'payment_pending'] }, botHandled: true, updatedAt: { $lt: new Date(Date.now() - 6 * 3600_000), $gt: new Date(Date.now() - 20 * 3600_000) } }).limit(50).toArray();
  for (const l of leads) {
    const [tenant, customer, conv] = await Promise.all([col.tenants().findOne({ _id: l.tenant_id }), col.customers().findOne({ _id: l.customer_id }), col.conversations().findOne({ tenant_id: l.tenant_id, customer_id: l.customer_id })]);
    if (!tenant || !customer || !tenant.settings.botEnabled || conv?.status === 'human') continue;
    const trip = l.trip_id ? await col.trips().findOne({ _id: l.trip_id }) : null;
    const name = customer.name?.split(' ')[0] ?? 'there';
    const body = trip ? `Hi ${name}, just checking in — still interested in ${trip.title}? Happy to answer any questions or hold seats for you 🙂` : `Hi ${name}, just checking in — can I help you pick a trip? 🙂`;
    await sendText(tenant, customer, vary(body), { sender: 'bot', idempotencyKey: `followup:${l._id}`, botMeta: { intent: 'followup', language: 'en', dataUsed: trip ? [`trip:${trip._id}`] : [] } });
  }
}

async function completeTrips() {
  await col.trips().updateMany({ status: { $in: ['open', 'full'] }, end_date: { $lt: new Date(Date.now() - 86400_000) } }, { $set: { status: 'completed' } });
}
void ctxFor; void baseVars;
