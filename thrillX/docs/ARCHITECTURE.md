# Architecture notes

```
WhatsApp ⇄ BaileysProvider (or MockProvider / future CloudApiProvider)
              │ onMessage                      ▲ send (rate-limited)
              ▼                                │
        inbound_queue (Mongo) ──► Worker: processInbound ─► Bot orchestrator ─► outbound_queue (Mongo) ─► Gateway sender
                                        │                         │ tools: trips, seats, bookings, payment links
                                        ▼                         ▼
                                   MongoDB Atlas ◄────────── Core API (Fastify) ◄── Dashboard / Portal (React)
                                        ▲                         ▲
                                  Scheduler (holds, reminders,   Payment webhooks (signature-verified, idempotent)
                                  follow-ups, reconciliation)
```

## Modules (backend/src)
| Path | Purpose |
|---|---|
| `whatsapp/` | Provider interface, Baileys (encrypted Mongo auth state), mock |
| `worker/gateway.ts` | Bridges provider ⇄ queues; anti-ban rules at send time; session status, UC-14 pause |
| `worker/inbound.ts` | Normalise → dedupe → customer/conversation/lead → media (payment proof / ID) → bot → apply reply |
| `worker/scheduler.ts` | Hold expiry + reminder, due scheduled messages, handoff holding message, details reminders, follow-ups, reconciliation, trip completion |
| `bot/` | Intent rules, i18n (en/hi/hinglish), LLM adapter + output guard, orchestrator + booking state machine |
| `services/` | seats (atomic holds, refund tiers), bookings/payments (idempotent), antiban, messaging, templates, split, leads |
| `routes/` | auth, org (WhatsApp/inbox/KB/settings/team), trips (+bookings/rooms/docs/expenses/photos), crm (+broadcasts), analytics, portal, system (webhooks/files/admin) |

## Invariants worth testing when changing code
- A payment is applied at most once (`applyPayment` claims by status; webhook event ids; unique `webhook_events._id`).
- `seats_total − seats_held − seats_booked ≥ 0` (holds use a conditional `findOneAndUpdate`).
- No outbound message passes `canMessage` unless: not opted out, and (reply within 24h **or** active booking **or** opted-in/transactional relationship), quiet hours respected for non-critical.
- Customer text never reaches a prompt un-sanitised, and LLM output is discarded if it contains numbers/dates/links absent from the facts.
