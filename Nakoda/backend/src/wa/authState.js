import { initAuthCreds, proto, BufferJSON } from '@whiskeysockets/baileys';
import mongoose from 'mongoose';
import { WaSession, WaKey } from '../models/index.js';
import { encryptJson, decryptJson } from '../crypto.js';
import { isTxnUnsupported } from '../db.js';
import { config } from '../config.js';
import { logger } from '../logger.js';

/**
 * MongoDB-backed Baileys auth state (SRS 8.2, WP-1..WP-6).
 * - creds -> wa_sessions.credsEnc, signal keys -> wa_keys.valueEnc, both AES-256-GCM encrypted with tenant-bound AAD.
 * - creds writes are debounced (<= credsDebounceMs) and flushed on demand / shutdown.
 * - key writes are applied atomically (transaction on replica sets, as on Atlas).
 */
export async function useMongoAuthState(tenantId) {
  const tid = String(tenantId);
  const _id = new mongoose.Types.ObjectId(tid);
  const aad = tid;

  const row = await WaSession.findOne({ tenantId: _id }).select('credsEnc').lean();
  const creds = row?.credsEnc ? decryptJson(row.credsEnc, aad) : initAuthCreds();

  let disposed = false;
  let timer = null;
  let dirty = false;

  const writeCreds = async () => {
    if (disposed) return;
    dirty = false;
    await WaSession.updateOne({ tenantId: _id }, { $set: { credsEnc: encryptJson(creds, aad) } }, { upsert: true });
  };

  const saveCreds = async () => {
    if (disposed) return;
    dirty = true;
    if (timer) return;
    timer = setTimeout(async () => {
      timer = null;
      try { await writeCreds(); } catch (e) { logger.error({ tenantId: tid, err: e.message }, 'creds persist failed'); }
    }, config.wa.credsDebounceMs);
  };

  const flush = async () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (dirty && !disposed) await writeCreds();
  };

  const applyOps = async (ops) => {
    if (!ops.length || disposed) return;
    const s = await mongoose.startSession();
    try {
      await s.withTransaction(() => WaKey.bulkWrite(ops, { session: s }));
    } catch (e) {
      if (!isTxnUnsupported(e)) throw e;
      await WaKey.bulkWrite(ops); // standalone dev server fallback
    } finally {
      s.endSession();
    }
  };

  const keys = {
    get: async (type, ids) => {
      const out = {};
      if (!ids.length) return out;
      const docs = await WaKey.find({ tenantId: _id, keyType: type, keyId: { $in: ids } }).lean();
      for (const d of docs) {
        let v = decryptJson(d.valueEnc, aad);
        if (type === 'app-state-sync-key' && v) v = proto.Message.AppStateSyncKeyData.fromObject(v);
        out[d.keyId] = v;
      }
      return out;
    },
    set: async (data) => {
      const ops = [];
      for (const type of Object.keys(data)) {
        for (const id of Object.keys(data[type])) {
          const v = data[type][id];
          const filter = { tenantId: _id, keyType: type, keyId: id };
          ops.push(v
            ? { updateOne: { filter, update: { $set: { valueEnc: encryptJson(v, aad) } }, upsert: true } }
            : { deleteOne: { filter } });
        }
      }
      await applyOps(ops);
    },
    clear: async () => { await WaKey.deleteMany({ tenantId: _id }); },
  };

  return {
    state: { creds, keys },
    saveCreds,
    flush,
    get registered() { return !!creds.registered; },
    /** Stop all writes (after logout / unlink) so nothing resurrects deleted credentials. */
    dispose: () => { disposed = true; if (timer) clearTimeout(timer); timer = null; },
  };
}

/** Delete every trace of a tenant's WhatsApp credentials and keys. */
export async function wipeAuth(tenantId) {
  const _id = new mongoose.Types.ObjectId(String(tenantId));
  await WaKey.deleteMany({ tenantId: _id });
  await WaSession.updateOne({ tenantId: _id }, { $unset: { credsEnc: 1, waJid: 1, waName: 1 } });
}

export { BufferJSON };
