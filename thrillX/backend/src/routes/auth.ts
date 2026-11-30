import type { FastifyInstance } from 'fastify';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { config } from '../config.js';
import { col } from '../db.js';
import { otpCode, sha256, token } from '../lib/crypto.js';
import { sendEmail } from '../lib/email.js';
import { HttpError, log, normalizePhone } from '../lib/util.js';
import { signStaff, signTraveler, staff, staffOf, traveler, travelerOf } from '../auth.js';
import { bodyOf } from './helpers.js';
import { seedTemplates } from '../services/templates.js';
import { sendText } from '../services/messaging.js';
import type { Tenant, User } from '../types.js';
import { audit } from '../lib/audit.js';

const ident = z.string().trim().min(5).max(120);
const isEmail = (s: string) => s.includes('@');
const normIdent = (s: string) => (isEmail(s) ? s.toLowerCase() : normalizePhone(s));

export const defaultSettings = (): Tenant['settings'] => ({
  botEnabled: false, botTone: 'friendly', botLanguage: 'auto', greeting: '', workingHours: { enabled: false, start: 9, end: 21 }, holdMinutes: config.holdMinutes,
  paymentGateway: { provider: config.payment.provider }, onboarding: { whatsapp: false, trip: false, faq: false, testedBot: false, live: false }, holdingMessageMinutes: 10,
  botBookingMode: 'review', features: { broadcasts: false, travelerExpenses: false, waitlist: false },
});

async function issueTokens(u: User) {
  const refresh = token(32);
  await col.refresh().insertOne({ _id: new ObjectId(), user_id: u._id, hash: sha256(refresh), expiresAt: new Date(Date.now() + 30 * 86400_000) });
  return { accessToken: signStaff(u), refreshToken: refresh, user: { id: u._id, name: u.name, role: u.role, tenantId: u.tenant_id, email: u.email, phone: u.phone, tripIds: u.tripIds } };
}

export async function authRoutes(app: FastifyInstance) {
  app.post('/auth/otp/request', async (req) => {
    const { identifier } = bodyOf(req, z.object({ identifier: ident }));
    const id = normIdent(identifier);
    const recent = await col.otps().countDocuments({ identifier: id, purpose: 'login', expiresAt: { $gt: new Date(Date.now() + 5 * 60_000) } });
    if (recent >= 5) throw new HttpError(429, 'Too many OTP requests. Try again in a few minutes.');
    const code = otpCode();
    await col.otps().insertOne({ _id: new ObjectId(), identifier: id, purpose: 'login', codeHash: sha256(code + id), expiresAt: new Date(Date.now() + 10 * 60_000), attempts: 0 });
    if (isEmail(id)) await sendEmail(id, 'Your TripDesk login code', `Your code is ${code}. It expires in 10 minutes.`);
    else log.info(`[sms:dev] OTP for ${id}: ${code}`); // plug an SMS provider here (MSG91/Twilio)
    return { sent: true, ...(config.devOtpEcho ? { devOtp: code } : {}) };
  });

  app.post('/auth/otp/verify', async (req) => {
    const b = bodyOf(req, z.object({ identifier: ident, code: z.string().length(6), name: z.string().trim().min(1).max(80).optional(), workspace: z.string().trim().min(2).max(80).optional() }));
    const id = normIdent(b.identifier);
    const otp = await col.otps().findOne({ identifier: id, purpose: 'login', expiresAt: { $gt: new Date() } }, { sort: { expiresAt: -1 } });
    if (!otp || otp.attempts >= 5) throw new HttpError(401, 'Code expired. Request a new one.');
    if (otp.codeHash !== sha256(b.code + id)) { await col.otps().updateOne({ _id: otp._id }, { $inc: { attempts: 1 } }); throw new HttpError(401, 'Incorrect code'); }
    let user = await col.users().findOne(isEmail(id) ? { email: id } : { phone: id });
    if (!user && config.platformAdminEmail && id === config.platformAdminEmail) {
      user = { _id: new ObjectId(), tenant_id: null, name: 'Platform Admin', email: id, role: 'admin', tripIds: [], createdAt: new Date() };
      await col.users().insertOne(user);
    }
    if (!user) {
      if (!b.workspace) return { needsSignup: true };
      const tenantId = new ObjectId();
      await col.tenants().insertOne({ _id: tenantId, name: b.workspace, brand: b.workspace, plan: 'pilot', whatsapp_status: 'disconnected', createdAt: new Date(), settings: defaultSettings() });
      user = { _id: new ObjectId(), tenant_id: tenantId, name: b.name ?? b.workspace, role: 'owner', tripIds: [], createdAt: new Date(), ...(isEmail(id) ? { email: id } : { phone: id }) };
      await col.users().insertOne(user);
      await seedTemplates(tenantId);
      await audit(tenantId, user._id, 'signup', 'tenant', String(tenantId));
    }
    if (user.disabled) throw new HttpError(403, 'Account disabled');
    await col.otps().deleteOne({ _id: otp._id });
    return issueTokens(user);
  });

  app.post('/auth/refresh', async (req) => {
    const { refreshToken } = bodyOf(req, z.object({ refreshToken: z.string().min(10) }));
    const rt = await col.refresh().findOneAndDelete({ hash: sha256(refreshToken), expiresAt: { $gt: new Date() } });
    if (!rt) throw new HttpError(401, 'Session expired');
    const u = await col.users().findOne({ _id: rt.user_id });
    if (!u || u.disabled) throw new HttpError(401, 'Account disabled');
    return issueTokens(u);
  });
  app.post('/auth/logout', async (req) => {
    const { refreshToken } = bodyOf(req, z.object({ refreshToken: z.string().optional() }));
    if (refreshToken) await col.refresh().deleteOne({ hash: sha256(refreshToken) });
    return { ok: true };
  });
  app.get('/auth/me', { preHandler: staff() }, async (req) => {
    const a = staffOf(req);
    const u = await col.users().findOne({ _id: a.userId });
    const t = a.tenantId ? await col.tenants().findOne({ _id: a.tenantId }, { projection: { 'settings.paymentGateway.keySecretEnc': 0, 'settings.paymentGateway.webhookSecretEnc': 0 } }) : null;
    // Captains get only what the UI needs — never gateway keys, alert emails or billing data.
    const safeTenant = t && a.role === 'captain' ? { _id: t._id, name: t.name, brand: t.brand, logoUrl: t.logoUrl, settings: { features: t.settings.features } } : t;
    return { user: u, tenant: safeTenant };
  });

  // ---- Traveler magic link + phone OTP (FR-AUTH-5) ----
  app.get('/portal/link/:token', async (req) => {
    const { token: tk } = req.params as { token: string };
    const b = await col.bookings().findOne({ portalToken: tk });
    if (!b) throw new HttpError(404, 'Link not found');
    const [t, trip, c] = await Promise.all([col.tenants().findOne({ _id: b.tenant_id }), col.trips().findOne({ _id: b.trip_id }), col.customers().findOne({ _id: b.customer_id })]);
    return { brand: t?.brand, logoUrl: t?.logoUrl, trip: trip?.title, phoneHint: c ? '••••••' + c.phone.slice(-4) : '' };
  });
  app.post('/portal/otp/request', async (req) => {
    const { token: tk } = bodyOf(req, z.object({ token: z.string().min(8) }));
    const b = await col.bookings().findOne({ portalToken: tk });
    if (!b) throw new HttpError(404, 'Link not found');
    const c = (await col.customers().findOne({ _id: b.customer_id }))!;
    const key = `trav:${b._id}`;
    const recent = await col.otps().countDocuments({ identifier: key, purpose: 'traveler', expiresAt: { $gt: new Date(Date.now() + 5 * 60_000) } });
    if (recent >= 4) throw new HttpError(429, 'Too many requests. Try again shortly.');
    const code = otpCode();
    await col.otps().insertOne({ _id: new ObjectId(), identifier: key, purpose: 'traveler', codeHash: sha256(code + key), expiresAt: new Date(Date.now() + 10 * 60_000), attempts: 0 });
    const tenant = (await col.tenants().findOne({ _id: b.tenant_id }))!;
    await sendText(tenant, c, `Your ${tenant.brand} trip page code is ${code}. Do not share it.`, { sender: 'system', proactive: true, critical: true });
    return { sent: true, ...(config.devOtpEcho ? { devOtp: code } : {}) };
  });
  app.post('/portal/otp/verify', async (req) => {
    const { token: tk, code } = bodyOf(req, z.object({ token: z.string().min(8), code: z.string().length(6) }));
    const b = await col.bookings().findOne({ portalToken: tk });
    if (!b) throw new HttpError(404, 'Link not found');
    const key = `trav:${b._id}`;
    const otp = await col.otps().findOne({ identifier: key, purpose: 'traveler', expiresAt: { $gt: new Date() } }, { sort: { expiresAt: -1 } });
    if (!otp || otp.attempts >= 5) throw new HttpError(401, 'Code expired. Request a new one.');
    if (otp.codeHash !== sha256(code + key)) { await col.otps().updateOne({ _id: otp._id }, { $inc: { attempts: 1 } }); throw new HttpError(401, 'Incorrect code'); }
    await col.otps().deleteOne({ _id: otp._id });
    return { accessToken: signTraveler({ bookingId: b._id, tripId: b.trip_id, tenantId: b.tenant_id, customerId: b.customer_id }) };
  });
  app.get('/portal/me', { preHandler: traveler }, async (req) => ({ ok: true, bookingId: travelerOf(req).bookingId }));
}
