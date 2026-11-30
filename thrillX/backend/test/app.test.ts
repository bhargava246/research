import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';

// Wiring smoke test: no database needed (auth / validation fail before any query).
test('app boots, health ok, auth enforced, bad JSON rejected, headers set', async () => {
  const app = await buildApp();
  const h = await app.inject({ url: '/health' });
  assert.equal(h.statusCode, 200); assert.equal(h.headers['x-content-type-options'], 'nosniff');
  for (const url of ['/trips', '/inbox', '/leads', '/customers', '/analytics/home', '/admin/tenants', '/portal/trip', '/settings']) {
    const r = await app.inject({ url }); assert.equal(r.statusCode, 401, url);
  }
  const bad = await app.inject({ method: 'POST', url: '/auth/otp/request', headers: { 'content-type': 'application/json' }, payload: '{nope' });
  assert.equal(bad.statusCode, 400);
  const val = await app.inject({ method: 'POST', url: '/auth/otp/request', payload: { identifier: 'x' } });
  assert.equal(val.statusCode, 400);
  const f = await app.inject({ url: '/files?k=a&e=1&s=bad' }); assert.equal(f.statusCode, 403);
  await app.close();
});
