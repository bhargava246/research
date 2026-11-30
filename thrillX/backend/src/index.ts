import { config } from './config.js';
import { connectDb, closeDb } from './db.js';
import { buildApp } from './app.js';
import { log } from './lib/util.js';
import { startGateway, stopGateway } from './worker/gateway.js';
import { startWorker, stopWorker } from './worker/scheduler.js';
import type { WhatsAppProvider } from './whatsapp/provider.js';
import { MockProvider } from './whatsapp/mock.js';

async function makeProvider(): Promise<WhatsAppProvider> {
  if (config.waProvider === 'baileys') {
    const { BaileysProvider } = await import('./whatsapp/baileys.js');
    return new BaileysProvider();
  }
  return new MockProvider();
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    if (config.jwtSecret.startsWith('dev-')) throw new Error('Set JWT_SECRET in production');
    if (!process.env.DATA_KEY) throw new Error('Set DATA_KEY (64 hex chars) in production');
    if (config.devOtpEcho) throw new Error('DEV_OTP_ECHO must be false in production');
  }
  await connectDb();
  const roles = config.role === 'all' ? ['api', 'gateway', 'worker'] : [config.role];
  let provider: WhatsAppProvider | undefined;
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  if (roles.includes('api')) {
    app = await buildApp();
    await app.listen({ port: config.port, host: '0.0.0.0' });
    log.info(`API listening on :${config.port}`);
  }
  if (roles.includes('gateway')) { provider = await makeProvider(); await startGateway(provider); }
  if (roles.includes('worker')) await startWorker();

  const shutdown = async () => {
    log.info('Shutting down…');
    stopGateway(); stopWorker();
    await provider?.shutdown().catch(() => {});
    await app?.close().catch(() => {});
    await closeDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
}
main().catch((e) => { log.error(e); process.exit(1); });
