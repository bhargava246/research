# TripDesk

AI WhatsApp assistant + operations dashboard + traveler portal for stranger-trip organizers.
Built from [`OBJECTIVES.md`](OBJECTIVES.md) and [`SRS.md`](SRS.md). See [`docs/SRS_COVERAGE.md`](docs/SRS_COVERAGE.md) for requirement-by-requirement status and known gaps.

```
backend/    Node 22 + TypeScript · Fastify · MongoDB Atlas · (Baileys gateway · bot · scheduler)
frontend/   React 18 + Vite + TypeScript · organizer dashboard, traveler portal (PWA), platform-admin console
docs/       coverage, architecture notes, runbook
```

## Quick start (local)

1. **MongoDB Atlas** – create a free cluster, a database user, and allow your IP. Copy the connection string.
2. Backend
   ```bash
   cd backend
   cp .env.example .env        # set MONGODB_URI, JWT_SECRET; optionally DATA_KEY (openssl rand -hex 32)
   npm install
   npm run seed                # optional demo workspace: login demo@tripdesk.local
   npm run dev                 # API :4000 + gateway (mock WhatsApp) + bot worker + scheduler
   npm test                    # unit + wiring tests (no DB needed)
   ```
3. Frontend
   ```bash
   cd frontend
   cp .env.example .env        # VITE_API_URL=http://localhost:4000
   npm install
   npm run dev                 # http://localhost:5173
   ```
4. Sign in with an email or phone. In dev (`DEV_OTP_ECHO=true`) the OTP is shown on screen.

### Try the whole loop without WhatsApp or a payment account
Defaults are `WA_PROVIDER=mock`, `PAYMENT_PROVIDER=mock`, `LLM_PROVIDER=none` (deterministic bot).
1. Seed (or create + publish a trip). **Bot & KB → Test the bot** to chat with the bot in a sandbox.
2. **Inbox → Simulate customer message** ("Manali trip kab hai? price?"). The bot replies; the lead appears in **Leads**.
3. Say "I want to book 2 seats" → answer the prompts → say "YES" → a mock payment link is created.
   Open the link, click **Pay now** → signed webhook → booking confirmed, seats reduced, WhatsApp confirmation queued, reminders scheduled.
4. Open the traveler link (Trip → Travelers → Bookings → Manage → *Copy traveler link*), verify with the OTP (shown in dev), fill details, upload an ID, then verify it in **Trip → Documents**.

### Going real
| Capability | Switch |
|---|---|
| WhatsApp (Baileys) | `cd backend && npm i @whiskeysockets/baileys@<pinned> qrcode`, set `WA_PROVIDER=baileys`. **Pin the exact version** and read the release notes before upgrading. Use a dedicated number. |
| LLM replies | `LLM_PROVIDER=gemini` + `GEMINI_API_KEY` (or `openai`). Replies are output-checked against the grounding facts; failures fall back to deterministic text. |
| Razorpay | `PAYMENT_PROVIDER=razorpay` or per-tenant keys in **Settings → Payments**. Webhook URL: `POST {PUBLIC_API_URL}/webhooks/razorpay/{tenantId}` (events `payment_link.paid`, `payment.failed`). |
| S3 | `STORAGE_PROVIDER=s3`, `S3_BUCKET`, `npm i @aws-sdk/client-s3`. Files are always served through short-lived signed API URLs. |
| Email alerts | `SMTP_URL` + `npm i nodemailer` (otherwise alerts are logged). |
| Production | `NODE_ENV=production`, set `JWT_SECRET`, `DATA_KEY`, `DEV_OTP_ECHO=false`. The server refuses to start otherwise. |

## Pilot scope & access control
See [`docs/PRODUCT_DECISIONS.md`](docs/PRODUCT_DECISIONS.md): Phase-2 features (broadcasts, traveler expenses, waitlist) are **off by default** and switched on per tenant in the platform-admin console; bot bookings default to **human review**; RBAC matrix included. The seeded demo workspace has everything switched on.

## Processes
`ROLE=all|api|gateway|worker`. They communicate only through MongoDB (durable `inbound_queue`, `outbound_queue`, `gateway_commands`), so the gateway (long-lived sockets) can run as its own container and the API can scale or crash independently. One gateway instance must own all Baileys sessions (single active socket per tenant).

## Key design points
- **Hybrid bot**: rules + DB decide prices, seats, dates, bookings and payment links; an LLM may only rephrase grounded facts (and is rejected if it introduces any number/date/link not in the facts).
- **Money safety**: atomic seat holds, idempotent payment application (claim-by-status + webhook event ids), signature-verified webhooks, hold expiry job, gateway reconciliation for late webhooks, duplicate-payment flagging.
- **WhatsApp safety (ABR-1…10)**: replies-first window, no cold outreach, per-tenant min gap, random delay + typing, daily cap with warm-up, quiet hours, STOP opt-out, text variation, auto-stop + alert on logout/ban, manual resume.
- **Tenant isolation**: every tenant query filters by `tenant_id` from the JWT; travelers are scoped to their own booking.
- **Privacy**: IDs, documents, WhatsApp auth state and gateway secrets are AES-256-GCM encrypted at rest; ID numbers masked in lists; ID views are audit-logged; time-limited signed file URLs.
