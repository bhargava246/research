import 'dotenv/config';
import crypto from 'node:crypto';
import os from 'node:os';

const prod = process.env.NODE_ENV === 'production';

function secret(name, devFallback) {
  const v = process.env[name];
  if (v) return v;
  if (prod) throw new Error(`${name} is required in production`);
  console.warn(`[config] ${name} not set - using an insecure dev value`);
  return devFallback;
}

function encKey() {
  const raw = secret('WA_ENC_KEY', 'dev-only-wa-enc-key-not-for-production');
  // 64 hex chars or base64 of 32 bytes are used directly; anything else is hashed (dev only).
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  try {
    const b = Buffer.from(raw, 'base64');
    if (b.length === 32 && b.toString('base64') === raw) return b;
  } catch {}
  if (prod) throw new Error('WA_ENC_KEY must be 32 bytes (64 hex chars or base64)');
  return crypto.createHash('sha256').update(raw).digest();
}

export const config = {
  prod,
  port: Number(process.env.PORT || 3000),
  mongoUri: process.env.MONGODB_URI || (prod ? (() => { throw new Error('MONGODB_URI is required'); })() : 'mongodb://127.0.0.1:27017'),
  mongoDb: process.env.MONGODB_DB || 'rateorder',
  jwtSecret: secret('JWT_SECRET', 'dev-only-jwt-secret'),
  encKey: encKey(),
  adminEmail: process.env.ADMIN_EMAIL || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean),
  allowSignup: (process.env.ALLOW_SIGNUP ?? 'true') !== 'false',
  countryCode: process.env.DEFAULT_COUNTRY_CODE || '91',
  retentionDays: Number(process.env.TENANT_DELETE_RETENTION_DAYS || 7),
  provider: process.env.WA_PROVIDER || 'baileys',
  workerId: process.env.WORKER_ID || `${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`,
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || 587),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'RateOrder Bot <no-reply@localhost>',
  },
  wa: {
    leaseTtlMs: 30_000,
    leaseHeartbeatMs: 10_000,
    maxQrRefreshes: 5,
    backoffMs: [2000, 5000, 15000, 30000, 60000],
    unknownRetryLimit: 5,
    downAlertAfterMs: 5 * 60_000,
    credsDebounceMs: 1500,
    maxMessageAgeMs: 24 * 3600_000,
  },
};
