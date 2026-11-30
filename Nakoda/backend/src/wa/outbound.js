import mongoose from 'mongoose';
import { Message, Tenant, defaultSettings } from '../models/index.js';
import { logger } from '../logger.js';
import { sleep, rand, phoneFromJid } from '../util.js';
import { EventEmitter } from 'node:events';

const MIN_GAP_MS = 1000;       // AB-3: <= 1 message / second / tenant
const MAX_ATTEMPTS = 3;        // FR-W11
const PAUSE_AFTER_FAILURES = 5; // AB-7

/** Per-tenant outbound queue with rate limiting, human-like typing delay, retries and delivery recording. */
export class Outbound extends EventEmitter {
  constructor(provider) {
    super();
    this.provider = provider;
    this.state = new Map();
    this.settingsCache = new Map();
  }

  _st(t) {
    if (!this.state.has(t)) this.state.set(t, { q: [], running: false, paused: false, failures: 0, lastSent: 0 });
    return this.state.get(t);
  }

  async _settings(t) {
    const c = this.settingsCache.get(t);
    if (c && Date.now() - c.at < 30_000) return c.v;
    const doc = await Tenant.findById(t).select('settings').lean();
    const v = { ...defaultSettings(), ...(doc?.settings || {}) };
    this.settingsCache.set(t, { at: Date.now(), v });
    return v;
  }
  invalidate(t) { this.settingsCache.delete(String(t)); }

  isPaused(t) { return this._st(String(t)).paused; }
  resume(t) { const s = this._st(String(t)); s.paused = false; s.failures = 0; this._pump(String(t)); }
  pause(t) { this._st(String(t)).paused = true; }

  /** job: { to, text, kind: 'bot'|'owner'|'human'|'system', humanDelay, imageUrl } -> Promise<{ok, waMessageId?, error?}> */
  enqueue(tenantId, job) {
    const t = String(tenantId);
    return new Promise((resolve) => {
      const st = this._st(t);
      st.q.push({ ...job, resolve, attempts: 0 });
      this._pump(t);
    });
  }

  async _pump(t) {
    const st = this._st(t);
    if (st.running) return;
    st.running = true;
    try {
      while (st.q.length) {
        const job = st.q[0];
        const exempt = job.kind === 'owner' || job.kind === 'system';
        if (st.paused && !exempt) { st.q.shift(); job.resolve({ ok: false, error: 'outbound_paused' }); continue; }
        const res = await this._deliver(t, job, st, exempt);
        if (res.retry) { await sleep(res.retry); continue; }
        st.q.shift();
        job.resolve(res);
      }
    } finally { st.running = false; }
  }

  async _capReached(t, settings) {
    const _id = new mongoose.Types.ObjectId(t);
    const now = Date.now();
    const [h, d] = await Promise.all([
      Message.countDocuments({ tenantId: _id, direction: 'out', kind: { $in: ['bot', 'human'] }, createdAt: { $gte: new Date(now - 3600_000) } }),
      Message.countDocuments({ tenantId: _id, direction: 'out', kind: { $in: ['bot', 'human'] }, createdAt: { $gte: new Date(now - 86400_000) } }),
    ]);
    return h >= settings.maxPerHour || d >= settings.maxPerDay;
  }

  async _deliver(t, job, st, exempt) {
    const settings = await this._settings(t);
    if (!exempt && (await this._capReached(t, settings))) {
      await this._record(t, job, { status: 'failed', error: 'rate_cap_reached' });
      return { ok: false, error: 'rate_cap_reached' };
    }
    const gap = Date.now() - st.lastSent;
    if (gap < MIN_GAP_MS) await sleep(MIN_GAP_MS - gap);
    try {
      if (job.humanDelay && settings.humanDelay) await this.provider.typing?.(t, job.to, rand(1000, 3000));
      const id = job.imageUrl
        ? await this.provider.sendImage(t, job.to, job.imageUrl, job.text)
        : await this.provider.sendText(t, job.to, job.text);
      st.lastSent = Date.now();
      st.failures = 0;
      await this._record(t, job, { status: 'sent', waMessageId: id });
      return { ok: true, waMessageId: id };
    } catch (e) {
      job.attempts += 1;
      st.failures += 1;
      logger.warn({ tenantId: t, err: e.message, attempt: job.attempts }, 'send failed');
      if (st.failures >= PAUSE_AFTER_FAILURES && !st.paused) {
        st.paused = true;
        this.emit('paused', t, e.message);
      }
      if (job.attempts < MAX_ATTEMPTS && e.code !== 'NOT_CONNECTED' && !st.paused) return { retry: 1000 * 3 ** (job.attempts - 1) };
      await this._record(t, job, { status: 'failed', error: e.message });
      return { ok: false, error: e.message };
    }
  }

  async _record(t, job, { status, waMessageId, error }) {
    try {
      await Message.create({
        tenantId: t, waMessageId, direction: 'out', jid: job.to, phone: phoneFromJid(job.to),
        body: job.text, type: job.imageUrl ? 'image' : 'text', kind: job.kind || 'bot', status, error,
      });
    } catch (e) { if (e.code !== 11000) logger.error({ err: e.message }, 'record outbound failed'); }
  }
}
