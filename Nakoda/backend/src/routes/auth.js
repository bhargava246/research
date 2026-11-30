import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { Tenant, User, WaSession, defaultSettings, Subscription } from '../models/index.js';
import { signToken, requireAuth, wrap } from '../middleware/auth.js';
import { config } from '../config.js';
import { normPhone } from '../util.js';

const r = Router();
const limiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts, try again later' } });

const pwd = z.string().min(8).max(100);
const publicUser = (u, t) => ({ id: u._id, name: u.name, email: u.email, role: u.role, phone: u.phone, tenant: t ? { id: t._id, name: t.name, plan: t.plan, status: t.status, settings: { staffCanEditRates: t.settings?.staffCanEditRates, staffCanDecide: t.settings?.staffCanDecide, timezone: t.settings?.timezone } } : null });

r.post('/signup', limiter, wrap(async (req, res) => {
  if (!config.allowSignup) return res.status(403).json({ error: 'Signup is disabled' });
  const b = z.object({ businessName: z.string().min(2).max(80), name: z.string().min(1).max(80), email: z.string().email(), phone: z.string().min(8).max(15), password: pwd }).parse(req.body);
  if (await User.exists({ email: b.email.toLowerCase() })) return res.status(409).json({ error: 'Email already registered' });
  const tenant = await Tenant.create({
    name: b.businessName, plan: 'trial', renewalDate: new Date(Date.now() + 14 * 86400_000),
    settings: { ...defaultSettings(), contactNumber: b.phone, ownerNumbers: [normPhone(b.phone)] },
  });
  const user = await User.create({ tenantId: tenant._id, email: b.email, name: b.name, phone: normPhone(b.phone), role: 'owner', passwordHash: await bcrypt.hash(b.password, 11) });
  await WaSession.create({ tenantId: tenant._id, status: 'not_linked' });
  await Subscription.create({ tenantId: tenant._id, plan: 'trial', startsAt: new Date(), renewalDate: tenant.renewalDate, note: 'self-signup' });
  res.status(201).json({ token: signToken(user), user: publicUser(user, tenant) });
}));

async function login(req, res, wantAdmin) {
  const b = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
  const user = await User.findOne({ email: b.email.toLowerCase() });
  const ok = user && user.active && (await bcrypt.compare(b.password, user.passwordHash));
  if (!ok || (user.role === 'admin') !== wantAdmin) return res.status(401).json({ error: 'Invalid email or password' });
  const tenant = user.tenantId ? await Tenant.findById(user.tenantId).lean() : null;
  if (tenant && tenant.status !== 'active') return res.status(403).json({ error: 'Your account is suspended. Contact support.' });
  user.lastLoginAt = new Date(); await user.save();
  res.json({ token: signToken(user), user: publicUser(user, tenant) });
}
r.post('/login', limiter, wrap((req, res) => login(req, res, false)));
r.post('/admin/login', limiter, wrap((req, res) => login(req, res, true)));

r.get('/me', requireAuth(), wrap(async (req, res) => {
  const t = req.user.tenantId ? await Tenant.findById(req.user.tenantId).lean() : null;
  res.json({ user: publicUser(req.user, t) });
}));

r.post('/change-password', requireAuth(), wrap(async (req, res) => {
  const b = z.object({ current: z.string(), next: pwd }).parse(req.body);
  const u = await User.findById(req.user._id);
  if (!(await bcrypt.compare(b.current, u.passwordHash))) return res.status(400).json({ error: 'Current password is wrong' });
  u.passwordHash = await bcrypt.hash(b.next, 11); u.tokenVersion += 1; await u.save();
  res.json({ token: signToken(u) });
}));

export default r;
