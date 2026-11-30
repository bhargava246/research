import { ObjectId } from 'mongodb';
import { config } from '../config.js';
import { col } from '../db.js';
import { log, rand, sleep } from '../lib/util.js';
import type { WhatsAppProvider } from '../whatsapp/provider.js';
import type { OutboundQueueItem, WaStatus } from '../types.js';
import { canMessage, dailyCap, istDateKey } from '../services/antiban.js';
import { getFile } from '../lib/storage.js';
import { mimeOfKey } from '../lib/storage.js';
import { alertOrganizer } from '../services/notify.js';

/**
 * Gateway runner (SRS 3.3): owns the provider (Baileys/mock), bridges it to Mongo-backed durable queues:
 *   provider → inbound_queue (bot/worker consumes)     outbound_queue → provider (rate-limited, anti-ban rules)
 * Dashboard control (connect/disconnect/resume) arrives via gateway_commands, so the API never touches sockets.
 */
const busy = new Set<string>();
const lastSend = new Map<string, number>();
let stopped = false;

export async function startGateway(provider: WhatsAppProvider) {
  provider.onMessage(async (m) => {
    try {
      await col.inbound().insertOne({ _id: new ObjectId(), tenant_id: new ObjectId(m.tenantId), msg: m, status: 'pending', attempts: 0, createdAt: new Date() });
      await col.sessions().updateOne({ tenant_id: new ObjectId(m.tenantId) }, { $set: { last_seen: new Date() } });
    } catch (e) { log.error('inbound enqueue failed', e); }
  });
  provider.onStatus((tenantId, s) => onStatus(tenantId, s).catch((e) => log.error('status handler', e)));
  provider.onDelivery?.(async (tenantId, waId, st) => {
    const order = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 9 } as const;
    const m = await col.messages().findOne({ tenant_id: new ObjectId(tenantId), wa_message_id: waId });
    if (m && order[st] > order[m.delivery_status]) await col.messages().updateOne({ _id: m._id }, { $set: { delivery_status: st } });
  });

  // Restore previously linked sessions after a restart (SES-3).
  const sessions = await col.sessions().find({ authStateEnc: { $exists: true }, status: { $in: ['connected', 'reconnecting', 'connecting'] } }).toArray();
  for (const s of sessions) provider.connect(String(s.tenant_id)).catch((e) => log.error('restore failed', e.message));

  const loop = async () => {
    while (!stopped) {
      try { await pollCommands(provider); await pumpOutbound(provider); await reclaimStuck(); } catch (e) { log.error('gateway loop', e); }
      await sleep(1000);
    }
  };
  void loop();
  log.info('Gateway started with provider', config.waProvider);
}
export const stopGateway = () => { stopped = true; };

async function onStatus(tenantId: string, s: { status: WaStatus; qr?: string; pairingCode?: string; number?: string; reason?: string }) {
  const _id = new ObjectId(tenantId);
  const now = new Date();
  const prev = await col.sessions().findOne({ tenant_id: _id });
  const set: Record<string, unknown> = { status: s.status, updatedAt: now, last_seen: now };
  if (s.qr) set.qr = s.qr; if (s.pairingCode) set.pairingCode = s.pairingCode; if (s.number) set.number = s.number;
  const unset: Record<string, ''> = {};
  if (s.status === 'connected') { unset.qr = ''; unset.pairingCode = ''; if (!prev?.linkedAt) set.linkedAt = now; }
  const down = s.status === 'logged_out' || s.status === 'banned';
  if (down) {
    // UC-14: stop all sending, require manual confirmation before queued messages resume.
    set.paused = true; set.needsManualResume = true; unset.qr = '';
  }
  await col.sessions().updateOne({ tenant_id: _id }, {
    $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}),
    ...(['logged_out', 'banned', 'reconnecting'].includes(s.status) ? { $push: { disconnects: { $each: [{ at: now, reason: s.reason ?? s.status }], $slice: -50 } } } : {}),
    $setOnInsert: { _id: new ObjectId(), daily_sent: 0, daily_date: istDateKey(), paused: false, ...(prev ? {} : { disconnects: [] }) },
  } as never, { upsert: true });
  await col.tenants().updateOne({ _id }, { $set: { whatsapp_status: s.status, ...(s.status === 'connected' ? { 'settings.onboarding.whatsapp': true } : {}) } });
  if (down) {
    await alertOrganizer(_id, `WhatsApp ${s.status === 'banned' ? 'restricted' : 'disconnected'}`,
      `Your WhatsApp number is ${s.status === 'banned' ? 'restricted' : 'logged out'}. TripDesk has stopped all sending. Open Dashboard → WhatsApp to re-link${s.status === 'banned' ? ' or switch to a new number / the official Cloud API' : ''}. Queued messages stay on hold until you confirm.`);
  }
}

async function pollCommands(provider: WhatsAppProvider) {
  for (;;) {
    const c = await col.commands().findOneAndUpdate({ status: 'pending' }, { $set: { status: 'done' } }, { sort: { createdAt: 1 } });
    if (!c) return;
    const t = String(c.tenant_id);
    try {
      if (c.cmd === 'connect' || c.cmd === 'pair') {
        await col.sessions().updateOne({ tenant_id: c.tenant_id }, { $set: { paused: false, needsManualResume: false }, $setOnInsert: { _id: new ObjectId(), status: 'connecting', daily_sent: 0, daily_date: istDateKey(), disconnects: [], updatedAt: new Date() } }, { upsert: true });
        await provider.connect(t, { phone: c.phone });
      } else if (c.cmd === 'disconnect') await provider.disconnect(t, { logout: true });
      else if (c.cmd === 'resume') await col.sessions().updateOne({ tenant_id: c.tenant_id }, { $set: { paused: false, needsManualResume: false } });
    } catch (e) { log.error('command failed', c.cmd, (e as Error).message); await col.sessions().updateOne({ tenant_id: c.tenant_id }, { $set: { status: 'disconnected', updatedAt: new Date() } }); }
  }
}

async function reclaimStuck() {
  await col.outbound().updateMany({ status: 'processing', lockedAt: { $lt: new Date(Date.now() - 120_000) } }, { $set: { status: 'pending' } });
}

async function pumpOutbound(provider: WhatsAppProvider) {
  const tenants = await col.outbound().distinct('tenant_id', { status: 'pending', notBefore: { $lte: new Date() } });
  for (const tid of tenants) {
    const k = String(tid);
    if (busy.has(k)) continue;
    busy.add(k);
    drainTenant(provider, tid).catch((e) => log.error('drain', e)).finally(() => busy.delete(k));
  }
}

async function drainTenant(provider: WhatsAppProvider, tid: ObjectId) {
  const t = String(tid);
  for (let n = 0; n < 50 && !stopped; n++) {
    const session = await col.sessions().findOne({ tenant_id: tid });
    if (!session || session.paused || provider.getStatus(t) !== 'connected') return; // ABR-9: hold queue, no retries burned
    const item = await col.outbound().findOneAndUpdate({ tenant_id: tid, status: 'pending', notBefore: { $lte: new Date() } }, { $set: { status: 'processing', lockedAt: new Date() } }, { sort: { notBefore: 1 }, returnDocument: 'after' });
    if (!item) return;
    await sendOne(provider, item, session);
  }
}

async function sendOne(provider: WhatsAppProvider, item: OutboundQueueItem, session: { daily_sent: number; daily_date: string; linkedAt?: Date }) {
  const t = String(item.tenant_id);
  const tenant = await col.tenants().findOne({ _id: item.tenant_id });
  const customer = item.customer_id ? await col.customers().findOne({ _id: item.customer_id }) : null;
  const fail = async (status: 'blocked' | 'failed' | 'dead' | 'pending', error: string, delayMs = 0) => {
    await col.outbound().updateOne({ _id: item._id }, { $set: { status, error, ...(delayMs ? { notBefore: new Date(Date.now() + delayMs) } : {}) }, $inc: { attempts: 1 } });
    if (status !== 'pending' && item.message_id) await col.messages().updateOne({ _id: item.message_id }, { $set: { delivery_status: 'failed', error } });
  };
  if (!tenant || !customer) return fail('dead', 'tenant/customer missing');
  // Re-check rules at send time (opt-out or window may have changed while queued).
  const d = await canMessage(tenant, customer, { proactive: item.proactive, critical: item.critical, transactional: item.transactional });
  if (!d.ok) { if (d.defer) return fail('pending', d.reason, d.defer.getTime() - Date.now()); return fail('blocked', d.reason); }
  // ABR-5 daily cap (resets at IST midnight). Critical booking messages may exceed by 20%.
  const today = istDateKey();
  let sent = session.daily_date === today ? session.daily_sent : 0;
  if (session.daily_date !== today) await col.sessions().updateOne({ tenant_id: item.tenant_id }, { $set: { daily_sent: 0, daily_date: today } });
  const cap = dailyCap(tenant, session as never);
  if (sent >= (item.critical ? Math.ceil(cap * 1.2) : cap)) return fail('pending', 'Daily cap reached', 3600_000);
  // ABR-3 min gap, ABR-4 delay + typing
  const gap = tenant.settings.minGapMs ?? config.antiBan.minGapMs;
  const wait = (lastSend.get(t) ?? 0) + gap - Date.now();
  if (wait > 0) await sleep(wait);
  const delay = item.kind === 'text' ? Math.min(config.antiBan.delayMaxMs, config.antiBan.delayMinMs + (item.text?.length ?? 0) * 12 * rand(0.6, 1.2)) : rand(config.antiBan.delayMinMs, config.antiBan.delayMaxMs);
  try {
    await provider.sendTyping(t, item.to, delay).catch(() => {});
    let id: string;
    if (item.kind === 'text') ({ id } = await provider.sendText(t, item.to, item.text!));
    else {
      const data = await getFile(item.mediaKey!);
      const mime = mimeOfKey(item.mediaKey!);
      ({ id } = item.kind === 'media' ? await provider.sendMedia(t, item.to, { data, mime, caption: item.caption }) : await provider.sendDocument(t, item.to, { data, mime, filename: item.filename ?? 'file', caption: item.caption }));
    }
    lastSend.set(t, Date.now());
    sent++;
    await col.sessions().updateOne({ tenant_id: item.tenant_id }, { $inc: { daily_sent: 1 }, $set: { daily_date: today, last_seen: new Date() } });
    await col.outbound().updateOne({ _id: item._id }, { $set: { status: 'sent' }, $inc: { attempts: 1 } });
    if (item.message_id) {
      await col.messages().updateOne({ _id: item.message_id }, { $set: { wa_message_id: id, delivery_status: 'sent' } });
      const msg = await col.messages().findOne({ _id: item.message_id });
      if (msg && (msg.sender === 'bot' || msg.sender === 'human')) await markFirstResponse(item.tenant_id, item.customer_id!);
    }
  } catch (e) {
    const msg = (e as Error).message;
    const attempts = item.attempts + 1;
    log.warn(`send failed (${attempts})`, msg);
    if (attempts >= 5) await fail('dead', msg);
    else await fail('pending', msg, Math.min(300_000, 5000 * 2 ** attempts));
  }
}

async function markFirstResponse(tenantId: ObjectId, customerId: ObjectId) {
  const lead = await col.leads().findOne({ tenant_id: tenantId, customer_id: customerId, firstResponseMs: { $exists: false } }, { sort: { createdAt: -1 } });
  if (lead) await col.leads().updateOne({ _id: lead._id }, { $set: { firstResponseMs: Date.now() - lead.firstInboundAt.getTime() } });
}
