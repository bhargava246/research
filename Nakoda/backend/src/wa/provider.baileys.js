import { EventEmitter } from 'node:events';
import makeWASocket, {
  DisconnectReason, Browsers, makeCacheableSignalKeyStore,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { useMongoAuthState, wipeAuth } from './authState.js';
import { acquireLease, renewLeases, releaseLease } from './lease.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { digits, phoneFromJid, sleep } from '../util.js';

const waLogger = pino({ level: 'silent' }); // Baileys' own logger can print key material - keep it silent.

const toJid = (to) => (String(to).includes('@') ? to : `${digits(to)}@s.whatsapp.net`);

function extractMessage(m) {
  const msg = m.message;
  if (!msg) return null;
  const inner = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg;
  let text = inner.conversation || inner.extendedTextMessage?.text
    || inner.buttonsResponseMessage?.selectedButtonId || inner.listResponseMessage?.singleSelectReply?.selectedRowId
    || inner.templateButtonReplyMessage?.selectedId || '';
  let type = 'text';
  if (!text) {
    if (inner.imageMessage) { type = 'image'; text = inner.imageMessage.caption || ''; }
    else if (inner.audioMessage) type = 'audio';
    else if (inner.videoMessage) type = 'video';
    else if (inner.documentMessage) type = 'document';
    else if (inner.stickerMessage) type = 'sticker';
    else if (inner.locationMessage) { type = 'location'; }
    else if (inner.protocolMessage || inner.reactionMessage || inner.senderKeyDistributionMessage) return null;
    else type = 'other';
  }
  return { text: String(text).trim(), type };
}

/**
 * WhatsAppProvider implementation on Baileys (SRS 8.7).
 * Events: 'qr'(tenantId, qr) 'pairing'(tenantId, code) 'status'(tenantId, {status, code, note, phone, name})
 *         'message'(tenantId, msg) 'receipt'(tenantId, {waMessageId, status})
 */
export class BaileysProvider extends EventEmitter {
  constructor() {
    super();
    this.entries = new Map(); // tenantId -> entry
    this.heartbeat = null;
    this.health = null;
  }

  start() {
    this.heartbeat = setInterval(async () => {
      try {
        const lost = await renewLeases([...this.entries.keys()]);
        for (const t of lost) {
          logger.warn({ tenantId: t }, 'lease lost - stopping socket');
          await this._stop(t, { release: false });
          this.emit('status', t, { status: 'disconnected', note: 'lease_lost' });
        }
      } catch (e) { logger.error({ err: e.message }, 'lease heartbeat failed'); }
    }, config.wa.leaseHeartbeatMs);
    // FR-W14: session health check every minute; self-heal dead sockets.
    this.health = setInterval(() => {
      for (const [t, e] of this.entries) {
        if (e.status === 'connected' && e.sock && (e.sock.ws?.isClosed || e.sock.ws?.isClosing)) {
          logger.warn({ tenantId: t }, 'health check: dead socket, recreating');
          this._reconnect(t, 'health_check');
        }
      }
    }, 60_000);
    this.heartbeat.unref?.(); this.health.unref?.();
  }

  hasEntry(t) { return this.entries.has(String(t)); }
  liveStatus(t) { return this.entries.get(String(t))?.status || null; }
  activeTenants() { return [...this.entries.keys()]; }

  async connect(tenantId, { pairingPhone, fresh } = {}) {
    const t = String(tenantId);
    const existing = this.entries.get(t);
    if (existing && ['connected', 'connecting', 'waiting_qr', 'reconnecting'].includes(existing.status) && !fresh) return { ok: true, already: true };
    if (existing) await this._stop(t, { release: false });

    if (!(await acquireLease(t))) {
      const err = new Error('Another worker holds this tenant session lease');
      err.code = 'LEASE_HELD';
      throw err;
    }
    const entry = {
      tenantId: t, sock: null, auth: null, status: 'connecting', stopping: false,
      qrCount: 0, retries: 0, unknownRetries: 0, timer: null, pairingPhone: pairingPhone ? digits(pairingPhone) : null,
      pairingRequested: false, generation: 0,
    };
    this.entries.set(t, entry);
    await this._open(entry);
    return { ok: true };
  }

  async _open(entry) {
    const t = entry.tenantId;
    const gen = ++entry.generation;
    try {
      if (entry.auth) { await entry.auth.flush().catch(() => {}); entry.auth.dispose(); }
      entry.auth = await useMongoAuthState(t);
      this._setStatus(entry, 'connecting');

      const sock = makeWASocket({
        auth: { creds: entry.auth.state.creds, keys: makeCacheableSignalKeyStore(entry.auth.state.keys, waLogger) },
        logger: waLogger,
        browser: Browsers.ubuntu('RateOrder'),
        printQRInTerminal: false,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        getMessage: async () => undefined,
      });
      entry.sock = sock;
      sock.ev.on('creds.update', () => entry.auth.saveCreds());
      sock.ev.on('connection.update', (u) => { if (gen === entry.generation) this._onConnection(entry, u).catch((e) => logger.error({ tenantId: t, err: e.message }, 'connection handler')); });
      sock.ev.on('messages.upsert', ({ messages, type }) => { if (gen === entry.generation) this._onMessages(entry, messages, type); });
      sock.ev.on('messages.update', (updates) => {
        for (const u of updates) {
          const st = u.update?.status; // 3 = delivered, 4 = read
          if (u.key?.fromMe && u.key.id && (st === 3 || st === 4)) this.emit('receipt', t, { waMessageId: u.key.id, status: st === 4 ? 'read' : 'delivered' });
        }
      });
    } catch (e) {
      logger.error({ tenantId: t, err: e.message }, 'socket open failed');
      this._scheduleReconnect(entry, 'open_failed');
    }
  }

  async _onConnection(entry, { connection, lastDisconnect, qr }) {
    const t = entry.tenantId;
    if (entry.stopping) return;

    if (qr) {
      if (entry.auth?.registered) return;
      if (entry.pairingPhone && !entry.pairingRequested) {
        entry.pairingRequested = true;
        try {
          await sleep(1500);
          const code = await entry.sock.requestPairingCode(entry.pairingPhone);
          this._setStatus(entry, 'waiting_qr', { note: 'pairing_code' });
          this.emit('pairing', t, code);
        } catch (e) { logger.warn({ tenantId: t, err: e.message }, 'pairing code failed'); this.emit('pairing', t, null, e.message); }
        return;
      }
      if (entry.pairingPhone) return;
      entry.qrCount += 1;
      if (entry.qrCount > config.wa.maxQrRefreshes) {
        await this._stop(t, { release: true });
        this.emit('status', t, { status: 'not_linked', note: 'qr_expired' });
        return;
      }
      this._setStatus(entry, 'waiting_qr', { note: `qr_${entry.qrCount}` });
      this.emit('qr', t, qr);
      return;
    }

    if (connection === 'connecting') { if (entry.status !== 'waiting_qr') this._setStatus(entry, 'connecting'); return; }

    if (connection === 'open') {
      entry.retries = 0; entry.unknownRetries = 0; entry.qrCount = 0;
      const jid = entry.sock.user?.id;
      this._setStatus(entry, 'connected', { phone: phoneFromJid(jid), jid, name: entry.sock.user?.name });
      return;
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      const note = lastDisconnect?.error?.message;
      await this._onClose(entry, code, note);
    }
  }

  async _onClose(entry, code, note) {
    const t = entry.tenantId;
    const R = DisconnectReason;
    const detail = { code, note };

    if (code === R.loggedOut) { // 401: WC-6 never reconnect after logout
      await this._teardown(t, { wipe: true });
      this.emit('status', t, { status: 'logged_out', ...detail });
      return;
    }
    if (code === R.connectionReplaced) { // 440
      await this._teardown(t, { wipe: false });
      this.emit('status', t, { status: 'conflict', ...detail });
      return;
    }
    if (code === R.badSession || code === R.multideviceMismatch) { // 500 / 411
      await this._teardown(t, { wipe: true });
      this.emit('status', t, { status: 'error', note: 'bad_session', code });
      return;
    }
    if (code === R.forbidden) { // 403: account restricted
      await this._teardown(t, { wipe: false });
      this.emit('status', t, { status: 'error', note: 'forbidden_or_restricted', code });
      return;
    }
    if (code === R.restartRequired) { // 515 after pairing: reopen with stored creds immediately
      logger.info({ tenantId: t }, 'restart required - reopening socket');
      this._setStatus(entry, 'connecting', detail);
      try { await entry.auth.flush(); } catch {}
      await this._open(entry);
      return;
    }
    const known = [R.connectionClosed, R.connectionLost, R.timedOut, R.unavailableService].includes(code);
    if (!known) {
      entry.unknownRetries += 1;
      if (entry.unknownRetries > config.wa.unknownRetryLimit) {
        await this._teardown(t, { wipe: false });
        this.emit('status', t, { status: 'error', note: `unknown_disconnect:${note || ''}`, code });
        return;
      }
    }
    // A pre-link QR timeout (never registered) is not something to retry forever.
    if (!entry.auth?.registered && code === R.timedOut) {
      await this._teardown(t, { wipe: false });
      this.emit('status', t, { status: 'not_linked', note: 'qr_expired', code });
      return;
    }
    this._scheduleReconnect(entry, note, code);
  }

  _scheduleReconnect(entry, note, code) {
    if (entry.stopping) return;
    const delays = config.wa.backoffMs;
    const delay = delays[Math.min(entry.retries, delays.length - 1)];
    entry.retries += 1;
    this._setStatus(entry, 'reconnecting', { note: `${note || 'retry'} (in ${delay / 1000}s)`, code });
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => { if (!entry.stopping) this._open(entry); }, delay);
  }

  async _reconnect(t, reason) {
    const entry = this.entries.get(String(t));
    if (!entry) return;
    try { entry.sock?.end(undefined); } catch {}
    entry.generation++;
    this._scheduleReconnect(entry, reason);
  }

  _setStatus(entry, status, extra = {}) {
    entry.status = status;
    this.emit('status', entry.tenantId, { status, ...extra });
  }

  _onMessages(entry, messages, type) {
    if (type !== 'notify') return;
    for (const m of messages) {
      try {
        const k = m.key || {};
        const jid = k.remoteJid || '';
        if (k.fromMe || !k.id) continue;
        if (jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter') || jid === 'status@broadcast') continue; // CF-7
        const ts = Number(m.messageTimestamp?.low ?? m.messageTimestamp ?? 0) * 1000;
        if (ts && Date.now() - ts > config.wa.maxMessageAgeMs) continue;
        const parsed = extractMessage(m);
        if (!parsed) continue;
        const altPn = k.senderPn || k.remoteJidAlt || k.participantPn;
        this.emit('message', entry.tenantId, {
          waMessageId: k.id, jid, phone: phoneFromJid(altPn || jid), pushName: m.pushName || '',
          text: parsed.text, type: parsed.type, timestamp: ts || Date.now(),
        });
      } catch (e) { logger.warn({ err: e.message }, 'message parse failed'); }
    }
  }

  async _stop(t, { release }) {
    const entry = this.entries.get(String(t));
    if (!entry) return;
    entry.stopping = true;
    clearTimeout(entry.timer);
    entry.generation++;
    try { await entry.auth?.flush(); } catch {}
    try { entry.sock?.ev.removeAllListeners(); entry.sock?.end(undefined); } catch {}
    this.entries.delete(String(t));
    if (release) await releaseLease(t).catch(() => {});
  }

  async _teardown(t, { wipe }) {
    const entry = this.entries.get(String(t));
    if (entry?.auth) entry.auth.dispose();
    await this._stop(t, { release: true });
    if (wipe) await wipeAuth(t);
  }

  /** Disconnect: stop the socket but keep stored credentials. */
  async disconnect(tenantId) {
    await this._stop(tenantId, { release: true });
    this.emit('status', String(tenantId), { status: 'disconnected', note: 'manual' });
  }

  /** Log out and unlink: tells WhatsApp, then deletes all session data. */
  async logout(tenantId) {
    const t = String(tenantId);
    const entry = this.entries.get(t);
    if (entry?.sock && entry.status === 'connected') { try { await entry.sock.logout(); } catch {} }
    await this._teardown(t, { wipe: true });
    this.emit('status', t, { status: 'not_linked', note: 'unlinked_by_user' });
  }

  /** WC-4: flush and close everything without logging out. */
  async shutdown() {
    clearInterval(this.heartbeat); clearInterval(this.health);
    for (const t of [...this.entries.keys()]) await this._stop(t, { release: true });
  }

  _sock(t) {
    const e = this.entries.get(String(t));
    if (!e?.sock || e.status !== 'connected') { const err = new Error('WhatsApp not connected'); err.code = 'NOT_CONNECTED'; throw err; }
    return e.sock;
  }

  async sendText(tenantId, to, text) {
    const r = await this._sock(tenantId).sendMessage(toJid(to), { text });
    return r?.key?.id;
  }
  async sendImage(tenantId, to, url, caption = '') {
    const r = await this._sock(tenantId).sendMessage(toJid(to), { image: { url }, caption });
    return r?.key?.id;
  }
  async typing(tenantId, to, ms) {
    const sock = this._sock(tenantId);
    const jid = toJid(to);
    try { await sock.presenceSubscribe(jid); await sock.sendPresenceUpdate('composing', jid); await sleep(ms); await sock.sendPresenceUpdate('paused', jid); } catch {}
  }

  // Adapter-style per-tenant subscriptions (SRS 8.7)
  onQr(t, fn) { return this._on('qr', t, fn); }
  onMessage(t, fn) { return this._on('message', t, fn); }
  onStatusChange(t, fn) { return this._on('status', t, fn); }
  _on(ev, t, fn) {
    const h = (id, ...a) => { if (String(id) === String(t)) fn(...a); };
    this.on(ev, h);
    return () => this.off(ev, h);
  }
}
