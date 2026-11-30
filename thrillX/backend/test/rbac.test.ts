import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { canAccessConversation } from '../src/auth.js';
import { featureOn, bookingMode } from '../src/services/features.js';
import { defaultSettings } from '../src/routes/auth.js';

const trip1 = String(new ObjectId()), trip2 = String(new ObjectId());
const cap = { role: 'captain' as const, userId: new ObjectId(), tripIds: [trip1] };

test('captain can open conversations only for own trips or assigned to them', () => {
  assert.equal(canAccessConversation(cap, {}, [trip1]), true);
  assert.equal(canAccessConversation(cap, {}, [trip2]), false);   // other captain's traveler
  assert.equal(canAccessConversation(cap, {}, []), false);        // unbooked lead: owner only
  assert.equal(canAccessConversation(cap, { assigned_to: cap.userId }, []), true);
  assert.equal(canAccessConversation(cap, { assigned_to: new ObjectId() }, [trip2]), false);
});
test('owner always, other roles never', () => {
  assert.equal(canAccessConversation({ ...cap, role: 'owner' }, {}, []), true);
  assert.equal(canAccessConversation({ ...cap, role: 'admin' as never }, {}, [trip1]), false);
});
test('pilot defaults: Phase-2 features off, bot bookings need human review', () => {
  const s = { settings: defaultSettings() };
  assert.equal(featureOn(s, 'broadcasts'), false); assert.equal(featureOn(s, 'waitlist'), false); assert.equal(featureOn(s, 'travelerExpenses'), false);
  assert.equal(bookingMode(s), 'review');
  assert.equal(featureOn({ settings: { ...s.settings, features: { ...s.settings.features, waitlist: true } } }, 'waitlist'), true);
  assert.equal(bookingMode({ settings: { ...s.settings, botBookingMode: undefined as never } }), 'review'); // legacy tenants
});
