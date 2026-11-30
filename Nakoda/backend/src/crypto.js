import crypto from 'node:crypto';
import { BufferJSON } from '@whiskeysockets/baileys';
import { config } from './config.js';

// Layout: iv(12) | tag(16) | ciphertext. AAD binds the blob to a tenant so rows cannot be swapped across tenants.
export function encrypt(plain, aad = '') {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', config.encKey, iv);
  c.setAAD(Buffer.from(String(aad)));
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

/** Normalise Buffer / BSON Binary / Uint8Array (as returned by lean queries) to a Buffer. */
export function toBuf(v) {
  if (Buffer.isBuffer(v)) return v;
  if (v && typeof v.value === 'function') return Buffer.from(v.value());
  return Buffer.from(v?.buffer ?? v);
}

export function decrypt(buf, aad = '') {
  const b = toBuf(buf);
  const d = crypto.createDecipheriv('aes-256-gcm', config.encKey, b.subarray(0, 12));
  d.setAAD(Buffer.from(String(aad)));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

export const encryptJson = (obj, aad) => encrypt(JSON.stringify(obj, BufferJSON.replacer), aad);
export const decryptJson = (buf, aad) => JSON.parse(decrypt(buf, aad), BufferJSON.reviver);
