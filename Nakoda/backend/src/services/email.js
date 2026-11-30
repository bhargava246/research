import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { logger } from '../logger.js';

let transporter = null;
const enabled = () => !!config.smtp.host;

/** Email backup channel (FR-10, WC-8). Silently disabled when SMTP_HOST is not configured. */
export async function sendEmail({ to, subject, text }) {
  if (!enabled() || !to) { logger.info({ subject }, 'email not sent (SMTP disabled or no recipient)'); return false; }
  try {
    transporter ||= nodemailer.createTransport({
      host: config.smtp.host, port: config.smtp.port, secure: config.smtp.port === 465,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    });
    await transporter.sendMail({ from: config.smtp.from, to, subject, text });
    return true;
  } catch (e) { logger.error({ err: e.message }, 'email failed'); return false; }
}
