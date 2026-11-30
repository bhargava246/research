# Product decisions & RBAC (pilot scope)

Principle: the pilot must prove one loop — **enquiry → instant correct reply → booking → payment → manifest** — with the lowest possible ban/wrong-answer risk. Anything that doesn't serve that loop, or that raises WhatsApp-ban risk, is off by default.

## What is ON for the pilot
Inbox + human takeover, bot answers from trip data, leads, trips, bookings with seat holds, payment links + webhooks + reminders, manifest, documents, rooms, traveler portal (itinerary, booking, details, room, photos, help), reminders, announcements to *confirmed* travelers, Home + Analytics (the OBJECTIVES KPIs: first response, conversion, enquiry→advance-paid time, paid-without-chasing, containment), bot review queue (weekly wrong-answer review is a pilot exit criterion).

## What is OFF by default (Phase 2, per-tenant switch in the platform-admin console)
| Feature | Why off |
|---|---|
| **Broadcasts to past travelers** | Highest Baileys ban risk; SRS says migrate to Cloud API before volume. Pilot is replies-only. |
| **Traveler expense splitting** | SRS "Should"; nice-to-have, not part of the revenue loop. |
| **Waitlist** | SRS "Should"; when off the bot says the trip is full and tells the team instead of promising a waitlist. |

Switch on: Admin → Tenants → *Phase-2 features*. Backend enforces it (403), the UI hides it, the bot stops offering it.

## Decisions on SRS open questions
- **Q7 "bot books without human review?"** → default **review mode** for the first month: the bot collects name/seats/pickup, creates the lead and hands off ("booking request for review"); a human creates the booking and sends the payment link. Owner can switch to **auto** in Bot → Tone & hours when the wrong-answer rate is ~0.
- **Handoff SLA:** holding message after 10 min and Home alerts when a customer waits 10+ min.
- **Removed from the product:** the empty "Plan" settings tab (billing is handled by the platform admin during the pilot); the dev-only "simulate customer" tool is hidden in production builds.

## Deliberately NOT built (and why)
Custom roles/permission editor (3 fixed roles are enough for a 1–5 organizer pilot), in-product billing, Instagram automation, voice, native apps, GST invoicing, supplier marketplace, auto room-suggestion. Revisit after pilot exit criteria are met.

## RBAC matrix
| Capability | Owner | Captain | Traveler | Platform admin |
|---|---|---|---|---|
| Settings, payment keys, team, WhatsApp connection, bot & KB, leads, customers, analytics | ✅ | ❌ | ❌ | ❌ (tenant data is not exposed) |
| Create/edit/publish trips | ✅ | ❌ | ❌ | ❌ |
| Trip overview, manifest, documents (verify/reject), rooms, photos, trip costs | ✅ | ✅ assigned trips only | own booking only | ❌ |
| Money: revenue, balances, payments ledger, bookings, refunds | ✅ | ❌ (redacted: pay *status* only) | own booking | ❌ |
| Inbox | all | only travelers booked on their trips, or assigned to them (list **and** open/reply/takeover) | — | ❌ |
| Tenants, plans, feature switches, session health, usage | ❌ | ❌ | ❌ | ✅ |

Enforcement notes: permissions are read from the **database on every request** (role/trip changes and disabling apply immediately, not after token expiry); suspended workspaces are blocked; captains' `/auth/me` omits gateway keys and settings; unit tests cover the captain conversation rule and the pilot defaults.
