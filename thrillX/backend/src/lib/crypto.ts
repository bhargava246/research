import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { config } from '../config.js';

/** AES-256-GCM. Output: base64(iv|tag|ciphertext). Used for WA auth state, ID numbers, documents. */
export function encrypt(plain: string | Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', config.dataKey, iv);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
export function decryptToBuffer(b64: string): Buffer {
  const raw = Buffer.from(b64, 'base64');
  const d = createDecipheriv('aes-256-gcm', config.dataKey, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
}
export const decrypt = (b64: string) => decryptToBuffer(b64).toString('utf8');

export function encryptBuf(buf: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', config.dataKey, iv);
  const ct = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}
export function decryptBuf(raw: Buffer): Buffer {
  const d = createDecipheriv('aes-256-gcm', config.dataKey, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
}

export const hmacHex = (secret: string, body: string | Buffer) =>
  createHmac('sha256', secret).update(body).digest('hex');

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8'), bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const token = (bytes = 24) => randomBytes(bytes).toString('base64url');
export const otpCode = () => String(Math.floor(100000 + Math.random() * 900000));

/** Mask an ID number for list views: ****1234 */
export const maskId = (s?: string) => (s ? '*'.repeat(Math.max(0, s.length - 4)) + s.slice(-4) : '');
