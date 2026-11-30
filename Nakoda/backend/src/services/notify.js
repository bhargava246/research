import { Alert, User, Tenant, Order, defaultSettings } from '../models/index.js';
import { hub } from '../wa/hub.js';
import { sendEmail } from './email.js';
import { jidFromPhone, normPhone, withinHours, minutesNow, hhmmToMin, todayStr, money, fmtDateTime } from '../util.js';
import { logger } from '../logger.js';

export const settingsOf = (tenant) => ({ ...defaultSettings(), ...(tenant.settings || {}) });

export async function createAlert(tenantId, { type, title, body = '', link = '' }) {
  return Alert.create({ tenantId, type, title, body, link });
}

/** Owner = owner users with a phone + settings.ownerNumbers. */
export async function ownerPhones(tenant) {
  const s = settingsOf(tenant);
  const users = await User.find({ tenantId: tenant._id, role: 'owner', active: true }).select('phone email').lean();
  const set = new Set([...(s.ownerNumbers || []), ...users.map((u) => u.phone)].filter(Boolean).map((p) => normPhone(p)));
  return [...set];
}
export async function ownerEmails(tenant) {
  const s = settingsOf(tenant);
  if (s.alertEmail) return [s.alertEmail];
  const users = await User.find({ tenantId: tenant._id, role: 'owner', active: true }).select('email').lean();
  return users.map((u) => u.email);
}

export async function whatsappOwners(tenant, text) {
  const phones = await ownerPhones(tenant);
  await Promise.all(phones.map((p) => hub.send(tenant._id, jidFromPhone(p), text, { kind: 'owner' })));
}
export async function emailOwners(tenant, subject, text) {
  const to = await ownerEmails(tenant);
  await Promise.all(to.map((t) => sendEmail({ to: t, subject, text })));
}

export function orderText(order, s, { header = true } = {}) {
  const lines = order.items.map((i) => `• ${i.label} x ${i.qty} ${i.unit} @ ${money(i.rateSnapshot, s.currency)} = ${money(i.lineTotal, s.currency)}`);
  return [
    header ? `🛒 *Naya order #${order.orderNo}*` : `Order #${order.orderNo}`,
    `Customer: ${order.customerName || '-'} (${order.customerPhone})`,
    ...lines,
    `Estimated total: *${money(order.totalEstimate, s.currency)}* (${s.taxNote})`,
    `Address: ${order.address || '-'}`,
    header ? `\nReply: ACCEPT ${order.orderNo} / REJECT ${order.orderNo} <reason>` : '',
  ].filter(Boolean).join('\n');
}

/** Send WhatsApp + email notification for an order (FR-9, FR-10); marks ownerNotified. */
export async function deliverOrderNotification(tenant, order) {
  const s = settingsOf(tenant);
  const text = orderText(order, s);
  try {
    await whatsappOwners(tenant, text);
    await emailOwners(tenant, `New order #${order.orderNo} - ${tenant.name}`, text.replace(/\*/g, ''));
    await Order.updateOne({ _id: order._id }, { $set: { ownerNotified: true } });
  } catch (e) { logger.error({ err: e.message }, 'order notification failed'); }
}

/** Called at order creation: dashboard alert is immediate; WhatsApp/email follow the after-hours setting (CF-3). */
export async function notifyNewOrder(tenant, order) {
  const s = settingsOf(tenant);
  await createAlert(tenant._id, {
    type: 'order', title: `New order #${order.orderNo}`,
    body: `${order.customerName || order.customerPhone} • ${money(order.totalEstimate, s.currency)}`, link: `#/orders/${order._id}`,
  });
  if (s.afterHoursMode === 'immediate' || withinHours(s)) await deliverOrderNotification(tenant, order);
}

/** Scheduler tick: deliver held after-hours notifications at the tenant's morning time. */
export async function flushPendingNotifications() {
  const pending = await Order.aggregate([{ $match: { ownerNotified: false } }, { $group: { _id: '$tenantId' } }]);
  for (const { _id } of pending) {
    const tenant = await Tenant.findById(_id).lean();
    if (!tenant || tenant.status !== 'active') continue;
    const s = settingsOf(tenant);
    const tz = s.timezone;
    const ready = s.afterHoursMode === 'immediate' || withinHours(s) || minutesNow(tz) >= hhmmToMin(s.morningTime);
    if (!ready) continue;
    // Orders held overnight are only released once the local morning time has passed (or hours opened).
    const orders = await Order.find({ tenantId: _id, ownerNotified: false }).sort({ orderNo: 1 }).limit(50);
    if (orders.length > 3) {
      const lines = orders.map((o) => `#${o.orderNo} ${o.customerName || o.customerPhone} ${money(o.totalEstimate, s.currency)}`);
      await whatsappOwners(tenant, `🌅 ${orders.length} orders aaye the (after-hours):\n${lines.join('\n')}`);
      await Order.updateMany({ _id: { $in: orders.map((o) => o._id) } }, { $set: { ownerNotified: true } });
    } else for (const o of orders) await deliverOrderNotification(tenant, o);
  }
}

export { fmtDateTime, todayStr };
