# SRS coverage & known gaps

Legend: ✅ implemented · 🟡 partial / simplified · ⛔ not implemented (reason)

## Deviations from the SRS suggestions (intentional)
- **One language (TypeScript)** instead of Node gateway + Python/Django API: a solo builder maintains one stack; the provider interface (`backend/src/whatsapp/provider.ts`) and process split (`ROLE`) preserve the SRS architecture.
- **Mongo-backed queues** (`inbound_queue`, `outbound_queue`) instead of Redis/SQS: durable, retried, dead-lettered, zero extra infra on the free tier. Swap behind `worker/` if volume demands.
- **React + Vite PWA** instead of Next.js: dashboard and portal are authenticated SPAs; no SEO need.

> Pilot scoping, feature switches and the RBAC matrix are in [`PRODUCT_DECISIONS.md`](PRODUCT_DECISIONS.md). Features marked ✅ below that are Phase 2 (broadcasts, waitlist, traveler expenses) are built but off by default.

## Functional requirements
| Area | Status | Notes |
|---|---|---|
| FR-AUTH-1…3,5,6 | ✅ | OTP login (email/phone), workspace creation, roles owner/captain/admin, tenant isolation, traveler magic link + OTP on WhatsApp, JWT + rotating refresh tokens |
| FR-AUTH-4 | 🟡 | Invite creates the user; they sign in with OTP (no emailed invite link) |
| FR-WA-1…5 | ✅ | QR/pairing code, status, relink, alerts (email), bot switch. SMS fallback not wired (email only) |
| FR-INB-1…8 | ✅ | Filters, search, takeover/hand-back, assign, notes, quick replies |
| FR-BOT-1…7 | ✅ | Grounded answers, Hinglish/Hindi/English, collect details, payment link, handoff, lead sync |
| FR-BOT-8,9 | ✅ | One follow-up per quiet lead; review queue with corrections → FAQs |
| FR-KB-1…4 | ✅ | Trips, FAQs/policies, itinerary file the bot can send, sandbox |
| FR-KB-5 | ⛔ | Version history (Could) |
| FR-CRM-1…4,6 | ✅ | |
| FR-CRM-5 | 🟡 | Source captured from `ref:xyz` codes in the first message; no UTM link generator |
| FR-BK-1…5,7 | ✅ | Atomic holds, expiry, waitlist (bot "WAITLIST" + dashboard), cancel, transfer |
| FR-BK-6 | 🟡 | Variants stored on trips and priced in bookings; no UI to choose a variant yet |
| FR-PAY-1…7 | ✅ | Links, signed webhooks, instalments + due-date reminders (7/3/1 days), manual entry + proof, refunds per policy, ledger |
| FR-PAY-8 | ✅ | WhatsApp screenshot → pending payment with proof → organizer approves amount |
| FR-PAY-9 | ⛔ | GST invoices (Could) |
| FR-TRV-1…3,5 | ✅ | Manifest, traveler form, task checklist + reminders every 3 days, CSV + print view |
| FR-TRV-4 | ✅ | Waiver acceptance timestamped |
| FR-DOC-1…4 | ✅ | Encrypted storage, verify/reject with reason sent on WhatsApp, share tickets |
| FR-ROOM-1,2,5,6 | ✅ | Drag-and-drop, publish to travelers, CSV/print export |
| FR-ROOM-3 | ✅ | Gender-rule and capacity warnings |
| FR-ROOM-4 | ⛔ | Auto-suggest (Could) |
| FR-SPACE-1…4,6 | ✅ | Private space for confirmed travelers, photos + moderation/report |
| FR-SPACE-5 | ✅ | Shared expenses with minimal settlements (integer-paise math, unit-tested) |
| FR-SPACE-7 | ⛔ | Album zip (Could). Photos are stored un-resized (no thumbnail generation: avoids a native image dependency) |
| FR-MSG-1…4,6 | ✅ | All system templates editable; announcements; scheduled messages; quiet hours; opt-outs |
| FR-MSG-3 | ✅ | Past-traveler announcements: opt-in only, throttled, hard-capped; unsafe volume blocked |
| FR-MSG-5 | 🟡 | sent/delivered/read tracked when the provider reports it |
| FR-RPT-1,2 | ✅ | |
| FR-RPT-3,4,5 | ✅ | Funnel, source performance, containment/handoffs |
| FR-SET-1…3,6 | ✅ | Org profile, bot tone/language/greeting, cancellation tiers, admin console |
| FR-SET-4 | ✅ | Audit log (payments, edits, exports, ID views, deletions) |
| FR-SET-5 | ⛔ | In-product billing for TripDesk itself (Should); plan is set by the platform admin |
| Working-hours setting | 🟡 | Stored; bot answers 24/7 (the point of the product). Not yet used to word replies |

## Acceptance criteria (SRS §13)
1. Onboarding checklist on Home ✅ · 2. Hinglish night enquiry grounded reply (deterministic path < 1 s + typing delay; LLM optional) ✅ · 3. Booking → link → webhook → confirm + seats ✅ (`mock-pay` flow) · 4. Hold expiry job ✅ · 5. Traveler details/doc upload on phone + organizer verify ✅ · 6. Room list create/share/export ✅ · 7. Logout/ban stops sending + alerts ✅ · 8. Replay safety: message dedupe by `(tenant, wa_message_id)` unique index, payments claimed atomically + webhook event ids ✅ · 9. Tenant isolation: every route filters by JWT tenant; **needs a live two-tenant isolation test against Atlas before the pilot** ⚠

## Not verified in this environment (no Atlas / WhatsApp / gateway credentials were available)
- Everything that talks to MongoDB, Baileys, Razorpay, Gemini/OpenAI was type-checked and wired but **not exercised live**. Unit tests cover pure logic (intents, refunds, expense split, crypto, signed URLs, CSV safety, LLM output guard, broadcast limits) and app wiring (auth enforced, validation, headers).
- Baileys: `7.0.0-rc.*` APIs change between releases; the provider is isolated in one file and must be smoke-tested (connect → receive → send) with the pinned version. Newer WhatsApp accounts may deliver `@lid` JIDs, which the 1:1 filter currently ignores — check on first real pairing.

## Recommended next steps before the pilot
1. Atlas + two tenants: run the isolation test (acceptance #9) and a double-webhook replay.
2. Pair a dedicated number; run the connect/receive/send smoke test with the pinned Baileys.
3. Razorpay test mode: create link → pay → webhook → reconcile a missed webhook (stop the webhook, wait 10 min).
4. Review the answer templates in `bot/i18n.ts` with Thrillex (Hinglish tone) and the weekly wrong-answer review via Bot → Review queue.
5. Decide data-retention period for IDs/photos (open question 4) and add the purge job; get legal review (DPDP).
