import test from 'node:test';
import assert from 'node:assert/strict';
import { pick, parseQty, norm } from '../src/bot/engine.js';
import { digits, normPhone, samePhone, phoneFromJid, todayStr, withinHours, productLabel, csvCell, toCsv, startOfDay } from '../src/util.js';
import { encryptJson, decryptJson, encrypt, decrypt } from '../src/crypto.js';
import { looksLikeOwnerCommand } from '../src/bot/ownerCommands.js';

test('pick: by number, name, fuzzy, invalid', () => {
  const l = ['UltraTech PPC', 'UltraTech OPC 53', 'Rate List'];
  assert.equal(pick('1', l), 0);
  assert.equal(pick('3', l), 2);
  assert.equal(pick('0', l), -1);
  assert.equal(pick('9', l), -1);
  assert.equal(pick('ppc', l), 0);
  assert.equal(pick('ultratech', l), -1); // ambiguous
  assert.equal(pick('rate list', l), 2);
  assert.equal(pick('', l), -1);
});

test('parseQty accepts sane numbers only', () => {
  assert.equal(parseQty('50'), 50);
  assert.equal(parseQty('50 bag'), 50);
  assert.equal(parseQty('2.5'), 2.5);
  assert.equal(parseQty('2,5'), 2.5);
  assert.equal(parseQty('abc'), null);
  assert.equal(parseQty('0'), null);
  assert.equal(parseQty('-5'), null);
  assert.equal(parseQty('999999'), null);
  assert.equal(parseQty('five'), null);
});

test('phone helpers', () => {
  assert.equal(digits('+91 98765-43210'), '919876543210');
  assert.equal(normPhone('9876543210', '91'), '919876543210');
  assert.ok(samePhone('+91 98765 43210', '9876543210'));
  assert.ok(!samePhone('9876543210', '9876543211'));
  assert.equal(phoneFromJid('919876543210:12@s.whatsapp.net'), '919876543210');
});

test('time helpers respect timezone', () => {
  const d = new Date('2026-03-01T20:00:00Z'); // 01:30 next day in IST
  assert.equal(todayStr('Asia/Kolkata', d), '2026-03-02');
  assert.equal(todayStr('UTC', d), '2026-03-01');
  assert.ok(withinHours({ timezone: 'Asia/Kolkata', workingHours: { open: '09:00', close: '20:00' } }, new Date('2026-03-01T06:00:00Z'))); // 11:30 IST
  assert.ok(!withinHours({ timezone: 'Asia/Kolkata', workingHours: { open: '09:00', close: '20:00' } }, d));
  assert.ok(startOfDay('Asia/Kolkata', d) <= d);
});

test('productLabel dedupes parts', () => {
  assert.equal(productLabel({ brand: 'Kamdhenu', item: '', variant: '10 mm', category: 'Steel' }), 'Kamdhenu 10 mm');
  assert.equal(productLabel({ brand: 'Putty', item: 'Putty', variant: '', category: 'Putty' }), 'Putty');
});

test('CSV escaping and formula-injection guard', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.ok(toCsv([['a', 'b']]).includes('a,b'));
});

test('crypto: round trip, buffers survive, tenant-bound, tamper detected', () => {
  const v = { k: Buffer.from([1, 2, 3]), n: 5 };
  const out = decryptJson(encryptJson(v, 't1'), 't1');
  assert.deepEqual([...out.k], [1, 2, 3]);
  assert.throws(() => decrypt(encrypt('x', 't1'), 't2'));
  const c = encrypt('secret', 't1'); c[c.length - 1] ^= 1;
  assert.throws(() => decrypt(c, 't1'));
  assert.notEqual(encrypt('same', 't1').toString('hex'), encrypt('same', 't1').toString('hex')); // random IV
  assert.ok(!encrypt('mySecretValue', 't1').toString('utf8').includes('mySecretValue'));
});

test('owner command detection', () => {
  for (const c of ['ACCEPT 1042', 'reject 1042 out of stock', 'RATE', 'rate 5 640', 'ORDERS', 'dispatch 1', 'DELIVERED 1']) assert.ok(looksLikeOwnerCommand(c), c);
  for (const c of ['hi', '1', 'acceptable', 'ratelist', 'order karna hai']) assert.ok(!looksLikeOwnerCommand(c), c);
  assert.equal(norm('  a   b '), 'a b');
});
