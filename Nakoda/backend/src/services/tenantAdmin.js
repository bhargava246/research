import mongoose from 'mongoose';
import {
  Tenant, User, Product, RateHistory, Customer, Order, Conversation, Message, WaSession, WaKey, WaEvent, Alert, Subscription,
} from '../models/index.js';
import { hub } from '../wa/hub.js';
import { wipeAuth } from '../wa/authState.js';
import { config } from '../config.js';
import { logger } from '../logger.js';

const oid = (t) => new mongoose.Types.ObjectId(String(t));

export async function stopTenantSocket(tenantId) {
  if (hub.isLive(tenantId)) await hub.disconnect(tenantId);
}

/** FR-A3: suspend stops socket and bot; data is retained. */
export async function suspendTenant(tenantId) {
  await Tenant.updateOne({ _id: tenantId }, { $set: { status: 'suspended' } });
  await stopTenantSocket(tenantId);
}

export async function unsuspendTenant(tenantId) {
  await Tenant.updateOne({ _id: tenantId }, { $set: { status: 'active' } });
  const s = await WaSession.findOne({ tenantId: oid(tenantId) }).select('credsEnc waJid').lean();
  if (s?.credsEnc && s.waJid) await hub.connect(tenantId).catch((e) => logger.warn({ err: e.message }, 'reconnect after unsuspend failed'));
}

/** FR-A4: schedule deletion. Session credentials are erased immediately; business data after the retention period. */
export async function scheduleDeletion(tenantId, { days = config.retentionDays } = {}) {
  const deleteAt = new Date(Date.now() + days * 86400_000);
  await Tenant.updateOne({ _id: tenantId }, { $set: { status: 'pending_deletion', deleteAt } });
  try { await hub.logout(tenantId); } catch { await stopTenantSocket(tenantId); await wipeAuth(tenantId); }
  return deleteAt;
}

export async function cancelDeletion(tenantId) {
  await Tenant.updateOne({ _id: tenantId, status: 'pending_deletion' }, { $set: { status: 'suspended' }, $unset: { deleteAt: 1 } });
}

export async function purgeTenant(tenantId) {
  const id = oid(tenantId);
  await stopTenantSocket(tenantId);
  await Promise.all([WaKey, WaSession, WaEvent, Message, Conversation, Order, Customer, RateHistory, Product, Alert, Subscription]
    .map((m) => m.deleteMany({ tenantId: id })));
  await User.deleteMany({ tenantId: id });
  await Tenant.deleteOne({ _id: id });
}

export async function purgeDueTenants() {
  const due = await Tenant.find({ status: 'pending_deletion', deleteAt: { $lte: new Date() } }).select('_id name').lean();
  for (const t of due) { logger.info({ tenantId: String(t._id) }, 'purging tenant after retention'); await purgeTenant(t._id); }
}
