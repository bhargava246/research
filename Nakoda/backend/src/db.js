import mongoose from 'mongoose';
import { config } from './config.js';
import { logger } from './logger.js';
import * as models from './models/index.js';

export async function connectDb() {
  mongoose.set('strictQuery', true);
  await mongoose.connect(config.mongoUri, {
    dbName: config.mongoDb,
    maxPoolSize: 20,
    serverSelectionTimeoutMS: 15000,
  });
  // Build indexes (unique de-dup index on messages, order numbers, etc.)
  await Promise.all(Object.values(models).filter((x) => x?.init).map((x) => x.init()));
  logger.info({ db: config.mongoDb }, 'MongoDB connected');
}

export async function disconnectDb() {
  await mongoose.disconnect();
}

export async function withTxn(fn) {
  const s = await mongoose.startSession();
  try {
    let out;
    await s.withTransaction(async () => { out = await fn(s); });
    return out;
  } finally {
    s.endSession();
  }
}

export const isTxnUnsupported = (e) =>
  e?.code === 20 || /Transaction numbers are only allowed|replica set|IllegalOperation/i.test(e?.message || '');
