import { EventEmitter } from 'node:events';
import type { WhatsAppProvider, StatusEvent } from './provider.js';
import type { NormalizedMessage, WaStatus } from '../types.js';
import { col, rawDb } from '../db.js';
import { ObjectId } from 'mongodb';
import { decrypt, encrypt } from '../lib/crypto.js';
import { jidToPhone, log, phoneToJid, sleep } from '../lib/util.js';

/**
 * BaileysProvider (unofficial WhatsApp Web multi-device). PIN the exact version in package.json.
 * - Auth state (creds + signal keys) is persisted ENCRYPTED in MongoDB per tenant (SES-2), never to local files.
 * - One socket per tenant (SES-5), exponential-backoff reconnect (SES-3).
 * - Group / broadcast / status messages are ignored (4.3). Messages sent by ourselves are ignored.
 */
type Sock = any;

export class BaileysProvider implements WhatsAppProvider {
  private socks = new Map<string, Sock>();
  private status = new Map<string, WaStatus>();
  private connecting = new Set<string>();
  private retries = new Map<string, number>();
  private manualStop = new Set<string>();
  private ev = new EventEmitter();
  private baileys: any;

  private async lib() {
    if (!this.baileys) {
      this.baileys = await import('@whiskeysockets/baileys' as string).catch(() => {
        throw new Error('Baileys not installed. Run: npm i @whiskeysockets/baileys@<pinned-version> qrcode');
      });
    }
    return this.baileys;
  }

  /** Mongo-backed auth state (encrypted). */
  private async authState(tenantId: string) {
    const B = await this.lib();
    const _id = new ObjectId(tenantId);
    const keysCol = rawDb().collection<{ _id: string; tenant_id: ObjectId; data: string }>('wa_keys');
    const row = await col.sessions().findOne({ tenant_id: _id });
    const creds = row?.authStateEnc ? JSON.parse(decrypt(row.authStateEnc), B.BufferJSON.reviver) : B.initAuthCreds();
    const state = {
      creds,
      keys: {
        get: async (type: string, ids: string[]) => {
          const out: Record<string, unknown> = {};
          const docs = await keysCol.find({ _id: { $in: ids.map((i) => `${tenantId}:${type}:${i}`) } }).toArray();
          for (const d of docs) {
            let v = JSON.parse(decrypt(d.data), B.BufferJSON.reviver);
            if (type === 'app-state-sync-key' && v) v = B.proto.Message.AppStateSyncKeyData.fromObject(v);
            out[d._id.split(':').slice(2).join(':')] = v;
          }
          return out;
        },
        set: async (data: Record<string, Record<string, unknown>>) => {
          const ops: any[] = [];
          for (const [type, m] of Object.entries(data)) for (const [id, v] of Object.entries(m)) {
            const _k = `${tenantId}:${type}:${id}`;
            ops.push(v == null ? { deleteOne: { filter: { _id: _k } } }
              : { replaceOne: { filter: { _id: _k }, replacement: { _id: _k, tenant_id: _id, data: encrypt(JSON.stringify(v, B.BufferJSON.replacer)) }, upsert: true } });
          }
          if (ops.length) await keysCol.bulkWrite(ops);
        },
      },
    };
    const saveCreds = async () => {
      await col.sessions().updateOne({ tenant_id: _id }, { $set: { authStateEnc: encrypt(JSON.stringify(state.creds, B.BufferJSON.replacer)), updatedAt: new Date() } }, { upsert: true });
    };
    return { state, saveCreds, B };
  }

  async connect(tenantId: string, opts?: { phone?: string }) {
    if (this.socks.has(tenantId) || this.connecting.has(tenantId)) return; // SES-5
    this.connecting.add(tenantId);
    this.manualStop.delete(tenantId);
    try {
      const { state, saveCreds, B } = await this.authState(tenantId);
      const { version } = await B.fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
      const sock = (B.default ?? B.makeWASocket)({
        version, auth: state, printQRInTerminal: false, markOnlineOnConnect: false, syncFullHistory: false,
        browser: B.Browsers?.macOS?.('Desktop') ?? ['TripDesk', 'Chrome', '1.0'],
        logger: (await import('pino')).default({ level: 'silent' }),
      });
      this.socks.set(tenantId, sock);
      this.set(tenantId, { status: 'connecting' });
      sock.ev.on('creds.update', saveCreds);

      if (opts?.phone && !state.creds.registered) {
        setTimeout(async () => {
          try { const code = await sock.requestPairingCode(opts.phone); this.set(tenantId, { status: 'qr', pairingCode: code }); }
          catch (e) { log.warn('pairing code failed', (e as Error).message); }
        }, 2500);
      }

      sock.ev.on('connection.update', async (u: any) => {
        if (u.qr) {
          const QR: any = await import('qrcode' as string).catch(() => null);
          const dataUrl = QR ? await (QR.default ?? QR).toDataURL(u.qr) : u.qr;
          this.set(tenantId, { status: 'qr', qr: dataUrl });
        }
        if (u.connection === 'open') {
          this.retries.set(tenantId, 0);
          this.set(tenantId, { status: 'connected', number: jidToPhone(sock.user?.id ?? '') });
        }
        if (u.connection === 'close') {
          this.socks.delete(tenantId);
          const code = u.lastDisconnect?.error?.output?.statusCode;
          const loggedOut = code === B.DisconnectReason.loggedOut;
          const banned = code === 403; // forbidden / restricted
          if (this.manualStop.has(tenantId)) return;
          if (loggedOut || banned) {
            await col.sessions().updateOne({ tenant_id: new ObjectId(tenantId) }, { $unset: { authStateEnc: '' } });
            await rawDb().collection('wa_keys').deleteMany({ tenant_id: new ObjectId(tenantId) });
            this.set(tenantId, { status: banned ? 'banned' : 'logged_out', reason: `code ${code}` });
            return;
          }
          const n = (this.retries.get(tenantId) ?? 0) + 1;
          this.retries.set(tenantId, n);
          this.set(tenantId, { status: 'reconnecting', reason: `code ${code}` });
          await sleep(Math.min(60000, 1000 * 2 ** Math.min(n, 6)));
          if (!this.manualStop.has(tenantId)) this.connect(tenantId).catch((e) => log.error('reconnect failed', e));
        }
      });

      sock.ev.on('messages.upsert', async ({ messages, type }: any) => {
        if (type !== 'notify') return;
        for (const m of messages) {
          const jid: string = m.key.remoteJid ?? '';
          if (m.key.fromMe || !jid.endsWith('@s.whatsapp.net') || jid.includes('broadcast')) continue; // 1:1 only
          const msg = m.message; if (!msg) continue;
          const text = msg.conversation ?? msg.extendedTextMessage?.text ?? msg.imageMessage?.caption ?? msg.documentMessage?.caption;
          const n: NormalizedMessage = { tenantId, from: jidToPhone(jid), waMessageId: m.key.id, type: 'text', text, timestamp: Number(m.messageTimestamp) * 1000 || Date.now(), pushName: m.pushName };
          try {
            if (msg.imageMessage || msg.documentMessage) {
              const buf: Buffer = await B.downloadMediaMessage(m, 'buffer', {});
              const mm = msg.imageMessage ?? msg.documentMessage;
              n.type = msg.imageMessage ? 'image' : 'document';
              n.media = { base64: buf.toString('base64'), mime: mm.mimetype, filename: mm.fileName };
            } else if (msg.locationMessage) {
              n.type = 'location'; n.location = { lat: msg.locationMessage.degreesLatitude, lng: msg.locationMessage.degreesLongitude };
            } else if (!text) n.type = 'other';
          } catch (e) { log.warn('media download failed', (e as Error).message); }
          this.ev.emit('message', n);
        }
      });
      sock.ev.on('messages.update', (ups: any[]) => {
        for (const u of ups) {
          const s = u.update?.status; // 2 server ack, 3 delivered, 4 read
          const st = s === 4 ? 'read' : s === 3 ? 'delivered' : s === 2 ? 'sent' : null;
          if (st && u.key?.id) this.ev.emit('delivery', tenantId, u.key.id, st);
        }
      });
    } finally { this.connecting.delete(tenantId); }
  }

  private set(tenantId: string, s: StatusEvent) { this.status.set(tenantId, s.status); this.ev.emit('status', tenantId, s); }
  private sock(t: string): Sock { const s = this.socks.get(t); if (!s || this.status.get(t) !== 'connected') throw new Error('WhatsApp not connected'); return s; }

  async disconnect(t: string, opts?: { logout?: boolean }) {
    this.manualStop.add(t);
    const s = this.socks.get(t);
    if (s) { try { opts?.logout ? await s.logout() : s.end(undefined); } catch { /* ignore */ } this.socks.delete(t); }
    this.set(t, { status: opts?.logout ? 'logged_out' : 'disconnected' });
  }
  getStatus(t: string) { return this.status.get(t) ?? 'disconnected'; }
  async sendTyping(t: string, to: string, ms: number) {
    const s = this.sock(t); const jid = phoneToJid(to);
    await s.presenceSubscribe(jid).catch(() => {}); await s.sendPresenceUpdate('composing', jid); await sleep(ms); await s.sendPresenceUpdate('paused', jid);
  }
  async sendText(t: string, to: string, text: string) { const r = await this.sock(t).sendMessage(phoneToJid(to), { text }); return { id: r.key.id }; }
  async sendMedia(t: string, to: string, m: { data: Buffer; mime: string; caption?: string }) {
    const r = await this.sock(t).sendMessage(phoneToJid(to), { image: m.data, mimetype: m.mime, caption: m.caption }); return { id: r.key.id };
  }
  async sendDocument(t: string, to: string, d: { data: Buffer; mime: string; filename: string; caption?: string }) {
    const r = await this.sock(t).sendMessage(phoneToJid(to), { document: d.data, mimetype: d.mime, fileName: d.filename, caption: d.caption }); return { id: r.key.id };
  }
  onMessage(h: (m: NormalizedMessage) => void) { this.ev.on('message', h); }
  onStatus(h: (t: string, s: StatusEvent) => void) { this.ev.on('status', h); }
  onDelivery(h: (t: string, id: string, s: 'sent' | 'delivered' | 'read') => void) { this.ev.on('delivery', h); }
  async shutdown() { for (const t of [...this.socks.keys()]) await this.disconnect(t); }
}
