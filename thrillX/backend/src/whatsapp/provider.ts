import type { NormalizedMessage, WaStatus } from '../types.js';

/** Provider-agnostic WhatsApp interface (SRS 3.4). Swap BaileysProvider for CloudApiProvider later. */
export interface WhatsAppProvider {
  connect(tenantId: string, opts?: { phone?: string }): Promise<void>; // QR / pairing code surfaced via onStatus
  disconnect(tenantId: string, opts?: { logout?: boolean }): Promise<void>;
  getStatus(tenantId: string): WaStatus;
  sendText(tenantId: string, to: string, text: string): Promise<{ id: string }>;
  sendMedia(tenantId: string, to: string, media: { data: Buffer; mime: string; caption?: string }): Promise<{ id: string }>;
  sendDocument(tenantId: string, to: string, doc: { data: Buffer; mime: string; filename: string; caption?: string }): Promise<{ id: string }>;
  sendTyping(tenantId: string, to: string, ms: number): Promise<void>;
  onMessage(h: (m: NormalizedMessage) => void | Promise<void>): void;
  onStatus(h: (tenantId: string, s: StatusEvent) => void | Promise<void>): void;
  onDelivery?(h: (tenantId: string, waMessageId: string, status: 'sent' | 'delivered' | 'read') => void): void;
  shutdown(): Promise<void>;
}
export interface StatusEvent { status: WaStatus; qr?: string; pairingCode?: string; number?: string; reason?: string }
