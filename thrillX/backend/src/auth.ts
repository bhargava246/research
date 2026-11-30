import type { FastifyReply, FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';
import { ObjectId } from 'mongodb';
import { config } from './config.js';
import { col } from './db.js';
import { HttpError } from './lib/util.js';
import type { Role } from './types.js';

export interface StaffAuth { kind: 'staff'; userId: ObjectId; tenantId: ObjectId | null; role: Role; tripIds: string[]; name: string }
export interface TravelerAuth { kind: 'traveler'; bookingId: ObjectId; tripId: ObjectId; tenantId: ObjectId; customerId: ObjectId }
export type Auth = StaffAuth | TravelerAuth;

declare module 'fastify' {
  interface FastifyRequest { auth?: Auth }
}

export const signStaff = (u: { _id: ObjectId; tenant_id: ObjectId | null; role: Role; name: string; tripIds: ObjectId[] }) =>
  jwt.sign({ k: 's', sub: String(u._id), t: u.tenant_id ? String(u.tenant_id) : null, r: u.role, n: u.name, tr: u.tripIds.map(String) }, config.jwtSecret, { expiresIn: '15m' });

export const signTraveler = (b: { bookingId: ObjectId; tripId: ObjectId; tenantId: ObjectId; customerId: ObjectId }) =>
  jwt.sign({ k: 't', b: String(b.bookingId), tr: String(b.tripId), t: String(b.tenantId), c: String(b.customerId) }, config.jwtSecret, { expiresIn: '12h' });

export async function authenticate(req: FastifyRequest) {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) throw new HttpError(401, 'Missing token');
  let p: any;
  try { p = jwt.verify(h.slice(7), config.jwtSecret); } catch { throw new HttpError(401, 'Invalid or expired token'); }
  if (p.k === 's') {
    req.auth = { kind: 'staff', userId: new ObjectId(p.sub), tenantId: p.t ? new ObjectId(p.t) : null, role: p.r, tripIds: p.tr ?? [], name: p.n };
  } else if (p.k === 't') {
    req.auth = { kind: 'traveler', bookingId: new ObjectId(p.b), tripId: new ObjectId(p.tr), tenantId: new ObjectId(p.t), customerId: new ObjectId(p.c) };
  } else throw new HttpError(401, 'Bad token');
}

/** Pre-handler factory. `roles` restricts staff roles; Admin is platform-level (tenantId null). */
export function staff(...roles: Role[]) {
  return async (req: FastifyRequest, _reply: FastifyReply) => {
    await authenticate(req);
    const a = req.auth!;
    if (a.kind !== 'staff') throw new HttpError(403, 'Staff only');
    if (roles.length && !roles.includes(a.role)) throw new HttpError(403, 'Insufficient role');
    // Authorisation uses the CURRENT database state, not the (up to 15 min old) token claims,
    // so role / trip-assignment changes and disabling take effect immediately.
    const u = await col.users().findOne({ _id: a.userId }, { projection: { disabled: 1, role: 1, tripIds: 1, tenant_id: 1 } });
    if (!u || u.disabled) throw new HttpError(401, 'Account disabled');
    if (roles.length && !roles.includes(u.role)) throw new HttpError(403, 'Insufficient role');
    if (u.tenant_id) {
      const t = await col.tenants().findOne({ _id: u.tenant_id }, { projection: { suspended: 1 } });
      if (!t || t.suspended) throw new HttpError(403, 'Workspace suspended');
    }
    a.role = u.role; a.tripIds = (u.tripIds ?? []).map(String);
  };
}
/** Tenant-bound staff (owner/captain). Returns tenantId or throws. */
export function tenantOf(req: FastifyRequest): ObjectId {
  const a = req.auth;
  if (!a || a.kind !== 'staff' || !a.tenantId) throw new HttpError(403, 'Tenant context required');
  return a.tenantId;
}
export const staffOf = (req: FastifyRequest): StaffAuth => {
  if (!req.auth || req.auth.kind !== 'staff') throw new HttpError(403, 'Staff only');
  return req.auth;
};
/** Pure rule: may this staff member open a conversation? Captains: assigned to them, or the customer is booked on one of their trips. */
export function canAccessConversation(a: Pick<StaffAuth, 'role' | 'userId' | 'tripIds'>, conv: { assigned_to?: ObjectId | null }, customerTripIds: string[]): boolean {
  if (a.role === 'owner') return true;
  if (a.role !== 'captain') return false;
  if (conv.assigned_to && String(conv.assigned_to) === String(a.userId)) return true;
  return customerTripIds.some((t) => a.tripIds.includes(t));
}
export const isCaptain = (a: StaffAuth) => a.role === 'captain';

/** Captains can only touch assigned trips; owners all. */
export function assertTripAccess(a: StaffAuth, tripId: ObjectId | string) {
  if (a.role === 'owner') return;
  if (a.role === 'captain' && a.tripIds.includes(String(tripId))) return;
  throw new HttpError(403, 'Trip not assigned to you');
}
export async function traveler(req: FastifyRequest) {
  await authenticate(req);
  if (req.auth!.kind !== 'traveler') throw new HttpError(403, 'Traveler only');
}
export const travelerOf = (req: FastifyRequest): TravelerAuth => {
  if (!req.auth || req.auth.kind !== 'traveler') throw new HttpError(403, 'Traveler only');
  return req.auth;
};
