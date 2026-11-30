import type { ObjectId } from 'mongodb';
import { col } from '../db.js';
import { render } from '../lib/util.js';

export const DEFAULT_TEMPLATES: { key: string; name: string; body: string }[] = [
  { key: 'booking_confirmation', name: 'Booking confirmation', body: 'Hi {{name}}! Your booking for {{trip}} ({{date}}) is confirmed ✅ Paid so far: {{amount}}. Balance: {{balance}}. Please complete your details & documents here: {{portal}}' },
  { key: 'payment_received', name: 'Payment received', body: 'Thanks {{name}}! We received {{amount}} for {{trip}}. Remaining balance: {{balance}}. Your trip page: {{portal}}' },
  { key: 'payment_link', name: 'Payment link', body: 'Hi {{name}}, here is your secure payment link for {{trip}}: {{link}}\nAmount: {{amount}}. Your seats are held for {{hold}} minutes.' },
  { key: 'hold_reminder', name: 'Hold expiring reminder', body: 'Hi {{name}}, your seats on {{trip}} are still held but the hold will expire soon. Pay here to confirm: {{link}}' },
  { key: 'hold_expired', name: 'Hold expired', body: 'Hi {{name}}, your seat hold for {{trip}} has expired and the seats were released. Reply here if you still want to join and we will check availability.' },
  { key: 'balance_reminder', name: 'Balance reminder', body: 'Hi {{name}}, a gentle reminder: balance of {{balance}} for {{trip}} is due on {{due}}. Pay securely here: {{link}}' },
  { key: 'details_reminder', name: 'Details & documents reminder', body: 'Hi {{name}}, we still need a few details/documents for {{trip}}. It takes 2 minutes: {{portal}}' },
  { key: 'pre_trip_checklist', name: 'Pre-trip checklist (T-3)', body: 'Hi {{name}}, {{trip}} starts in 3 days! 🎒 Packing list: {{packing}}\nWeather: {{weather}}\nTrip page: {{portal}}' },
  { key: 'pickup_details', name: 'Pickup details (T-1)', body: 'Hi {{name}}, tomorrow is the day! Pickup: {{pickup}}. Captain: {{captain}}. Emergency: {{emergency}}. See you there!' },
  { key: 'departure_day', name: 'Departure day', body: 'Good morning {{name}}! {{trip}} departs today. Pickup: {{pickup}}. Please arrive 15 minutes early. Safe travels 🙌' },
  { key: 'post_trip_review', name: 'Post-trip review request', body: 'Hi {{name}}, hope you loved {{trip}}! Photos are in your trip album: {{portal}}\nWe would love a quick review and to see you on the next trip 🙏' },
  { key: 'doc_rejected', name: 'Document rejected', body: 'Hi {{name}}, your {{doctype}} could not be verified: {{reason}}. Please re-upload here: {{portal}}' },
  { key: 'waitlist_open', name: 'Waitlist seat opened', body: 'Good news {{name}}! A seat opened up on {{trip}}. Reply YES to this message and we will send a payment link.' },
  { key: 'announcement', name: 'Trip announcement', body: '{{brand}} update for {{trip}}: {{text}}' },
  { key: 'holding_message', name: 'Handoff holding message', body: "Thanks for your patience! Our team will get back to you shortly." },
  { key: 'refund_recorded', name: 'Refund recorded', body: 'Hi {{name}}, your booking for {{trip}} has been cancelled. A refund of {{amount}} has been recorded and will reach you in 5-7 working days.' },
  { key: 'cancellation_nofund', name: 'Cancellation (no refund)', body: 'Hi {{name}}, your booking for {{trip}} has been cancelled as per the cancellation policy.' },
  { key: 'newtrip_announce', name: 'New trip announcement', body: 'Hi {{name}}! {{brand}} is going to {{trip}} on {{date}} — {{amount}} per person. Reply here if you would like to join! (Reply STOP to opt out)' },
];

export async function seedTemplates(tenantId: ObjectId) {
  const have = new Set((await col.templates().find({ tenant_id: tenantId }).toArray()).map((t) => t.key));
  const { ObjectId: O } = await import('mongodb');
  const docs = DEFAULT_TEMPLATES.filter((t) => !have.has(t.key)).map((t) => ({
    _id: new O(), tenant_id: tenantId, key: t.key, name: t.name, body: t.body, system: true,
    variables: [...t.body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]),
  }));
  if (docs.length) await col.templates().insertMany(docs);
}

export async function renderTemplate(tenantId: ObjectId, key: string, vars: Record<string, string | number | undefined>) {
  const t = await col.templates().findOne({ tenant_id: tenantId, key });
  const body = t?.body ?? DEFAULT_TEMPLATES.find((d) => d.key === key)?.body ?? '';
  return render(body, vars);
}
