import { config } from '../config.js';
import { log } from './util.js';

/** Minimal email abstraction. With SMTP_URL set and `nodemailer` installed, sends real mail; otherwise logs. */
export async function sendEmail(to: string, subject: string, text: string): Promise<void> {
  if (!to) return;
  if (!config.smtpUrl) { log.info(`[email:dev] to=${to} subject="${subject}"\n${text}`); return; }
  try {
    const nm: any = await import('nodemailer' as string);
    const t = (nm.default ?? nm).createTransport(config.smtpUrl);
    await t.sendMail({ from: config.emailFrom, to, subject, text });
  } catch (e) { log.error('email failed', (e as Error).message); }
}
