import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { config } from './config.js';
import { logger } from './logger.js';
import { connectDb, disconnectDb } from './db.js';
import { User } from './models/index.js';
import { hub } from './wa/hub.js';
import { handleInbound } from './bot/engine.js';
import { createAlert, emailOwners, flushPendingNotifications } from './services/notify.js';
import { purgeDueTenants } from './services/tenantAdmin.js';
import { Tenant } from './models/index.js';
import { tenantUser, wrap } from './middleware/auth.js';
import authRoutes from './routes/auth.js';
import tenantRoutes from './routes/tenant.js';
import waRoutes from './routes/whatsapp.js';
import adminRoutes from './routes/admin.js';
import { z } from 'zod';

async function seedAdmin() {
  if (!config.adminEmail || !config.adminPassword) return;
  if (await User.exists({ role: 'admin' })) return;
  await User.create({ email: config.adminEmail, name: 'Platform Admin', role: 'admin', passwordHash: await bcrypt.hash(config.adminPassword, 11) });
  logger.info({ email: config.adminEmail }, 'platform admin created');
}

export function buildApp() {
  const app = express();
  app.set('trust proxy', 1);
  // API only: the dashboard is a separate project (../frontend). Cross-origin access is limited to CORS_ORIGINS.
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors({ origin: config.corsOrigins.length ? config.corsOrigins : false, maxAge: 600 }));
  app.use(express.json({ limit: '2mb' }));

  app.get('/healthz', (req, res) => res.json({ ok: true, worker: config.workerId, sockets: hub.provider?.activeTenants().length ?? 0 }));
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/whatsapp', waRoutes);
  app.use('/api/tenants/:tenantId/whatsapp', waRoutes);
  app.use('/api', tenantRoutes);

  if (config.provider === 'mock') { // dev simulator: pretend a customer is chatting with this tenant's bot
    app.post('/api/dev/simulate', tenantUser, wrap(async (req, res) => {
      const b = z.object({ phone: z.string().min(8).max(15), text: z.string().max(1000), name: z.string().optional() }).parse(req.body);
      hub.provider.simulateInbound(req.tid, b.phone, b.text, b.name);
      res.json({ ok: true });
    }));
    app.get('/api/dev/outbox', tenantUser, (req, res) => res.json({ items: hub.provider.outbox.get(String(req.tid)) || [] }));
  }

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ZodError) return res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') });
    if (err?.code === 11000) return res.status(409).json({ error: 'Duplicate value' });
    logger.error({ err: err.stack || err.message, path: req.path }, 'request failed');
    res.status(err.status || 500).json({ error: config.prod ? 'Internal error' : err.message });
  });
  return app;
}

async function main() {
  await connectDb();
  await seedAdmin();

  hub.init().setHandlers({
    inbound: handleInbound,
    alert: async (tenantId, { type, title, body, email }) => {
      await createAlert(tenantId, { type, title, body, link: '#/whatsapp' });
      if (email) { const t = await Tenant.findById(tenantId).lean(); if (t) await emailOwners(t, `${title} - ${t.name}`, body); }
    },
  });

  const app = buildApp();
  const server = app.listen(config.port, () => logger.info({ port: config.port, provider: config.provider, worker: config.workerId }, 'server listening'));
  await hub.start();

  const sched = setInterval(() => {
    flushPendingNotifications().catch((e) => logger.error({ err: e.message }, 'notify flush'));
    purgeDueTenants().catch((e) => logger.error({ err: e.message }, 'purge'));
  }, 60_000);

  let closing = false;
  const shutdown = async (sig) => {
    if (closing) return; closing = true;
    logger.info({ sig }, 'shutting down (sessions kept, not logged out)');
    clearInterval(sched);
    server.close();
    try { await hub.shutdown(); await disconnectDb(); } catch (e) { logger.error({ err: e.message }, 'shutdown error'); }
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.on('unhandledRejection', (e) => logger.error({ err: e?.stack || String(e) }, 'unhandledRejection'));
  main().catch((e) => { logger.fatal({ err: e.stack || e.message }, 'startup failed'); process.exit(1); });
}
