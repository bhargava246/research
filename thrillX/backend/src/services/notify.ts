import { ObjectId } from 'mongodb';
import { config } from '../config.js';
import { col } from '../db.js';
import { fmtDate, money } from '../lib/util.js';
import type { Booking, Customer, Tenant, Trip } from '../types.js';
import { sendText } from './messaging.js';
import { renderTemplate } from './templates.js';
import { vary } from './antiban.js';

export const portalLink = (b: Pick<Booking, 'portalToken'>) => `${config.dashboardUrl}/t/${b.portalToken}`;

export async function ctxFor(booking: Booking) {
  const [tenant, trip, customer] = await Promise.all([
    col.tenants().findOne({ _id: booking.tenant_id }), col.trips().findOne({ _id: booking.trip_id }), col.customers().findOne({ _id: booking.customer_id }),
  ]);
  return { tenant: tenant as Tenant | null, trip: trip as Trip | null, customer: customer as Customer | null };
}

export function baseVars(tenant: Tenant, trip: Trip, customer: Customer, booking?: Booking): Record<string, string | number | undefined> {
  const balance = booking ? Math.max(0, booking.amount_total - booking.amount_paid) : 0;
  return {
    name: customer.name?.split(' ')[0] || 'there', trip: trip.title, date: fmtDate(trip.start_date), brand: tenant.brand || tenant.name,
    amount: booking ? money(booking.amount_paid) : money(trip.price), balance: money(balance),
    due: trip.balance_due_date ? fmtDate(trip.balance_due_date) : 'the due date', portal: booking ? portalLink(booking) : '',
    pickup: trip.pickup_points.map((p) => `${p.name}${p.time ? ' @ ' + p.time : ''}`).join(' / ') || 'to be shared', captain: trip.captainContact || 'will be shared',
    emergency: trip.emergencyNumber || trip.captainContact || 'will be shared', packing: trip.packingList || trip.policy.packingList || 'see your trip page',
    weather: trip.weatherNote || 'check forecast before departure', hold: tenant.settings.holdMinutes,
  };
}

/** Send a templated, booking-related message. Booking-critical ones bypass quiet hours. */
export async function notifyBooking(booking: Booking, key: string, extra: Record<string, string | number | undefined> = {}, opts: { critical?: boolean; dedupe?: string; notBefore?: Date } = {}) {
  const { tenant, trip, customer } = await ctxFor(booking);
  if (!tenant || !trip || !customer) return;
  const text = await renderTemplate(tenant._id, key, { ...baseVars(tenant, trip, customer, booking), ...extra });
  return sendText(tenant, customer, vary(text), {
    sender: 'system', proactive: true, critical: opts.critical ?? true, transactional: true, idempotencyKey: opts.dedupe, notBefore: opts.notBefore,
  });
}

export async function alertOrganizer(tenantId: ObjectId, subject: string, body: string) {
  const { sendEmail } = await import('../lib/email.js');
  const tenant = await col.tenants().findOne({ _id: tenantId });
  const owner = await col.users().findOne({ tenant_id: tenantId, role: 'owner' });
  await sendEmail(tenant?.settings.alertEmail || owner?.email || '', `[TripDesk] ${subject}`, body);
}
