import mongoose from 'mongoose';
import { WaSession } from '../models/index.js';
import { config } from '../config.js';

const oid = (t) => new mongoose.Types.ObjectId(String(t));

/** Single-instance guarantee (WS-1): one worker per tenant via a DB lease with heartbeat. */
export async function ensureSessionRow(tenantId) {
  await WaSession.updateOne({ tenantId: oid(tenantId) }, { $setOnInsert: { status: 'not_linked' } }, { upsert: true }).catch((e) => {
    if (e.code !== 11000) throw e;
  });
}

export async function acquireLease(tenantId) {
  await ensureSessionRow(tenantId);
  const now = new Date();
  const doc = await WaSession.findOneAndUpdate(
    {
      tenantId: oid(tenantId),
      $or: [{ lockOwner: null }, { lockOwner: { $exists: false } }, { lockOwner: config.workerId }, { lockExpiresAt: { $lt: now } }],
    },
    { $set: { lockOwner: config.workerId, lockExpiresAt: new Date(now.getTime() + config.wa.leaseTtlMs) } },
    { new: true },
  ).select('_id').lean();
  return !!doc;
}

/** Renew a set of leases; returns tenantIds whose lease was lost. */
export async function renewLeases(tenantIds) {
  const lost = [];
  const expires = new Date(Date.now() + config.wa.leaseTtlMs);
  for (const t of tenantIds) {
    const r = await WaSession.updateOne({ tenantId: oid(t), lockOwner: config.workerId }, { $set: { lockExpiresAt: expires } });
    if (!r.matchedCount) lost.push(t);
  }
  return lost;
}

export async function releaseLease(tenantId) {
  await WaSession.updateOne({ tenantId: oid(tenantId), lockOwner: config.workerId }, { $set: { lockOwner: null, lockExpiresAt: null } });
}
