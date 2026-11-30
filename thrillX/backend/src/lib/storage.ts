import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { encryptBuf, decryptBuf, hmacHex, safeEqualHex } from './crypto.js';
import { HttpError } from './util.js';

/**
 * File storage with two backends (local disk for dev, S3 for prod) and time-limited signed URLs
 * served by the API (SRS 10.3). Keys ending in ".enc" are AES-256-GCM encrypted at rest.
 */
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']);
export const MAX_BYTES = 10 * 1024 * 1024;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf' };

export function validateUpload(mime: string, size: number) {
  if (!ALLOWED.has(mime)) throw new HttpError(415, 'Only JPG, PNG, WEBP, HEIC and PDF files are allowed');
  if (size > MAX_BYTES) throw new HttpError(413, 'File too large (max 10 MB)');
}
/** Light magic-byte check (defence against mislabeled uploads). */
export function sniffMime(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.subarray(0, 4).toString() === '%PDF') return 'application/pdf';
  if (buf.subarray(4, 8).toString() === 'ftyp') return 'image/heic';
  return null;
}

let s3: any;
async function s3client() {
  if (s3) return s3;
  const mod: any = await import('@aws-sdk/client-s3' as string).catch(() => {
    throw new Error('STORAGE_PROVIDER=s3 requires: npm i @aws-sdk/client-s3');
  });
  s3 = { sdk: mod, c: new mod.S3Client({ region: config.storage.region }) };
  return s3;
}
const localPath = (key: string) => {
  const root = resolve(config.storage.dir);
  const p = resolve(root, key);
  if (!p.startsWith(root + sep)) throw new HttpError(400, 'Bad key');
  return p;
};

export async function putFile(buf: Buffer, opts: { prefix: string; mime: string; encrypt?: boolean }): Promise<string> {
  const key = `${opts.prefix}/${randomUUID()}.${EXT[opts.mime] ?? 'bin'}${opts.encrypt ? '.enc' : ''}`;
  const body = opts.encrypt ? encryptBuf(buf) : buf;
  if (config.storage.provider === 's3') {
    const { sdk, c } = await s3client();
    await c.send(new sdk.PutObjectCommand({ Bucket: config.storage.bucket, Key: key, Body: body, ServerSideEncryption: 'AES256' }));
  } else {
    const p = localPath(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, body);
  }
  return key;
}
export async function getFile(key: string): Promise<Buffer> {
  let raw: Buffer;
  if (config.storage.provider === 's3') {
    const { sdk, c } = await s3client();
    const r = await c.send(new sdk.GetObjectCommand({ Bucket: config.storage.bucket, Key: key }));
    raw = Buffer.from(await r.Body.transformToByteArray());
  } else raw = await readFile(localPath(key));
  return key.endsWith('.enc') ? decryptBuf(raw) : raw;
}
export async function deleteFile(key: string) {
  if (config.storage.provider === 's3') {
    const { sdk, c } = await s3client();
    await c.send(new sdk.DeleteObjectCommand({ Bucket: config.storage.bucket, Key: key }));
  } else await unlink(localPath(key)).catch(() => {});
}

/** Time-limited signed URL, served by GET /files. */
export function signedUrl(key: string, ttlSec = 600, name?: string): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = hmacHex(config.jwtSecret, `${key}|${exp}`);
  const q = new URLSearchParams({ k: key, e: String(exp), s: sig });
  if (name) q.set('n', name);
  return `${config.publicApiUrl}/files?${q}`;
}
export function verifySigned(k: string, e: string, s: string): boolean {
  if (!k || !e || !s || Number(e) < Date.now() / 1000) return false;
  return safeEqualHex(hmacHex(config.jwtSecret, `${k}|${e}`), s);
}
export const mimeOfKey = (key: string) => {
  const ext = key.replace(/\.enc$/, '').split('.').pop();
  return ({ jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', pdf: 'application/pdf' } as Record<string, string>)[ext ?? ''] ?? 'application/octet-stream';
};
