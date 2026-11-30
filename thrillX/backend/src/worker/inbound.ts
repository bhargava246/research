import { ObjectId } from 'mongodb';
import { col } from '../db.js';
import { log, normalizePhone } from '../lib/util.js';
import type { Conversation, NormalizedMessage, Tenant, Customer, BotLog } from '../types.js';
import { getConversation, recordMessage, sendText, storeInboundMedia, enqueueOutbound, upsertCustomer } from '../services/messaging.js';
import { runBot, type BotReply } from '../bot/orchestrator.js';
import { upsertLeadStage } from '../services/leads.js';
import { alertOrganizer } from '../services/notify.js';
import { tr } from '../bot/i18n.js';
import { detectLang } from '../bot/intent.js';
import { renderTemplate } from '../services/templates.js';

const srcOf = (t?: string) => t?.match(/\b(?:ref|src|utm)[:=_-]\s*([a-z0-9_-]{2,30})/i)?.[1]?.toLowerCase();

export async function processInbound(m: NormalizedMessage): Promise<void> {
  if (m.isGroup || m.fromMe) return; // 4.3.3: 1:1 chats only
  const tenant = await col.tenants().findOne({ _id: new ObjectId(m.tenantId) });
  if (!tenant || tenant.suspended) return;
  const phone = normalizePhone(m.from);
  const customer = await upsertCustomer(tenant._id, phone, m.pushName);
  const ts = new Date(m.timestamp || Date.now());
  await col.customers().updateOne({ _id: customer._id }, { $set: { lastInboundAt: ts } });
  customer.lastInboundAt = ts;
  const conv = await getConversation(tenant._id, customer._id);

  let mediaKey: string | undefined;
  if (m.media) mediaKey = await storeInboundMedia(m.media.base64, m.media.mime).catch((e) => { log.warn('media store failed', e.message); return undefined; });
  const msg = await recordMessage(conv, {
    wa_message_id: m.waMessageId, direction: 'in', type: m.type, text: m.text ?? (m.location ? `📍 ${m.location.lat},${m.location.lng}` : undefined),
    media_key: mediaKey, media_mime: m.media?.mime, media_name: m.media?.filename, timestamp: ts, delivery_status: 'delivered', sender: 'customer',
  });
  if (!msg) return; // duplicate delivery
  await ensureLead(tenant, customer, m.text);

  const text = m.text ?? '';
  const lang = tenant.settings.botLanguage !== 'auto' ? tenant.settings.botLanguage : detectLang(text);
  const L = (lang === 'en' || lang === 'hi' || lang === 'hinglish' ? lang : 'en') as 'en' | 'hi' | 'hinglish';

  if (m.type === 'image' || m.type === 'document') {
    await handleMedia(tenant, customer, conv, msg._id, mediaKey, m, L);
    return;
  }
  if (!text) return;

  const fresh = (await col.conversations().findOne({ _id: conv._id }))!;
  if (fresh.status === 'human') { // bot paused on this thread; still alert if flagged
    await col.conversations().updateOne({ _id: conv._id }, { $set: { needsHuman: true } });
    return;
  }
  const session = await col.sessions().findOne({ tenant_id: tenant._id });
  if (!tenant.settings.botEnabled || session?.paused) return;

  let r: BotReply;
  try { r = await runBot({ tenant, customer, conv: fresh, text }); }
  catch (e) { log.error('bot crashed', e); r = { texts: [tr('handoff', L)], lang: L, log: { intent: 'unknown', language: L, dataUsed: [], handoff: true }, handoff: { reason: `Bot error: ${(e as Error).message}`, sensitive: false } }; }
  await applyBotReply(tenant, customer, fresh, r, text);
}

async function ensureLead(tenant: Tenant, customer: Customer, text?: string) {
  const src = srcOf(text);
  const existing = await col.leads().findOne({ tenant_id: tenant._id, customer_id: customer._id, stage: { $nin: ['lost', 'booked'] } });
  if (existing) { if (src && !existing.source) await col.leads().updateOne({ _id: existing._id }, { $set: { source: src } }); return; }
  await upsertLeadStage(tenant._id, customer._id, { stage: 'new', source: src, botHandled: true });
}

async function applyBotReply(tenant: Tenant, customer: Customer, conv: Conversation, r: BotReply, userText: string) {
  const set: Record<string, unknown> = { lang: r.lang };
  const unset: Record<string, ''> = {};
  const now = new Date();
  if (r.state === null) unset.botState = ''; else if (r.state) set.botState = r.state;
  const isClarify = r.log.intent === 'unknown' && !r.handoff;
  set.failedClarifications = isClarify ? (conv.failedClarifications ?? 0) + 1 : 0;
  const inWindow = conv.botReplyWindowStart && now.getTime() - conv.botReplyWindowStart.getTime() < 3600_000;
  set.botReplyWindowStart = inWindow ? conv.botReplyWindowStart : now;
  set.botReplyCount = (inWindow ? conv.botReplyCount ?? 0 : 0) + 1;
  if (r.handoff) { set.status = 'human'; set.needsHuman = true; set.handoffReason = r.handoff.reason; set.handoffAt = now; }
  await col.conversations().updateOne({ _id: conv._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) } as never);
  if (r.optOut) await col.customers().updateOne({ _id: customer._id }, { $set: { opted_out: true, opted_in: false } });
  if (r.optIn) await col.customers().updateOne({ _id: customer._id }, { $set: { opted_in: true, opted_out: false } });
  const c2 = r.optOut ? { ...customer, opted_out: false } : customer; // allow the single acknowledgement reply

  for (const [i, t] of r.texts.entries()) {
    await sendText(tenant, c2, t, { sender: 'bot', botMeta: i === 0 ? (r.log as BotLog) : undefined });
  }
  for (const d of r.docKeys ?? []) {
    await enqueueOutbound(tenant, c2, { kind: 'document', mediaKey: d.key, filename: d.filename }, { sender: 'bot' });
  }
  if (r.handoff) {
    if (r.unanswered) await col.unanswered().insertOne({ _id: new ObjectId(), tenant_id: tenant._id, conversation_id: conv._id, question: r.unanswered, createdAt: now, resolved: false });
    await alertOrganizer(tenant._id, `Needs human: ${customer.name ?? customer.phone}`, `Reason: ${r.handoff.reason}\nCustomer (${customer.phone}) wrote: "${userText.slice(0, 300)}"\nOpen the Inbox to reply: the bot is paused on this thread.`);
  }
}

/** Inbound image/document: payment screenshot (FR-PAY-8) or ID document (FR-DOC-1, UC-07 alt flow). */
async function handleMedia(tenant: Tenant, customer: Customer, conv: Conversation, messageId: ObjectId, key: string | undefined, m: NormalizedMessage, L: 'en' | 'hi' | 'hinglish') {
  const booking = await col.bookings().findOne({ tenant_id: tenant._id, customer_id: customer._id, status: { $in: ['held', 'confirmed'] } }, { sort: { createdAt: -1 } });
  let reply = tr('media_other', L);
  if (booking && key) {
    const hasBalance = booking.amount_total - booking.amount_paid > 0;
    const caption = (m.text ?? '').toLowerCase();
    const looksPayment = /pay|paid|upi|screenshot|transaction|txn|utr|advance|balance|bhej/.test(caption) || (hasBalance && booking.status === 'held');
    if (looksPayment && hasBalance) {
      await col.payments().insertOne({ _id: new ObjectId(), tenant_id: tenant._id, booking_id: booking._id, trip_id: booking.trip_id, amount: 0, method: 'upi', status: 'pending', purpose: 'other', proof_key: key, createdAt: new Date(), note: 'Screenshot received on WhatsApp – awaiting organizer review', eventIds: [] });
      reply = tr('media_payment', L);
    } else {
      const traveler = await col.travelers().findOne({ booking_id: booking._id });
      await col.documents().insertOne({ _id: new ObjectId(), tenant_id: tenant._id, trip_id: booking.trip_id, booking_id: booking._id, traveler_id: traveler?._id, type: 'id', file_key: key, file_name: m.media?.filename ?? 'whatsapp-upload', mime: m.media?.mime ?? 'image/jpeg', size: Math.floor((m.media?.base64.length ?? 0) * 0.75), status: 'pending', uploadedAt: new Date(), source: 'whatsapp' });
      reply = tr('media_doc', L);
    }
    await alertOrganizer(tenant._id, 'New file on WhatsApp to review', `${customer.name ?? customer.phone} sent a file. Review it in the dashboard (Trip → Documents/Payments).`);
  }
  const fresh = await col.conversations().findOne({ _id: conv._id });
  if (fresh?.status === 'human' || !tenant.settings.botEnabled) return;
  await sendText(tenant, customer, reply, { sender: 'bot', botMeta: { intent: 'document_help', language: L, dataUsed: [`message:${messageId}`] } });
  void renderTemplate;
}
