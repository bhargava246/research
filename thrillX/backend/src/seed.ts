/**
 * Demo data seeder: `npm run seed`. Creates a demo organizer workspace "Thrillex (demo)" with trips, FAQs and a few customers.
 * Login with email demo@tripdesk.local (OTP is echoed in dev; run with DEV_OTP_ECHO=true).
 */
import { ObjectId } from 'mongodb';
import { connectDb, closeDb, col } from './db.js';
import { defaultSettings } from './routes/auth.js';
import { seedTemplates } from './services/templates.js';
import { token } from './lib/crypto.js';

await connectDb();
const email = 'demo@tripdesk.local';
let user = await col.users().findOne({ email });
let tenantId = user?.tenant_id;
if (!tenantId) {
  tenantId = new ObjectId();
  const settings = defaultSettings(); settings.botEnabled = true; settings.botBookingMode = 'auto'; settings.features = { broadcasts: true, travelerExpenses: true, waitlist: true }; settings.greeting = 'Hi! 👋 Welcome to Thrillex. Ask me about our upcoming trips, prices and seats.';
  await col.tenants().insertOne({ _id: tenantId, name: 'Thrillex (demo)', brand: 'Thrillex', plan: 'pilot', whatsapp_status: 'disconnected', createdAt: new Date(), settings });
  user = { _id: new ObjectId(), tenant_id: tenantId, name: 'Demo Owner', email, role: 'owner', tripIds: [], createdAt: new Date() };
  await col.users().insertOne(user);
  await seedTemplates(tenantId);
}
const day = 86400_000;
const mk = (title: string, dest: string, startIn: number, nights: number, price: number, seats: number) => ({
  _id: new ObjectId(), tenant_id: tenantId!, title, destination: dest, start_date: new Date(Date.now() + startIn * day), end_date: new Date(Date.now() + (startIn + nights) * day),
  price, advance_amount: Math.round(price * 0.3), balance_due_date: new Date(Date.now() + (startIn - 10) * day), seats_total: seats, seats_held: 0, seats_booked: 0,
  itinerary: Array.from({ length: nights }, (_, i) => ({ day: i + 1, title: i === 0 ? `Departure & arrival at ${dest}` : i === nights - 1 ? 'Sightseeing & return' : `Explore ${dest}`, details: 'Breakfast included. Evening bonfire & group activities.' })),
  inclusions: ['Transport (tempo traveller)', 'Stay (triple sharing)', 'Breakfast & dinner', 'Trip captain'], exclusions: ['Lunch', 'Personal expenses', 'Adventure activities'],
  pickup_points: [{ name: 'Jaipur – Sindhi Camp', time: '19:00' }, { name: 'Jaipur – Narayan Singh Circle', time: '19:30' }],
  policy: { cancellation: [{ daysBefore: 30, refundPercent: 90 }, { daysBefore: 15, refundPercent: 50 }, { daysBefore: 7, refundPercent: 25 }], text: 'Cancellations are processed as per the schedule below. Advance is non-transferable after 7 days.', packingList: 'Warm jacket, comfortable shoes, ID proof, power bank, water bottle' },
  status: 'open' as const, published: true, announcements: [], roomsPublished: false, createdAt: new Date(), waitlist: [], portalCode: token(9), captainContact: '+91 90000 00000', emergencyNumber: '+91 91111 11111', weatherNote: 'Cold nights, 5–15°C',
});
if (!(await col.trips().findOne({ tenant_id: tenantId }))) {
  await col.trips().insertMany([mk('Manali Weekend Escape', 'Manali', 40, 4, 6999, 20), mk('Spiti Valley Expedition', 'Spiti', 75, 7, 14999, 12), mk('Kasol Kheerganga Trek', 'Kasol', 25, 3, 4499, 15)]);
  await col.faqs().insertMany([
    { _id: new ObjectId(), tenant_id: tenantId, question: 'Is it safe for solo female travelers?', answer: 'Yes — every trip has a trip captain, verified stays and female-only room options. Many of our travelers are solo women.', category: 'safety', createdAt: new Date() },
    { _id: new ObjectId(), tenant_id: tenantId, question: 'What should I pack?', answer: 'Warm jacket, comfortable shoes, ID proof, power bank, water bottle, personal medication.', category: 'packing', createdAt: new Date() },
  ]);
}
console.log('Seeded. Login with', email);
await closeDb();
