import type { ObjectId } from 'mongodb';
import { col } from '../db.js';

export async function audit(tenantId: ObjectId | null, userId: ObjectId | undefined, action: string, entity: string, entityId?: string, meta?: unknown) {
  await col.audit().insertOne({ _id: new (await import('mongodb')).ObjectId(), tenant_id: tenantId, user_id: userId, action, entity, entity_id: entityId, meta, timestamp: new Date() }).catch(() => {});
}
