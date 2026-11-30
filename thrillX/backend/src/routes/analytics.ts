import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { col } from '../db.js';
import { staff, tenantOf } from '../auth.js';
import { queryOf } from './helpers.js';
import { seatsAvailable } from '../services/seats.js';
import { balanceDue } from '../services/bookings.js';

const owner = staff('owner');
const median = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export async function analyticsRoutes(app: FastifyInstance) {
  // S-02 Home (FR-RPT-1)
  app.get('/analytics/home', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const now = new Date();
    const startOfDay = new Date(now); startOfDay.setHours(0, 0, 0, 0);
    const weekAgo = new Date(now.getTime() - 7 * 86400_000);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const [leadsToday, resp, bookingsWeek, rev, bookings, trips, session, needsHuman, docsPending] = await Promise.all([
      col.leads().countDocuments({ tenant_id: t, createdAt: { $gte: startOfDay } }),
      col.leads().find({ tenant_id: t, firstResponseMs: { $exists: true }, createdAt: { $gt: new Date(now.getTime() - 30 * 86400_000) } }, { projection: { firstResponseMs: 1 } }).toArray(),
      col.bookings().countDocuments({ tenant_id: t, status: 'confirmed', createdAt: { $gte: weekAgo } }),
      col.payments().aggregate([{ $match: { tenant_id: t, status: 'paid', paid_at: { $gte: monthStart } } }, { $group: { _id: null, v: { $sum: '$amount' } } }]).toArray(),
      col.bookings().find({ tenant_id: t, status: 'confirmed' }).toArray(),
      col.trips().find({ tenant_id: t, status: { $in: ['open', 'full'] }, end_date: { $gte: now } }).sort({ start_date: 1 }).limit(10).toArray(),
      col.sessions().findOne({ tenant_id: t }),
      col.conversations().countDocuments({ tenant_id: t, needsHuman: true }),
      col.documents().countDocuments({ tenant_id: t, status: 'pending' }),
    ]);
    const [holdsSoon, waiting] = await Promise.all([
      col.bookings().countDocuments({ tenant_id: t, status: 'held', hold_expires_at: { $lte: new Date(now.getTime() + 30 * 60_000), $gt: now } }),
      col.conversations().countDocuments({ tenant_id: t, needsHuman: true, handoffAt: { $lte: new Date(now.getTime() - 10 * 60_000) } }),
    ]);
    const pending = bookings.reduce((s, b) => s + balanceDue(b), 0);
    const overdue = bookings.filter((b) => balanceDue(b) > 0).length;
    const alerts: { level: 'error' | 'warn' | 'info'; text: string; href?: string }[] = [];
    if (!session || ['logged_out', 'banned', 'disconnected'].includes(session.status)) alerts.push({ level: 'error', text: session?.status === 'banned' ? 'WhatsApp number restricted — sending stopped' : 'WhatsApp is not connected', href: '/whatsapp' });
    if (session?.needsManualResume) alerts.push({ level: 'warn', text: 'Sending is paused. Confirm to resume queued messages.', href: '/whatsapp' });
    if (waiting) alerts.push({ level: 'error', text: `${waiting} customer(s) waiting 10+ min for a human reply`, href: '/inbox' });
    if (holdsSoon) alerts.push({ level: 'warn', text: `${holdsSoon} seat hold(s) expire within 30 min — nudge them to pay`, href: '/trips' });
    if (needsHuman) alerts.push({ level: 'warn', text: `${needsHuman} conversation(s) need a human reply`, href: '/inbox' });
    if (overdue) alerts.push({ level: 'info', text: `${overdue} booking(s) with pending balance`, href: '/trips' });
    if (docsPending) alerts.push({ level: 'info', text: `${docsPending} document(s) waiting for verification`, href: '/trips' });
    return {
      newLeadsToday: leadsToday, medianResponseSec: median(resp.map((r) => r.firstResponseMs! / 1000)), bookingsThisWeek: bookingsWeek, revenueThisMonth: rev[0]?.v ?? 0, pendingPayments: pending, alerts,
      upcomingTrips: trips.map((x) => ({ _id: x._id, title: x.title, start_date: x.start_date, seats_total: x.seats_total, seats_filled: x.seats_booked + x.seats_held, seats_available: seatsAvailable(x) })),
    };
  });

  // S-13 Analytics (FR-RPT-3/4/5)
  app.get('/analytics/overview', { preHandler: owner }, async (req) => {
    const t = tenantOf(req);
    const { days } = queryOf(req, z.object({ days: z.coerce.number().min(1).max(365).default(30) }));
    const since = new Date(Date.now() - days * 86400_000);
    const [leads, trips, pays, botMsgs, convs, handoffs] = await Promise.all([
      col.leads().find({ tenant_id: t, createdAt: { $gte: since } }).toArray(),
      col.trips().find({ tenant_id: t }).toArray(),
      col.payments().find({ tenant_id: t, status: 'paid', paid_at: { $gte: since } }).toArray(),
      col.messages().countDocuments({ tenant_id: t, sender: 'bot', timestamp: { $gte: since } }),
      col.conversations().countDocuments({ tenant_id: t, last_message_at: { $gte: since } }),
      col.conversations().countDocuments({ tenant_id: t, handoffAt: { $gte: since } }),
    ]);
    const stageCount = (s: string) => leads.filter((l) => l.stage === s).length;
    const total = leads.length, engaged = leads.filter((l) => l.stage !== 'new').length, booked = stageCount('booked');
    const sources: Record<string, { leads: number; booked: number }> = {};
    for (const l of leads) { const s = l.source ?? 'unknown'; (sources[s] ??= { leads: 0, booked: 0 }).leads++; if (l.stage === 'booked') sources[s].booked++; }
    const byDay: Record<string, { sum: number; n: number }> = {};
    for (const l of leads) if (l.firstResponseMs != null) { const d = l.createdAt.toISOString().slice(0, 10); (byDay[d] ??= { sum: 0, n: 0 }).sum += l.firstResponseMs; byDay[d].n++; }
    const tripRev = new Map<string, number>(); for (const p of pays) tripRev.set(String(p.trip_id), (tripRev.get(String(p.trip_id)) ?? 0) + p.amount);
    const resp = leads.filter((l) => l.firstResponseMs != null).map((l) => l.firstResponseMs! / 1000);
    // Pilot KPIs: enquiry → advance paid (hours) and share of payments that needed no manual chasing (gateway-paid)
    const bIds = [...new Set(pays.map((p) => p.booking_id))];
    const [bks, allPaid] = bIds.length ? await Promise.all([col.bookings().find({ _id: { $in: bIds } }).toArray(), col.payments().find({ booking_id: { $in: bIds }, status: 'paid' }).toArray()]) : [[], []];
    const hours: number[] = [];
    for (const b of bks) {
      const first = allPaid.filter((p) => String(p.booking_id) === String(b._id) && p.paid_at).sort((x, y) => x.paid_at!.getTime() - y.paid_at!.getTime())[0];
      const lead = await col.leads().findOne({ tenant_id: t, customer_id: b.customer_id, trip_id: b.trip_id }, { sort: { createdAt: 1 } });
      if (first && lead) hours.push((first.paid_at!.getTime() - lead.firstInboundAt.getTime()) / 3600_000);
    }
    const gatewayShare = pays.length ? pays.filter((p) => p.method === 'gateway').length / pays.length : null;
    return {
      kpis: { collectionHoursMedian: median(hours), paidWithoutChasing: gatewayShare, paymentsCount: pays.length },
      funnel: { enquiries: total, engaged, booked, conversion: total ? booked / total : 0 }, sources: Object.entries(sources).map(([source, v]) => ({ source, ...v, conversion: v.leads ? v.booked / v.leads : 0 })),
      responseTrend: Object.entries(byDay).sort().map(([date, v]) => ({ date, avgSec: Math.round(v.sum / v.n / 100) / 10 })), medianResponseSec: median(resp), within60: resp.length ? resp.filter((x) => x <= 60).length / resp.length : null,
      revenueByTrip: trips.map((x) => ({ trip: x.title, revenue: tripRev.get(String(x._id)) ?? 0 })).filter((x) => x.revenue > 0).sort((a, b) => b.revenue - a.revenue),
      bot: { replies: botMsgs, conversations: convs, handoffs, containment: convs ? Math.max(0, 1 - handoffs / convs) : null },
    };
  });
}
