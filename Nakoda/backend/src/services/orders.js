import { Order, Tenant, Customer } from '../models/index.js';
import { hub } from '../wa/hub.js';
import { notifyNewOrder, settingsOf } from './notify.js';

export const STATUS_LABEL = {
  pending: 'Pending owner confirmation', confirmed: 'Confirmed', dispatched: 'Dispatched', delivered: 'Delivered', cancelled: 'Cancelled',
};
const FLOW = { pending: ['confirmed', 'cancelled'], confirmed: ['dispatched', 'cancelled'], dispatched: ['delivered'], delivered: [], cancelled: [] };

/** items: [{productId,label,qty,unit,rate,rateDate}] - rate becomes an immutable snapshot (FR-6, 11.4). */
export async function createOrder(tenantDoc, customer, { name, address, items }) {
  const { orderSeq } = await Tenant.findByIdAndUpdate(tenantDoc._id, { $inc: { orderSeq: 1 } }, { new: true }).select('orderSeq').lean();
  const lines = items.map((i) => ({
    productId: i.productId, label: i.label, qty: i.qty, unit: i.unit,
    rateSnapshot: i.rate, rateDate: i.rateDate, lineTotal: Math.round(i.qty * i.rate * 100) / 100,
  }));
  const total = Math.round(lines.reduce((a, l) => a + l.lineTotal, 0) * 100) / 100;
  const order = await Order.create({
    tenantId: tenantDoc._id, orderNo: orderSeq, customerId: customer._id, customerName: name, customerPhone: customer.phone,
    customerJid: customer.jid, address, status: 'pending', totalEstimate: total, items: lines,
    history: [{ status: 'pending', by: 'customer', source: 'bot' }],
  });
  await Customer.updateOne({ _id: customer._id }, { $inc: { orderCount: 1 }, $set: { name, lastAddress: address } });
  const tenant = await Tenant.findById(tenantDoc._id).lean();
  await notifyNewOrder(tenant, order);
  return order;
}

const customerMsg = (order, status, reason, s) => ({
  confirmed: `✅ Order #${order.orderNo} confirm ho gaya. Hum jaldi dispatch karenge. Dhanyavaad!`,
  cancelled: `❌ Order #${order.orderNo} cancel ho gaya.${reason ? ` Reason: ${reason}` : ''}\nNaya order ke liye "Hi" bhejein.`,
  dispatched: `🚚 Order #${order.orderNo} dispatch ho gaya hai.`,
  delivered: `📦 Order #${order.orderNo} deliver ho gaya. Dhanyavaad! Phir milenge 🙏`,
}[status]);

/**
 * Move an order through its lifecycle (FR-17). Atomic on the expected current status so two staff
 * (or a dashboard click plus a WhatsApp command) cannot double-apply a transition.
 * ref: { id } or { orderNo }.
 */
export async function transitionOrder(tenantId, ref, to, { by, source, reason = '' }) {
  const q = { tenantId };
  if (ref.id) q._id = ref.id; else q.orderNo = Number(ref.orderNo);
  const cur = await Order.findOne(q);
  if (!cur) return { ok: false, error: 'Order not found' };
  if (!FLOW[cur.status].includes(to)) return { ok: false, error: `Cannot move from ${STATUS_LABEL[cur.status]} to ${STATUS_LABEL[to]}` };
  const order = await Order.findOneAndUpdate(
    { _id: cur._id, status: cur.status },
    { $set: { status: to }, $push: { history: { status: to, by, source, reason, at: new Date() } } },
    { new: true },
  );
  if (!order) return { ok: false, error: 'Order was updated by someone else, please retry' };
  const tenant = await Tenant.findById(tenantId).lean();
  if (order.customerJid && customerMsg(order, to, reason)) {
    hub.send(tenantId, order.customerJid, customerMsg(order, to, reason, settingsOf(tenant)), { kind: 'bot', humanDelay: false }).catch(() => {});
  }
  return { ok: true, order };
}
