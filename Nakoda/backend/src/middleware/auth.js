import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { User, Tenant } from '../models/index.js';

export const signToken = (user) => jwt.sign(
  { sub: String(user._id), tid: user.tenantId ? String(user.tenantId) : null, role: user.role, tv: user.tokenVersion || 0 },
  config.jwtSecret, { expiresIn: '12h' },
);
export const signSseToken = (user, tid) => jwt.sign({ sub: String(user._id), tid, role: user.role, typ: 'sse' }, config.jwtSecret, { expiresIn: 90 });

async function resolve(payload) {
  const user = await User.findById(payload.sub).lean();
  if (!user || !user.active) return null;
  if ((user.tokenVersion || 0) !== (payload.tv ?? user.tokenVersion ?? 0) && payload.typ !== 'sse') return null;
  if (user.role !== 'admin') {
    const t = await Tenant.findById(user.tenantId).select('status settings').lean();
    if (!t) return null;
    if (t.status !== 'active') { const e = new Error('Tenant is suspended'); e.status = 403; throw e; }
    return { user, tenant: t };
  }
  return { user, tenant: null };
}

export function requireAuth(roles) {
  return async (req, res, next) => {
    try {
      const h = req.headers.authorization || '';
      const token = h.startsWith('Bearer ') ? h.slice(7) : null;
      if (!token) return res.status(401).json({ error: 'Not authenticated' });
      let payload;
      try { payload = jwt.verify(token, config.jwtSecret); } catch { return res.status(401).json({ error: 'Session expired' }); }
      if (payload.typ === 'sse') return res.status(401).json({ error: 'Invalid token type' });
      const ctx = await resolve(payload);
      if (!ctx) return res.status(401).json({ error: 'Session invalid' });
      if (roles && !roles.includes(ctx.user.role)) return res.status(403).json({ error: 'Not allowed' });
      req.user = ctx.user; req.tenantDoc = ctx.tenant;
      req.tid = ctx.user.tenantId; // tenant ALWAYS comes from the token, never from client input
      next();
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  };
}

export const ownerOnly = requireAuth(['owner']);
export const tenantUser = requireAuth(['owner', 'staff']);
export const adminOnly = requireAuth(['admin']);

export function verifySse(token) {
  const p = jwt.verify(token, config.jwtSecret);
  if (p.typ !== 'sse') throw new Error('bad token');
  return p;
}

export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
