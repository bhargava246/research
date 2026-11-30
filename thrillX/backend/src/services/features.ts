import type { ObjectId } from 'mongodb';
import { col } from '../db.js';
import { HttpError } from '../lib/util.js';
import type { Tenant } from '../types.js';

export type FeatureKey = keyof Tenant['settings']['features'];
export const featureOn = (t: Pick<Tenant, 'settings'> | null | undefined, k: FeatureKey) => !!t?.settings?.features?.[k];
export const bookingMode = (t: Pick<Tenant, 'settings'>) => t.settings.botBookingMode ?? 'review';

/** Throws 403 unless the tenant has the Phase-2 feature enabled (switched on by the platform admin). */
export async function requireFeature(tenantId: ObjectId, k: FeatureKey) {
  const t = await col.tenants().findOne({ _id: tenantId }, { projection: { settings: 1 } });
  if (!featureOn(t, k)) throw new HttpError(403, `This feature (${k}) is not enabled for your workspace yet`);
}
