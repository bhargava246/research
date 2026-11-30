import { MongoClient, type Collection, type Db, type Document, type Filter, ObjectId } from 'mongodb';
import { config } from './config.js';
import type * as T from './types.js';
import { log } from './lib/util.js';

let client: MongoClient;
let db: Db;

export async function connectDb(): Promise<Db> {
  if (db) return db;
  if (!config.mongoUri) throw new Error('MONGODB_URI is not set. Provide your MongoDB Atlas connection string in backend/.env');
  client = new MongoClient(config.mongoUri, { maxPoolSize: 20, serverSelectionTimeoutMS: 15000 });
  await client.connect();
  db = client.db(config.mongoDb);
  await ensureIndexes();
  log.info('MongoDB Atlas connected:', config.mongoDb);
  return db;
}
export const rawDb = () => db;
export const closeDb = () => client?.close();
export const getClient = () => client;

const c = <D extends Document>(name: string) => () => db.collection<D>(name);
export const col = {
  tenants: c<T.Tenant>('tenants'), users: c<T.User>('users'), sessions: c<T.WaSession>('whatsapp_sessions'),
  customers: c<T.Customer>('customers'), conversations: c<T.Conversation>('conversations'), messages: c<T.Message>('messages'),
  leads: c<T.Lead>('leads'), trips: c<T.Trip>('trips'), faqs: c<T.Faq>('faqs'), bookings: c<T.Booking>('bookings'),
  travelers: c<T.TravelerProfile>('travelers'), payments: c<T.Payment>('payments'), refunds: c<T.Refund>('refunds'),
  documents: c<T.Doc>('documents'), rooms: c<T.Room>('rooms'), expenses: c<T.Expense>('expenses'), photos: c<T.Photo>('photos'),
  templates: c<T.Template>('templates'), scheduled: c<T.ScheduledMessage>('scheduled_messages'), broadcasts: c<T.Broadcast>('broadcasts'),
  audit: c<T.AuditLog>('audit_logs'), otps: c<T.Otp>('otps'), refresh: c<T.RefreshToken>('refresh_tokens'),
  inbound: c<T.InboundQueueItem>('inbound_queue'), outbound: c<T.OutboundQueueItem>('outbound_queue'),
  commands: c<T.GatewayCommand>('gateway_commands'), webhooks: c<T.WebhookEvent>('webhook_events'),
  unanswered: c<T.UnansweredQuestion>('unanswered_questions'),
};

async function ensureIndexes() {
  await Promise.all([
    col.users().createIndex({ email: 1 }, { unique: true, sparse: true }),
    col.users().createIndex({ phone: 1 }, { unique: true, sparse: true }),
    col.users().createIndex({ tenant_id: 1 }),
    col.sessions().createIndex({ tenant_id: 1 }, { unique: true }),
    col.customers().createIndex({ tenant_id: 1, phone: 1 }, { unique: true }),
    col.customers().createIndex({ tenant_id: 1, tags: 1 }),
    col.conversations().createIndex({ tenant_id: 1, customer_id: 1 }, { unique: true }),
    col.conversations().createIndex({ tenant_id: 1, last_message_at: -1 }),
    col.messages().createIndex({ tenant_id: 1, wa_message_id: 1 }, { unique: true, partialFilterExpression: { wa_message_id: { $type: 'string' } } }),
    col.messages().createIndex({ conversation_id: 1, timestamp: 1 }),
    col.leads().createIndex({ tenant_id: 1, stage: 1 }),
    col.leads().createIndex({ tenant_id: 1, customer_id: 1 }),
    col.trips().createIndex({ tenant_id: 1, status: 1, start_date: 1 }),
    col.trips().createIndex({ portalCode: 1 }, { unique: true }),
    col.bookings().createIndex({ trip_id: 1, status: 1 }),
    col.bookings().createIndex({ tenant_id: 1, customer_id: 1 }),
    col.bookings().createIndex({ portalToken: 1 }, { unique: true }),
    col.bookings().createIndex({ status: 1, hold_expires_at: 1 }),
    col.travelers().createIndex({ booking_id: 1 }),
    col.travelers().createIndex({ trip_id: 1 }),
    col.payments().createIndex({ booking_id: 1 }),
    col.payments().createIndex({ gateway_link_id: 1 }, { sparse: true }),
    col.documents().createIndex({ trip_id: 1, status: 1 }),
    col.rooms().createIndex({ trip_id: 1 }),
    col.expenses().createIndex({ trip_id: 1 }),
    col.photos().createIndex({ trip_id: 1, status: 1 }),
    col.scheduled().createIndex({ send_at: 1, status: 1 }),
    col.scheduled().createIndex({ dedupeKey: 1 }, { unique: true, sparse: true }),
    col.audit().createIndex({ tenant_id: 1, timestamp: -1 }),
    col.otps().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    col.refresh().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    col.inbound().createIndex({ status: 1, createdAt: 1 }),
    col.outbound().createIndex({ status: 1, notBefore: 1 }),
    col.outbound().createIndex({ idempotencyKey: 1 }, { unique: true, sparse: true }),
    col.commands().createIndex({ status: 1, createdAt: 1 }),
  ]);
}

/**
 * Tenant-scoped helper. Every route obtains collections via `scoped(tenantId)` so
 * tenant isolation is enforced centrally (FR-AUTH-3): all filters are AND-ed with tenant_id
 * and inserts stamp tenant_id.
 */
export function scoped<D extends { tenant_id: ObjectId } & Document>(c: Collection<D>, tenantId: ObjectId) {
  const f = (q: Filter<D> = {}) => ({ $and: [{ tenant_id: tenantId } as Filter<D>, q] }) as Filter<D>;
  return {
    find: (q?: Filter<D>, opts?: Parameters<Collection<D>['find']>[1]) => c.find(f(q), opts),
    findOne: (q?: Filter<D>) => c.findOne(f(q)),
    count: (q?: Filter<D>) => c.countDocuments(f(q)),
    updateOne: (q: Filter<D>, u: Parameters<Collection<D>['updateOne']>[1]) => c.updateOne(f(q), u),
    updateMany: (q: Filter<D>, u: Parameters<Collection<D>['updateMany']>[1]) => c.updateMany(f(q), u),
    deleteOne: (q: Filter<D>) => c.deleteOne(f(q)),
    deleteMany: (q: Filter<D>) => c.deleteMany(f(q)),
    insertOne: async (doc: Omit<D, '_id' | 'tenant_id'> & { _id?: ObjectId }) => {
      const full = { _id: new ObjectId(), ...doc, tenant_id: tenantId } as unknown as D;
      await c.insertOne(full as never);
      return full;
    },
    aggregate: (pipeline: Document[]) => c.aggregate([{ $match: { tenant_id: tenantId } }, ...pipeline]),
  };
}
export type Scoped<D extends { tenant_id: ObjectId } & Document> = ReturnType<typeof scoped<D>>;
