import { config } from '../config.js';
import { decrypt } from '../lib/crypto.js';
import { hmacHex, safeEqualHex } from '../lib/crypto.js';
import type { Tenant } from '../types.js';

export interface PayLinkReq { amountPaise: number; referenceId: string; description: string; customer: { name?: string; phone: string }; expiresAt: Date; callbackUrl?: string }
export interface PayLink { linkId: string; url: string }
export interface PaymentGateway {
  name: string;
  createLink(r: PayLinkReq): Promise<PayLink>;
  /** Verify raw-body webhook signature */
  verifyWebhook(raw: string, signature: string): boolean;
  /** Reconcile: fetch link status from gateway (late/missed webhooks) */
  fetchLinkStatus(linkId: string): Promise<{ paid: boolean; amountPaise?: number; paymentId?: string }>;
}

class MockGateway implements PaymentGateway {
  name = 'mock';
  constructor(private secret: string) {}
  async createLink(r: PayLinkReq): Promise<PayLink> {
    const linkId = 'mock_' + r.referenceId;
    return { linkId, url: `${config.publicApiUrl}/mock-pay/${r.referenceId}` };
  }
  verifyWebhook(raw: string, sig: string) { return safeEqualHex(hmacHex(this.secret, raw), sig); }
  async fetchLinkStatus() { return { paid: false }; }
}

class RazorpayGateway implements PaymentGateway {
  name = 'razorpay';
  constructor(private keyId: string, private keySecret: string, private webhookSecret: string) {}
  private auth() { return 'Basic ' + Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64'); }
  async createLink(r: PayLinkReq): Promise<PayLink> {
    const res = await fetch('https://api.razorpay.com/v1/payment_links', {
      method: 'POST', headers: { Authorization: this.auth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: r.amountPaise, currency: 'INR', reference_id: r.referenceId, description: r.description,
        customer: { name: r.customer.name, contact: '+' + r.customer.phone }, notify: { sms: false, email: false },
        expire_by: Math.floor(r.expiresAt.getTime() / 1000), callback_url: r.callbackUrl, callback_method: r.callbackUrl ? 'get' : undefined,
      }),
    });
    if (!res.ok) throw new Error(`Razorpay create link failed: ${res.status} ${await res.text()}`);
    const j: any = await res.json();
    return { linkId: j.id, url: j.short_url };
  }
  verifyWebhook(raw: string, sig: string) { return safeEqualHex(hmacHex(this.webhookSecret, raw), sig); }
  async fetchLinkStatus(linkId: string) {
    const res = await fetch(`https://api.razorpay.com/v1/payment_links/${linkId}`, { headers: { Authorization: this.auth() } });
    if (!res.ok) throw new Error(`Razorpay fetch failed: ${res.status}`);
    const j: any = await res.json();
    return { paid: j.status === 'paid', amountPaise: j.amount_paid, paymentId: j.payments?.[0]?.payment_id };
  }
}

/** Per-tenant gateway (organiser's own Razorpay account), falling back to platform defaults. */
export function gatewayFor(tenant: Tenant): PaymentGateway {
  const g = tenant.settings.paymentGateway;
  const provider = g?.provider ?? config.payment.provider;
  if (provider === 'razorpay') {
    const keyId = g?.keyId || config.payment.keyId;
    const secret = g?.keySecretEnc ? decrypt(g.keySecretEnc) : config.payment.keySecret;
    const wh = g?.webhookSecretEnc ? decrypt(g.webhookSecretEnc) : config.payment.webhookSecret;
    if (!keyId || !secret) throw new Error('Razorpay keys are not configured (Settings → Payments)');
    return new RazorpayGateway(keyId, secret, wh);
  }
  return new MockGateway(config.payment.webhookSecret);
}
