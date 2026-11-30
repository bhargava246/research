import { ObjectId } from 'mongodb';
import { col } from '../db.js';
import { HttpError, normalizePhone } from '../lib/util.js';
import type { Conversation, Customer, Message, Tenant, BotLog, OutboundQueueItem } from '../types.js';
import { canMessage } from './antiban.js';
import { getFile, putFile } from '../lib/storage.js';

export async function upsertCustomer(tenantId: ObjectId, phone: string, name?: string): Promise<Customer> {
  const p = normalizePhone(phone);
  const r = await col.customers().findOneAndUpdate(
    { tenant_id: tenantId, phone: p },
    { $setOnInsert: { _id: new ObjectId(), tenant_id: tenantId, phone: p, tags: [], opted_in: false, opted_out: false, notes: '', createdAt: new Date() }, ...(name ? { $set: { name } } : {}) } as never,
    { upsert: true, returnDocument: 'after' },
  );
  if (name && r && !r.name) await col.customers().updateOne({ _id: r._id }, { $set: { name } });
  return r!;
}

export async function getConversation(tenantId: ObjectId, customerId: ObjectId): Promise<Conversation> {
  const r = await col.conversations().findOneAndUpdate(
    { tenant_id: tenantId, customer_id: customerId },
    { $setOnInsert: { _id: new ObjectId(), tenant_id: tenantId, customer_id: customerId, status: 'bot', needsHuman: false, last_message_at: new Date(), last_message_preview: '', unread: 0, internalNotes: [], failedClarifications: 0 } } as never,
    { upsert: true, returnDocument: 'after' },
  );
  return r!;
}

export async function recordMessage(conv: Conversation, m: Omit<Message, '_id' | 'tenant_id' | 'conversation_id' | 'timestamp'> & { timestamp?: Date }): Promise<Message | null> {
  const doc: Message = { _id: new ObjectId(), tenant_id: conv.tenant_id, conversation_id: conv._id, timestamp: m.timestamp ?? new Date(), ...m } as Message;
  try { await col.messages().insertOne(doc); }
  catch (e: any) { if (e.code === 11000) return null; throw e; } // dedupe by (tenant, wa_message_id) — 4.3.2
  const preview = (m.text ?? `[${m.type}]`).slice(0, 80);
  await col.conversations().updateOne({ _id: conv._id }, {
    $set: { last_message_at: doc.timestamp, last_message_preview: preview, ...(m.direction === 'in' ? { lastInboundAt: doc.timestamp } : {}) },
    ...(m.direction === 'in' ? { $inc: { unread: 1 } } : {}),
  });
  return doc;
}

export interface SendOpts {
  proactive?: boolean; critical?: boolean; sender: 'bot' | 'human' | 'system'; sentBy?: ObjectId; botMeta?: BotLog;
  notBefore?: Date; idempotencyKey?: string; broadcast?: boolean; throwOnBlock?: boolean; transactional?: boolean;
}
type Payload = { kind: 'text'; text: string } | { kind: 'media' | 'document'; mediaKey: string; filename?: string; caption?: string };

/** Records the outbound message and puts it on the durable outbound queue. The gateway enforces rate limits and caps. */
export async function enqueueOutbound(tenant: Pick<Tenant, '_id'>, customer: Customer, p: Payload, o: SendOpts): Promise<{ queued: boolean; reason?: string }> {
  const decision = await canMessage(tenant, customer, { proactive: !!o.proactive, critical: o.critical, broadcast: o.broadcast, transactional: o.transactional });
  if (!decision.ok && !decision.defer) {
    if (o.throwOnBlock) throw new HttpError(409, decision.reason);
    return { queued: false, reason: decision.reason };
  }
  if (o.idempotencyKey && await col.outbound().findOne({ idempotencyKey: o.idempotencyKey }, { projection: { _id: 1 } })) return { queued: false, reason: 'duplicate' };
  const conv = await getConversation(tenant._id, customer._id);
  const msg = await recordMessage(conv, {
    direction: 'out', type: p.kind === 'text' ? 'text' : p.kind === 'media' ? 'image' : 'document', text: p.kind === 'text' ? p.text : p.caption,
    media_key: p.kind === 'text' ? undefined : p.mediaKey, media_name: p.kind === 'document' ? p.filename : undefined,
    delivery_status: 'queued', sender: o.sender, sentBy: o.sentBy, botMeta: o.botMeta,
  });
  const item: OutboundQueueItem = {
    _id: new ObjectId(), tenant_id: tenant._id, to: customer.phone, kind: p.kind, status: 'pending', attempts: 0,
    notBefore: decision.ok ? (o.notBefore ?? new Date()) : decision.defer!, createdAt: new Date(), message_id: msg?._id, proactive: !!o.proactive,
    critical: !!o.critical, transactional: !!o.transactional, customer_id: customer._id, idempotencyKey: o.idempotencyKey,
    ...(p.kind === 'text' ? { text: p.text } : { mediaKey: p.mediaKey, filename: p.filename, caption: p.caption }),
  };
  await col.outbound().insertOne(item);
  return { queued: true };
}

export const sendText = (t: Pick<Tenant, '_id'>, c: Customer, text: string, o: SendOpts) => enqueueOutbound(t, c, { kind: 'text', text }, o);

/** Store inbound media (payment proof / ID) in S3-or-disk, encrypted. */
export async function storeInboundMedia(base64: string, mime: string): Promise<string> {
  return putFile(Buffer.from(base64, 'base64'), { prefix: 'inbound', mime, encrypt: true });
}
export const readMedia = getFile;
