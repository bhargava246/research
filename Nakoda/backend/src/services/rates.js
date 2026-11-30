import { Product, RateHistory } from '../models/index.js';
import { todayStr, productLabel } from '../util.js';
import { settingsOf } from './notify.js';

/**
 * Apply rates. Every submitted row is stamped with today's date (confirms an unchanged rate as current);
 * history is written when the rate or its date changes (FR-14, FR-15, BR-3).
 */
export async function applyRates(tenant, rows, { by, source }) {
  const tz = settingsOf(tenant).timezone;
  const today = todayStr(tz);
  const ids = rows.map((r) => r.productId);
  const prods = await Product.find({ tenantId: tenant._id, _id: { $in: ids } });
  const byId = new Map(prods.map((p) => [String(p._id), p]));
  const hist = [];
  let updated = 0;
  for (const r of rows) {
    const p = byId.get(String(r.productId));
    const rate = Number(r.rate);
    if (!p || !Number.isFinite(rate) || rate < 0) continue;
    if (p.rate !== rate || p.rateDate !== today) {
      hist.push({ tenantId: tenant._id, productId: p._id, productLabel: productLabel(p), rate, previousRate: p.rate, date: today, changedBy: by, source });
    }
    p.rate = rate; p.rateDate = today; p.rateUpdatedAt = new Date(); p.rateUpdatedBy = by;
    await p.save();
    updated += 1;
  }
  if (hist.length) await RateHistory.insertMany(hist);
  return { updated, date: today };
}

export const isFresh = (product, tenant) => product.rate != null && product.rateDate === todayStr(settingsOf(tenant).timezone);
