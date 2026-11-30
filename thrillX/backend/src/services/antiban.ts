import type { ObjectId } from 'mongodb';
import { config } from '../config.js';
import { col } from '../db.js';
import { istHour, rand } from '../lib/util.js';
import type { Customer, Tenant, WaSession } from '../types.js';

export type SendDecision = { ok: true } | { ok: false; reason: string; defer?: Date };

/** Any prior relationship: a booking in any status, or an explicit waitlist request. Used for transactional notices. */
export async function hasRelationship(tenantId: ObjectId, customerId: ObjectId) {
  if (await col.bookings().findOne({ tenant_id: tenantId, customer_id: customerId }, { projection: { _id: 1 } })) return true;
  return !!(await col.trips().findOne({ tenant_id: tenantId, 'waitlist.customer_id': customerId }, { projection: { _id: 1 } }));
}

export async function hasActiveBooking(tenantId: ObjectId, customerId: ObjectId) {
  return !!(await col.bookings().findOne({ tenant_id: tenantId, customer_id: customerId, status: { $in: ['held', 'confirmed'] } }, { projection: { _id: 1 } }));
}

/** ABR-1/2/6/7 + FR-MSG-6. `proactive` = not a direct reply to a recent inbound message. */
export async function canMessage(
  tenant: Pick<Tenant, '_id'>, customer: Customer, opts: { proactive: boolean; critical?: boolean; broadcast?: boolean; transactional?: boolean }, at = new Date(),
): Promise<SendDecision> {
  if (customer.opted_out) return { ok: false, reason: 'Customer opted out (STOP)' };
  const windowMs = config.antiBan.replyWindowHours * 3600_000;
  const recentInbound = customer.lastInboundAt && at.getTime() - customer.lastInboundAt.getTime() < windowMs;
  if (!opts.proactive) {
    if (recentInbound) return { ok: true };
    // Staff/bot replying outside the window: only to people with an active booking.
    if (await hasActiveBooking(tenant._id, customer._id)) return { ok: true };
    return { ok: false, reason: 'Reply window closed: this person has not messaged within 24h (replies-first rule)' };
  }
  // proactive
  const active = (await hasActiveBooking(tenant._id, customer._id)) || (!!opts.transactional && (await hasRelationship(tenant._id, customer._id)));
  const optedIn = customer.opted_in && !customer.opted_out;
  if (opts.broadcast ? !optedIn && !active : !active && !optedIn) return { ok: false, reason: 'Proactive messages allowed only for active bookings or opted-in customers' };
  if (!customer.lastInboundAt && !active && !optedIn) return { ok: false, reason: 'No cold outreach' };
  const h = istHour(at);
  const { start, end } = config.quietHours;
  const quiet = h >= start || h < end;
  if (quiet && !opts.critical) {
    const d = new Date(at); // defer to next 8am IST
    const istNow = new Date(at.getTime() + 5.5 * 3600_000);
    const next = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate() + (h >= start ? 1 : 0), end, rand(0, 30)));
    d.setTime(next.getTime() - 5.5 * 3600_000);
    return { ok: false, reason: 'Quiet hours', defer: d };
  }
  return { ok: true };
}

export function dailyCap(tenant: Tenant, session: Pick<WaSession, 'linkedAt'> | null): number {
  if (tenant.settings.dailyCap) return tenant.settings.dailyCap;
  const linked = session?.linkedAt;
  const days = linked ? (Date.now() - linked.getTime()) / 86400_000 : 0;
  return days < config.antiBan.warmupDays ? config.antiBan.warmupCap : config.antiBan.normalCap;
}
export const warmupActive = (s: Pick<WaSession, 'linkedAt'> | null) =>
  !s?.linkedAt || (Date.now() - s.linkedAt.getTime()) / 86400_000 < config.antiBan.warmupDays;

export const istDateKey = (d = new Date()) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** ABR-8: slight textual variation so identical messages are not blasted. */
export function vary(text: string): string {
  const tails = ['', '', ' 🙂', ' 🙏', ' 😊'];
  const swaps: [RegExp, string[]][] = [[/^Hi\b/, ['Hi', 'Hello', 'Hey']], [/Thanks\b/, ['Thanks', 'Thank you']], [/!$/, ['!', '.']]];
  let t = text;
  for (const [re, opts] of swaps) if (re.test(t)) t = t.replace(re, opts[Math.floor(Math.random() * opts.length)]);
  return t + tails[Math.floor(Math.random() * tails.length)];
}

/** Hard limits for broadcasts (UC-12). Returns null if safe, else a block reason. */
export function broadcastSafety(recipients: number, tenant: Tenant, session: WaSession | null, sentToday: number): string | null {
  const cap = dailyCap(tenant, session);
  const budget = Math.max(0, Math.floor(cap * 0.5) - sentToday); // leave half the cap for conversational replies
  if (recipients > budget) return `Too many recipients for a safe send (${recipients} > ${budget} remaining broadcast budget today). Split over days or migrate to the official WhatsApp Cloud API.`;
  if (recipients > 100) return 'Over 100 recipients: migrate to the official WhatsApp Cloud API before broadcasting at this volume.';
  return null;
}
