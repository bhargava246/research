import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { config, isProd } from './config.js';
import { HttpError } from './lib/util.js';
import { installErrorHandler } from './routes/helpers.js';
import { authRoutes } from './routes/auth.js';
import { orgRoutes } from './routes/org.js';
import { tripRoutes } from './routes/trips.js';
import { crmRoutes } from './routes/crm.js';
import { analyticsRoutes } from './routes/analytics.js';
import { portalRoutes } from './routes/portal.js';
import { systemRoutes } from './routes/system.js';

export async function buildApp() {
  const app = Fastify({ logger: { level: isProd ? 'info' : 'warn' }, trustProxy: true, bodyLimit: 2 * 1024 * 1024 });
  await app.register(cors, { origin: [config.dashboardUrl, /^http:\/\/localhost:\d+$/], credentials: true, methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] });
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 10 } });

  // Keep the raw body of JSON requests (needed to verify payment webhook signatures).
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as any).rawBody = body;
    if (!body) return done(null, {});
    try { done(null, JSON.parse(body as string)); } catch { done(new HttpError(400, 'Invalid JSON'), undefined); }
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer').header('x-frame-options', 'DENY');
  });

  // Tiny in-memory rate limiter for unauthenticated sensitive endpoints (per IP).
  const hits = new Map<string, { n: number; reset: number }>();
  app.addHook('onRequest', async (req) => {
    if (!/^\/(auth\/otp|portal\/otp)/.test(req.url)) return;
    const k = `${req.ip}:${req.url.split('?')[0]}`; const now = Date.now(); const h = hits.get(k);
    if (!h || h.reset < now) { hits.set(k, { n: 1, reset: now + 60_000 }); return; }
    if (++h.n > 15) throw new HttpError(429, 'Too many requests');
  });
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, 60_000).unref();

  installErrorHandler(app);
  await app.register(systemRoutes);
  await app.register(authRoutes);
  await app.register(orgRoutes);
  await app.register(tripRoutes);
  await app.register(crmRoutes);
  await app.register(analyticsRoutes);
  await app.register(portalRoutes);
  return app;
}
