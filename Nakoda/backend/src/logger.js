import pino from 'pino';
// Auth data, QR strings and credentials must never be logged (WP-6, 12.4).
export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: { paths: ['*.creds', '*.credsEnc', '*.valueEnc', '*.qr', '*.password', '*.passwordHash', 'req.headers.authorization'], censor: '[redacted]' },
});
