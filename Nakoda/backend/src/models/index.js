import mongoose from 'mongoose';
const { Schema } = mongoose;
const oid = Schema.Types.ObjectId;

export const defaultSettings = () => ({
  address: '',
  mapsLink: '',
  contactNumber: '',
  workingHours: { open: '09:00', close: '20:00' },
  timezone: 'Asia/Kolkata',
  taxNote: 'GST extra',
  currency: '₹',
  greeting: '',
  afterHoursMode: 'immediate', // immediate | morning
  morningTime: '08:00',
  staffCanEditRates: false,
  staffCanDecide: false,
  sessionTimeoutMin: 30,
  handoffTimeoutHours: 12,
  humanDelay: true,
  maxPerHour: 120,
  maxPerDay: 800,
  ownerNumbers: [],
  alertEmail: '',
  askDailyRateOptIn: true,
});

const tenantSchema = new Schema({
  name: { type: String, required: true, trim: true },
  slug: { type: String, unique: true, sparse: true },
  status: { type: String, enum: ['active', 'suspended', 'pending_deletion'], default: 'active', index: true },
  plan: { type: String, enum: ['trial', 'monthly', 'annual', 'pro'], default: 'trial' },
  renewalDate: Date,
  riskAcceptedAt: Date,
  riskAcceptedBy: String,
  deleteAt: Date,
  orderSeq: { type: Number, default: 1000 },
  productSeq: { type: Number, default: 0 },
  settings: { type: Schema.Types.Mixed, default: defaultSettings },
}, { timestamps: true, minimize: false });

const userSchema = new Schema({
  tenantId: { type: oid, index: true }, // null for platform admin
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  name: { type: String, default: '' },
  phone: { type: String, default: '' }, // digits, used for WhatsApp owner commands/notifications
  role: { type: String, enum: ['owner', 'staff', 'admin'], required: true },
  passwordHash: { type: String, required: true },
  active: { type: Boolean, default: true },
  tokenVersion: { type: Number, default: 0 },
  lastLoginAt: Date,
}, { timestamps: true });

const productSchema = new Schema({
  tenantId: { type: oid, required: true },
  code: { type: Number }, // short per-tenant id used in WhatsApp owner commands (RATE <code> <price>)
  category: { type: String, required: true, trim: true },
  item: { type: String, default: '', trim: true },
  brand: { type: String, default: '', trim: true },
  variant: { type: String, default: '', trim: true },
  unit: { type: String, default: 'piece' },
  minQty: { type: Number, default: 1 },
  active: { type: Boolean, default: true },
  sortOrder: { type: Number, default: 0 },
  logoRef: { type: String, default: '' },
  rate: { type: Number, default: null },
  rateDate: { type: String, default: null }, // YYYY-MM-DD in tenant timezone
  rateUpdatedAt: Date,
  rateUpdatedBy: String,
}, { timestamps: true });
productSchema.index({ tenantId: 1, active: 1, category: 1, sortOrder: 1 });
productSchema.index({ tenantId: 1, code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'number' } } });

const rateHistorySchema = new Schema({
  tenantId: { type: oid, required: true },
  productId: { type: oid, required: true },
  productLabel: String,
  rate: Number,
  previousRate: Number,
  date: String,
  changedAt: { type: Date, default: Date.now },
  changedBy: String,
  source: String,
});
rateHistorySchema.index({ tenantId: 1, changedAt: -1 });
rateHistorySchema.index({ tenantId: 1, productId: 1, changedAt: -1 });

const customerSchema = new Schema({
  tenantId: { type: oid, required: true },
  jid: { type: String, required: true },
  phone: String,
  name: { type: String, default: '' },
  lastAddress: { type: String, default: '' },
  optInDailyRate: { type: Boolean, default: false },
  optInAsked: { type: Boolean, default: false },
  optedOut: { type: Boolean, default: false },
  orderCount: { type: Number, default: 0 },
  lastSeenAt: Date,
}, { timestamps: true });
customerSchema.index({ tenantId: 1, jid: 1 }, { unique: true });

const orderItemSchema = new Schema({
  productId: oid,
  label: String,
  qty: Number,
  unit: String,
  rateSnapshot: Number, // immutable
  rateDate: String,
  lineTotal: Number,
}, { _id: false });

const orderSchema = new Schema({
  tenantId: { type: oid, required: true },
  orderNo: { type: Number, required: true },
  customerId: oid,
  customerName: String,
  customerPhone: String,
  customerJid: String,
  address: String,
  status: { type: String, enum: ['pending', 'confirmed', 'dispatched', 'delivered', 'cancelled'], default: 'pending' },
  totalEstimate: Number,
  items: [orderItemSchema],
  ownerNotified: { type: Boolean, default: false },
  history: [{ _id: false, status: String, by: String, source: String, reason: String, at: { type: Date, default: Date.now } }],
}, { timestamps: true });
orderSchema.index({ tenantId: 1, orderNo: 1 }, { unique: true });
orderSchema.index({ tenantId: 1, createdAt: -1 });
orderSchema.index({ tenantId: 1, status: 1, createdAt: -1 });

const conversationSchema = new Schema({
  tenantId: { type: oid, required: true },
  jid: { type: String, required: true },
  phone: String,
  name: String,
  state: { type: String, default: 'MAIN' },
  context: { type: Schema.Types.Mixed, default: {} },
  handoff: { type: Boolean, default: false },
  handoffAt: Date,
  lastActivity: { type: Date, default: Date.now },
  lastMessage: String,
  unread: { type: Number, default: 0 },
}, { timestamps: true, minimize: false });
conversationSchema.index({ tenantId: 1, jid: 1 }, { unique: true });
conversationSchema.index({ tenantId: 1, handoff: 1, lastActivity: -1 });

const messageSchema = new Schema({
  tenantId: { type: oid, required: true },
  waMessageId: String,
  direction: { type: String, enum: ['in', 'out'], required: true },
  jid: String,
  phone: String,
  body: String,
  type: { type: String, default: 'text' },
  kind: { type: String, default: 'bot' }, // bot | owner | human | system | customer
  status: { type: String, default: 'received' }, // received | sent | delivered | read | failed
  error: String,
  createdAt: { type: Date, default: Date.now },
});
// De-duplication (FR-8a, NFR-11): unique only where an id exists.
messageSchema.index({ tenantId: 1, waMessageId: 1 }, { unique: true, partialFilterExpression: { waMessageId: { $type: 'string' } } });
messageSchema.index({ tenantId: 1, jid: 1, createdAt: -1 });
messageSchema.index({ tenantId: 1, createdAt: -1 });
messageSchema.index({ tenantId: 1, direction: 1, createdAt: -1 });

const waSessionSchema = new Schema({
  tenantId: { type: oid, required: true, unique: true },
  status: {
    type: String,
    enum: ['not_linked', 'waiting_qr', 'connecting', 'connected', 'reconnecting', 'disconnected', 'logged_out', 'conflict', 'error'],
    default: 'not_linked',
    index: true,
  },
  credsEnc: Buffer, // AES-256-GCM ciphertext
  waJid: String,
  waName: String,
  lastConnectedAt: Date,
  lastDisconnectCode: Number,
  lastDisconnectNote: String,
  botPaused: { type: Boolean, default: false },
  lockOwner: String,
  lockExpiresAt: Date,
}, { timestamps: { createdAt: false, updatedAt: true } });

const waKeySchema = new Schema({
  tenantId: { type: oid, required: true },
  keyType: { type: String, required: true },
  keyId: { type: String, required: true },
  valueEnc: { type: Buffer, required: true },
}, { timestamps: { createdAt: false, updatedAt: true } });
waKeySchema.index({ tenantId: 1, keyType: 1, keyId: 1 }, { unique: true });

const waEventSchema = new Schema({
  tenantId: { type: oid, required: true },
  event: String,
  code: Number,
  detail: String,
  createdAt: { type: Date, default: Date.now },
});
waEventSchema.index({ tenantId: 1, createdAt: -1 });
waEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

const alertSchema = new Schema({
  tenantId: { type: oid, required: true },
  type: String, // order | handoff | wa | system
  title: String,
  body: String,
  link: String,
  read: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});
alertSchema.index({ tenantId: 1, read: 1, createdAt: -1 });

const auditSchema = new Schema({
  actorId: oid,
  actorEmail: String,
  tenantId: oid,
  action: String,
  detail: String,
  createdAt: { type: Date, default: Date.now },
});
auditSchema.index({ createdAt: -1 });

const subscriptionSchema = new Schema({
  tenantId: { type: oid, required: true, index: true },
  plan: String,
  startsAt: Date,
  renewalDate: Date,
  note: String,
  createdBy: String,
}, { timestamps: true });

const m = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);

export const Tenant = m('Tenant', tenantSchema);
export const User = m('User', userSchema);
export const Product = m('Product', productSchema);
export const RateHistory = m('RateHistory', rateHistorySchema);
export const Customer = m('Customer', customerSchema);
export const Order = m('Order', orderSchema);
export const Conversation = m('Conversation', conversationSchema);
export const Message = m('Message', messageSchema);
export const WaSession = m('WaSession', waSessionSchema);
export const WaKey = m('WaKey', waKeySchema);
export const WaEvent = m('WaEvent', waEventSchema);
export const Alert = m('Alert', alertSchema);
export const AuditLog = m('AuditLog', auditSchema);
export const Subscription = m('Subscription', subscriptionSchema);
