import { EventEmitter } from 'node:events';
import type { WhatsAppProvider, StatusEvent } from './provider.js';
import type { NormalizedMessage, WaStatus } from '../types.js';
import { log } from '../lib/util.js';

/** In-memory provider for development, tests and the "Test the bot" flow. Simulates link + messages. */
export class MockProvider implements WhatsAppProvider {
  private status = new Map<string, WaStatus>();
  private ev = new EventEmitter();
  sent: { tenantId: string; to: string; kind: string; text?: string }[] = [];
  async connect(t: string, opts?: { phone?: string }) {
    this.status.set(t, 'qr');
    this.ev.emit('status', t, { status: 'qr', qr: `mock-qr-${t}-${Date.now()}`, pairingCode: opts?.phone ? 'MOCK-1234' : undefined } satisfies StatusEvent);
    // Auto-"scan" after a few seconds to make dev flow work.
    setTimeout(() => { this.status.set(t, 'connected'); this.ev.emit('status', t, { status: 'connected', number: opts?.phone ?? '910000000000' }); }, 4000);
  }
  async disconnect(t: string) { this.status.set(t, 'disconnected'); this.ev.emit('status', t, { status: 'disconnected' }); }
  getStatus(t: string) { return this.status.get(t) ?? 'disconnected'; }
  private rec(tenantId: string, to: string, kind: string, text?: string) { this.sent.push({ tenantId, to, kind, text }); log.info(`[mock-wa] ${tenantId} -> ${to} (${kind}) ${text ?? ''}`); return { id: `MOCK${Date.now()}${Math.random().toString(36).slice(2, 8)}` }; }
  async sendText(t: string, to: string, text: string) { return this.rec(t, to, 'text', text); }
  async sendMedia(t: string, to: string, m: { caption?: string }) { return this.rec(t, to, 'media', m.caption); }
  async sendDocument(t: string, to: string, d: { filename: string }) { return this.rec(t, to, 'document', d.filename); }
  async sendTyping() {}
  onMessage(h: (m: NormalizedMessage) => void) { this.ev.on('message', h); }
  onStatus(h: (t: string, s: StatusEvent) => void) { this.ev.on('status', h); }
  /** Test hook / dev endpoint: simulate an inbound message. */
  inject(m: NormalizedMessage) { this.ev.emit('message', m); }
  async shutdown() {}
}
