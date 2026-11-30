import { EventEmitter } from 'node:events';
import mongoose from 'mongoose';
import QRCode from 'qrcode';
import { WaSession, WaEvent, Tenant, Message } from '../models/index.js';
import { BaileysProvider } from './provider.baileys.js';
import { MockProvider } from './provider.mock.js';
import { Outbound } from './outbound.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { sleep, rand } from '../util.js';

const oid = (t) => new mongoose.Types.ObjectId(String(t));
const RESTORABLE = ['connected', 'reconnecting', 'connecting'];
const DOWN = ['logged_out', 'error', 'conflict', 'reconnecting'];

/**
 * Glue between the WhatsApp provider and the rest of the platform: persists status/events, de-duplicates
 * and serialises inbound messages, restores sessions on boot, takes over orphaned tenants, raises alerts.
 */
class Hub extends EventEmitter {
  constructor() {
    super();
    this.provider = null;
    this.outbound = null;
    this.inboundHandler = null;
    this.alertHandler = null; // (tenantId, {type,title,body}) -> void, injected to avoid import cycles
    this.chains = new Map();
    this.downSince = new Map();
    this.downAlerted = new Set();
    this.timers = [];
    this.stopped = false;
    this.setMaxListeners(200);
  }

  init() {
    this.provider = config.provider === 'mock' ? new MockProvider() : new BaileysProvider();
    this.outbound = new Outbound(this.provider);
    this.outbound.on('paused', (t, why) => this._alert(t, { type: 'wa', title: 'Outbound sending paused', body: `Repeated send failures (${why}). Check WhatsApp connection, then resume from the WhatsApp page.` }));
    this.provider.on('qr', (t, qr) => this._onQr(t, qr));
    this.provider.on('pairing', (t, code, err) => this.emit(`t:${t}`, { type: 'pairing', code, error: err }));
    this.provider.on('status', (t, s) => this._onStatus(t, s).catch((e) => logger.error({ err: e.message }, 'status handler')));
    this.provider.on('message', (t, m) => this._onInbound(t, m));
    this.provider.on('receipt', (t, r) => Message.updateOne({ tenantId: oid(t), waMessageId: r.waMessageId }, { $set: { status: r.status } }).catch(() => {}));
    return this;
  }

  setHandlers({ inbound, alert }) { this.inboundHandler = inbound; this.alertHandler = alert; }
  _alert(t, a) { try { this.alertHandler?.(t, a); } catch {} }

  /** Boot: restore sessions without QR, staggered (WC-1..WC-3), then keep taking over orphaned tenants (WS-2). */
  async start() {
    this.provider.start();
    await this._restoreAll();
    this.timers.push(setInterval(() => this._restoreAll(true).catch(() => {}), 10_000));
    this.timers.push(setInterval(() => this._checkDown().catch(() => {}), 60_000));
    this.timers.forEach((t) => t.unref?.());
  }

  async _restoreAll(onlyOrphans = false) {
    if (this.stopped) return;
    const q = { status: { $in: RESTORABLE } };
    if (onlyOrphans) q.$or = [{ lockOwner: null }, { lockExpiresAt: { $lt: new Date() } }];
    const rows = await WaSession.find(q).select('tenantId').lean();
    for (const r of rows) {
      const t = String(r.tenantId);
      if (this.provider.hasEntry(t)) continue;
      const tenant = await Tenant.findById(t).select('status').lean();
      if (!tenant || tenant.status !== 'active') continue;
      this.connect(t).catch((e) => { if (e.code !== 'LEASE_HELD') logger.warn({ tenantId: t, err: e.message }, 'restore failed'); });
      await sleep(rand(300, 1000));
    }
  }

  async shutdown() {
    this.stopped = true;
    this.timers.forEach(clearInterval);
    await this.provider.shutdown(); // flushes creds, releases leases, does NOT log out (WC-4)
  }

  // ---- control API used by routes ----
  connect(t, opts) { return this.provider.connect(t, opts); }
  async disconnect(t) { await this.provider.disconnect(t); }
  async logout(t) { await this.provider.logout(t); }
  isLive(t) { return this.provider.hasEntry(t); }
  async setPaused(t, paused) { await WaSession.updateOne({ tenantId: oid(t) }, { $set: { botPaused: !!paused } }, { upsert: true }); this.emit(`t:${t}`, { type: 'status', botPaused: !!paused }); }
  resumeOutbound(t) { this.outbound.resume(t); }

  async getStatus(t) {
    const s = await WaSession.findOne({ tenantId: oid(t) }).select('-credsEnc').lean();
    const live = this.provider.liveStatus(t);
    return {
      status: live && live !== s?.status && ['waiting_qr', 'connecting'].includes(live) ? live : (s?.status || 'not_linked'),
      phone: s?.waJid ? s.waJid.split('@')[0].split(':')[0] : null,
      name: s?.waName || null,
      lastConnectedAt: s?.lastConnectedAt || null,
      lastDisconnectCode: s?.lastDisconnectCode ?? null,
      lastDisconnectNote: s?.lastDisconnectNote || null,
      botPaused: !!s?.botPaused,
      outboundPaused: this.outbound.isPaused(String(t)),
      workerHere: this.provider.hasEntry(t),
    };
  }

  send(t, to, text, opts = {}) { return this.outbound.enqueue(t, { to, text, kind: 'bot', ...opts }); }
  sendImage(t, to, imageUrl, caption, opts = {}) { return this.outbound.enqueue(t, { to, text: caption, imageUrl, kind: 'bot', ...opts }); }

  subscribe(t, fn) { const ev = `t:${t}`; this.on(ev, fn); return () => this.off(ev, fn); }

  // ---- provider event handlers ----
  async _onQr(t, qr) {
    try {
      // The QR string is rendered and streamed only; it is never stored or logged (12.4).
      const dataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 320 });
      this.emit(`t:${t}`, { type: 'qr', dataUrl, expiresInSec: 20 });
    } catch (e) { logger.warn({ err: e.message }, 'qr render failed'); }
  }

  async _onStatus(t, s) {
    const { status, code, note, phone, jid, name } = s;
    const set = { status };
    if (status === 'connected') { set.lastConnectedAt = new Date(); if (jid) set.waJid = jid; if (name) set.waName = name; }
    if (code != null) set.lastDisconnectCode = code;
    if (note) set.lastDisconnectNote = note;
    if (['logged_out', 'not_linked'].includes(status)) set.waJid = null;
    await WaSession.updateOne({ tenantId: oid(t) }, { $set: set }, { upsert: true });

    const evMap = { connected: 'connected', reconnecting: 'disconnected', logged_out: 'logged_out', conflict: 'conflict', error: 'error', disconnected: 'disconnected' };
    let ev = evMap[status];
    if (status === 'waiting_qr' && note === 'qr_1') ev = 'qr_requested';
    if (status === 'not_linked' && note === 'qr_expired') ev = 'qr_expired';
    if (status === 'not_linked' && note === 'unlinked_by_user') ev = 'unlinked';
    if (ev) await WaEvent.create({ tenantId: oid(t), event: ev, code, detail: note });

    this.emit(`t:${t}`, { type: 'status', status, phone, note, code });

    if (status === 'connected') { this.downSince.delete(t); this.downAlerted.delete(t); this.outbound.resume(t); }
    else if (DOWN.includes(status)) { if (!this.downSince.has(t)) this.downSince.set(t, Date.now()); }
    else if (['not_linked', 'disconnected'].includes(status)) { this.downSince.delete(t); }

    if (['logged_out', 'conflict', 'error'].includes(status)) {
      const msg = {
        logged_out: 'WhatsApp was logged out (device removed from phone). Bot stopped - scan the QR again to reconnect.',
        conflict: 'Another session replaced this connection. Bot stopped - reconnect from the WhatsApp page.',
        error: `WhatsApp connection error (${note || code || 'unknown'}). Reconnect from the WhatsApp page or contact support.`,
      }[status];
      this._alert(t, { type: 'wa', title: `WhatsApp ${status.replace('_', ' ')}`, body: msg, email: true });
    }
  }

  /** WC-8: down for more than 5 minutes -> secondary channel (email) alert, once per outage. */
  async _checkDown() {
    const now = Date.now();
    for (const [t, since] of this.downSince) {
      if (now - since > config.wa.downAlertAfterMs && !this.downAlerted.has(t)) {
        this.downAlerted.add(t);
        this._alert(t, { type: 'wa', title: 'WhatsApp disconnected for more than 5 minutes', body: 'Customers are not getting replies. Open the WhatsApp page in the dashboard.', email: true });
      }
    }
  }

  // ---- inbound pipeline ----
  _onInbound(t, m) {
    const key = `${t}:${m.jid}`;
    const prev = this.chains.get(key) || Promise.resolve();
    const next = prev.then(() => this._process(t, m)).catch((e) => logger.error({ tenantId: t, err: e.message }, 'inbound processing failed'))
      .finally(() => { if (this.chains.get(key) === next) this.chains.delete(key); });
    this.chains.set(key, next);
  }

  async _process(t, m) {
    const tenant = await Tenant.findById(t).lean();
    if (!tenant || tenant.status !== 'active') return;
    try { // FR-8a / NFR-11: unique (tenantId, waMessageId)
      await Message.create({ tenantId: t, waMessageId: m.waMessageId, direction: 'in', jid: m.jid, phone: m.phone, body: m.text, type: m.type, kind: 'customer', status: 'received' });
    } catch (e) { if (e.code === 11000) return; throw e; }
    const sess = await WaSession.findOne({ tenantId: oid(t) }).select('botPaused').lean();
    await this.inboundHandler?.(tenant, m, { botPaused: !!sess?.botPaused });
  }
}

export const hub = new Hub();
