import { createHash } from 'node:crypto';

const e = (k: string, d = '') => process.env[k] ?? d;

export const config = {
  port: Number(e('PORT', '4000')),
  role: e('ROLE', 'all') as 'all' | 'api' | 'gateway' | 'worker',
  publicApiUrl: e('PUBLIC_API_URL', 'http://localhost:4000'),
  dashboardUrl: e('DASHBOARD_URL', 'http://localhost:5173'),
  jwtSecret: e('JWT_SECRET', 'dev-insecure-secret-change-me'),
  dataKey: (() => {
    const k = e('DATA_KEY');
    if (/^[0-9a-f]{64}$/i.test(k)) return Buffer.from(k, 'hex');
    // Dev fallback: derive from JWT secret. Production must set DATA_KEY.
    return createHash('sha256').update('dev-data-key:' + e('JWT_SECRET', 'dev')).digest();
  })(),
  mongoUri: e('MONGODB_URI'),
  mongoDb: e('MONGODB_DB', 'tripdesk'),
  waProvider: e('WA_PROVIDER', 'mock') as 'mock' | 'baileys',
  llm: {
    provider: e('LLM_PROVIDER', 'none') as 'none' | 'gemini' | 'openai',
    geminiKey: e('GEMINI_API_KEY'),
    geminiModel: e('GEMINI_MODEL', 'gemini-2.0-flash'),
    openaiKey: e('OPENAI_API_KEY'),
    openaiModel: e('OPENAI_MODEL', 'gpt-4o-mini'),
  },
  payment: {
    provider: e('PAYMENT_PROVIDER', 'mock') as 'mock' | 'razorpay',
    keyId: e('RAZORPAY_KEY_ID'),
    keySecret: e('RAZORPAY_KEY_SECRET'),
    webhookSecret: e('RAZORPAY_WEBHOOK_SECRET', 'dev-webhook-secret'),
  },
  storage: {
    provider: e('STORAGE_PROVIDER', 'local') as 'local' | 's3',
    dir: e('STORAGE_DIR', './uploads'),
    bucket: e('S3_BUCKET'),
    region: e('S3_REGION', 'ap-south-1'),
  },
  smtpUrl: e('SMTP_URL'),
  emailFrom: e('EMAIL_FROM', 'alerts@tripdesk.local'),
  platformAdminEmail: e('PLATFORM_ADMIN_EMAIL').toLowerCase(),
  devOtpEcho: e('DEV_OTP_ECHO', 'true') === 'true',
  // Anti-ban defaults (SRS 4.4)
  antiBan: {
    minGapMs: Number(e('WA_MIN_GAP_MS', '3000')),
    delayMinMs: Number(e('WA_DELAY_MIN_MS', '1200')),
    delayMaxMs: Number(e('WA_DELAY_MAX_MS', '4500')),
    replyWindowHours: Number(e('WA_REPLY_WINDOW_HOURS', '24')),
    warmupDays: 14,
    warmupCap: 40,
    normalCap: 250,
  },
  holdMinutes: Number(e('SEAT_HOLD_MINUTES', '30')),
  quietHours: { start: 22, end: 8 }, // IST, local to organiser's tz (simplified)
};

export const isProd = process.env.NODE_ENV === 'production';
