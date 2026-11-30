// End-to-end bot/order flow against a real MongoDB using the mock WhatsApp provider.
// Skipped unless TEST_MONGODB_URI is set. Uses a throw-away database that is dropped afterwards.
//   TEST_MONGODB_URI="mongodb+srv://..." npm test      (or a local mongod)
import test from 'node:test';
import assert from 'node:assert/strict';
import { sleep } from '../src/util.js';

const URI = process.env.TEST_MONGODB_URI;
const skip = !URI && 'TEST_MONGODB_URI not set';

test('customer flow, owner commands, snapshots, dedupe, handoff', { skip, timeout: 120000 }, async (t) => {
  process.env.WA_PROVIDER = 'mock';
  process.env.MONGODB_URI = URI;
  process.env.MONGODB_DB = `rateorder_test_${Date.now()}`;
  const mongoose = (await import('mongoose')).default;
  const { connectDb, disconnectDb } = await import('../src/db.js');
  const M = await import('../src/models/index.js');
  const { hub } = await import('../src/wa/hub.js');
  const { handleInbound } = await import('../src/bot/engine.js');
  const { applyRates } = await import('../src/services/rates.js');
  const { config } = await import('../src/config.js');

  await connectDb();
  t.after(async () => { await hub.shutdown(); await mongoose.connection.dropDatabase(); await disconnectDb(); });
  hub.init().setHandlers({ inbound: handleInbound, alert: async (tid, a) => M.Alert.create({ tenantId: tid, ...a }) });

  const tenant = await M.Tenant.create({ name: 'Test Traders', settings: { ...M.defaultSettings(), humanDelay: false, afterHoursMode: 'immediate', ownerNumbers: ['919999900000'], contactNumber: '9999900000', taxNote: 'GST extra' } });
  const [ppc, opc] = await M.Product.insertMany([
    { tenantId: tenant._id, code: 1, category: 'Cement', brand: 'UltraTech', variant: 'PPC', unit: 'bag', minQty: 10 },
    { tenantId: tenant._id, code: 2, category: 'Cement', brand: 'UltraTech', variant: 'OPC', unit: 'bag', minQty: 1 },
  ]);
  const tdoc = await M.Tenant.findById(tenant._id).lean();
  await applyRates(tdoc, [{ productId: ppc._id, rate: 330 }], { by: 'test', source: 'test' }); // OPC deliberately has no rate
  await M.WaSession.create({ tenantId: tenant._id, status: 'connected' });
  hub.provider.live.set(String(tenant._id), 'connected');

  const box = () => hub.provider.outbox.get(String(tenant._id)) || [];
  const say = async (phone, text, id) => {
    const before = box().length;
    hub.provider.emit('message', String(tenant._id), { waMessageId: id || `T${Math.random()}`, jid: `${phone}@s.whatsapp.net`, phone, pushName: 'Cust', text, type: 'text', timestamp: Date.now() });
    for (let i = 0; i < 60 && box().length === before; i++) await sleep(150);
    await sleep(200);
    return box().slice(before).filter((m) => m.to.startsWith(phone)).map((m) => m.text).join('\n');
  };
  const C = '919876500001';

  assert.match(await say(C, 'Hi'), /Cement[\s\S]*Rate List[\s\S]*Owner se baat/);              // AC-8
  assert.match(await say(C, '1'), /UltraTech PPC/);
  const stale = await say(C, '2');                                                              // AC-10 (OPC has no rate)
  assert.match(stale, /rate abhi update ho raha hai/);
  const rate = await say(C, '1');                                                               // AC-9
  assert.match(rate, /₹330/); assert.match(rate, /GST extra/);
  assert.match(await say(C, 'abc'), /number mein/);                                             // AC-11
  assert.match(await say(C, 'xyz'), /owner/i);
  assert.match(await say(C, '5'), /Minimum quantity 10/);
  assert.match(await say(C, '50'), /Aur item/);
  assert.match(await say(C, '2'), /naam/i);
  assert.match(await say(C, 'Ramesh'), /address/i);
  const summary = await say(C, 'Malviya Nagar, Jaipur');
  assert.match(summary, /50 bag/); assert.match(summary, /₹16,500/);

  // owner changes the rate between summary and confirm -> customer must re-confirm at the new rate
  await applyRates(await M.Tenant.findById(tenant._id).lean(), [{ productId: ppc._id, rate: 340 }], { by: 'test', source: 'test' });
  assert.match(await say(C, '1'), /Rate update ho gaya[\s\S]*340/);
  const placed = await say(C, '1');                                                             // AC-12
  assert.match(placed, /Order \*#1001\*/);
  const order = await M.Order.findOne({ tenantId: tenant._id, orderNo: 1001 }).lean();
  assert.equal(order.status, 'pending'); assert.equal(order.items[0].rateSnapshot, 340); assert.equal(order.totalEstimate, 17000);

  assert.ok(box().some((m) => m.to.startsWith('919999900000') && /Naya order #1001/.test(m.text)));   // AC-13 (WhatsApp)
  assert.equal(await M.Alert.countDocuments({ tenantId: tenant._id, type: 'order' }), 1);             // AC-13 (dashboard)

  // owner command (AC-14), then rate change must not touch the old snapshot (AC-15)
  const O = '919999900000';
  await say(O, 'ACCEPT 1001');
  assert.equal((await M.Order.findOne({ tenantId: tenant._id, orderNo: 1001 }).lean()).status, 'confirmed');
  assert.ok(box().some((m) => m.to.startsWith(C) && /confirm ho gaya/.test(m.text)));
  await say(O, 'RATE 1 999');
  assert.equal((await M.Order.findOne({ tenantId: tenant._id, orderNo: 1001 }).lean()).items[0].rateSnapshot, 340);
  assert.equal((await M.Product.findById(ppc._id).lean()).rate, 999);
  assert.match(await say('919111100000', 'ACCEPT 1001'), /Cement|Namaste/);                    // non-owner cannot run commands

  // duplicate delivery (AC-16)
  const n = M.Message;
  await say('919876500002', 'Hi', 'DUP-1');
  const count = box().length;
  hub.provider.emit('message', String(tenant._id), { waMessageId: 'DUP-1', jid: '919876500002@s.whatsapp.net', phone: '919876500002', text: 'Hi', type: 'text', timestamp: Date.now() });
  await sleep(1500);
  assert.equal(box().length, count);
  assert.equal(await n.countDocuments({ tenantId: tenant._id, waMessageId: 'DUP-1' }), 1);

  // handoff (AC-17)
  const H = '919876500003';
  await say(H, 'Hi');
  assert.match(await say(H, 'owner'), /owner aapse jaldi baat/);
  const silent = box().length;
  hub.provider.emit('message', String(tenant._id), { waMessageId: 'H2', jid: `${H}@s.whatsapp.net`, phone: H, text: 'hello?', type: 'text', timestamp: Date.now() });
  await sleep(1500);
  assert.equal(box().filter((m) => m.to.startsWith(H)).length, 2);
  assert.ok((await M.Conversation.findOne({ tenantId: tenant._id, jid: `${H}@s.whatsapp.net` }).lean()).handoff);

  // stored session data is ciphertext (AC-18)
  const { encryptJson } = await import('../src/crypto.js');
  await M.WaKey.create({ tenantId: tenant._id, keyType: 'session', keyId: 'x', valueEnc: encryptJson({ secret: 'PLAINTEXT-MARKER' }, String(tenant._id)) });
  const raw = await mongoose.connection.db.collection('wakeys').findOne({ keyId: 'x' });
  assert.ok(!Buffer.from(raw.valueEnc.buffer).toString('utf8').includes('PLAINTEXT-MARKER'));
  assert.ok(config.workerId);
});
