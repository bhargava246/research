import { EventEmitter } from 'node:events';
import { WaSession } from '../models/index.js';
import mongoose from 'mongoose';
import { acquireLease, releaseLease } from './lease.js';
import { digits } from '../util.js';

/**
 * Dev/test provider (WA_PROVIDER=mock): no WhatsApp involved. "Linking" is simulated and outbound
 * messages are kept in memory so the bot can be exercised from the dashboard's dev simulator.
 */
export class MockProvider extends EventEmitter {
  constructor() { super(); this.live = new Map(); this.outbox = new Map(); this.timers = new Map(); this.seq = 0; }
  start() {}
  hasEntry(t) { return this.live.has(String(t)); }
  liveStatus(t) { return this.live.get(String(t)) || null; }
  activeTenants() { return [...this.live.keys()]; }

  async connect(tenantId) {
    const t = String(tenantId);
    if (this.live.get(t) === 'connected') return { ok: true, already: true };
    if (!(await acquireLease(t))) { const e = new Error('lease held'); e.code = 'LEASE_HELD'; throw e; }
    const row = await WaSession.findOne({ tenantId: new mongoose.Types.ObjectId(t) }).select('credsEnc waJid').lean();
    if (row?.waJid) { // "restore" - no QR
      this.live.set(t, 'connecting'); this.emit('status', t, { status: 'connecting' });
      setTimeout(() => { this.live.set(t, 'connected'); this.emit('status', t, { status: 'connected', phone: row.waJid.split('@')[0], jid: row.waJid, name: 'Mock Shop' }); }, 300);
      return { ok: true };
    }
    this.live.set(t, 'waiting_qr'); this.emit('status', t, { status: 'waiting_qr' });
    let n = 0;
    const tick = () => { n += 1; this.emit('qr', t, `mock-qr-${t}-${n}-${Date.now()}`); };
    tick();
    const iv = setInterval(tick, 15000); this.timers.set(t, iv);
    // Auto "scan" after 8 s so the flow is demonstrable.
    setTimeout(async () => {
      if (this.live.get(t) !== 'waiting_qr') return;
      clearInterval(iv);
      const jid = `9190000${String(Math.floor(10000 + Math.random() * 89999))}@s.whatsapp.net`;
      await WaSession.updateOne({ tenantId: new mongoose.Types.ObjectId(t) }, { $set: { waJid: jid, waName: 'Mock Shop' } });
      this.live.set(t, 'connected'); this.emit('status', t, { status: 'connected', phone: jid.split('@')[0], jid, name: 'Mock Shop' });
    }, 8000);
    return { ok: true };
  }
  async _end(t) { clearInterval(this.timers.get(t)); this.live.delete(t); await releaseLease(t).catch(() => {}); }
  async disconnect(t) { t = String(t); await this._end(t); this.emit('status', t, { status: 'disconnected', note: 'manual' }); }
  async logout(t) {
    t = String(t); await this._end(t);
    await WaSession.updateOne({ tenantId: new mongoose.Types.ObjectId(t) }, { $unset: { credsEnc: 1, waJid: 1, waName: 1 } });
    this.emit('status', t, { status: 'not_linked', note: 'unlinked_by_user' });
  }
  async shutdown() { for (const t of [...this.live.keys()]) await this._end(t); }

  async sendText(t, to, text) {
    if (this.live.get(String(t)) !== 'connected') { const e = new Error('WhatsApp not connected'); e.code = 'NOT_CONNECTED'; throw e; }
    const id = `MOCK${Date.now()}${++this.seq}`;
    const box = this.outbox.get(String(t)) || []; box.push({ to, text, at: Date.now() }); this.outbox.set(String(t), box.slice(-200));
    return id;
  }
  async sendImage(t, to, url, caption) { return this.sendText(t, to, `[image ${url}] ${caption}`); }
  async typing() {}
  /** Dev helper: inject an inbound customer message. */
  simulateInbound(tenantId, phone, text, pushName = 'Test Customer') {
    const d = digits(phone);
    this.emit('message', String(tenantId), { waMessageId: `SIM${Date.now()}${++this.seq}`, jid: `${d}@s.whatsapp.net`, phone: d, pushName, text, type: 'text', timestamp: Date.now() });
  }
  onQr(t, fn) { return this._on('qr', t, fn); }
  onMessage(t, fn) { return this._on('message', t, fn); }
  onStatusChange(t, fn) { return this._on('status', t, fn); }
  _on(ev, t, fn) { const h = (id, ...a) => { if (String(id) === String(t)) fn(...a); }; this.on(ev, h); return () => this.off(ev, h); }
}
