# RateOrder Bot

Backend (API + WhatsApp workers) of the multi-tenant WhatsApp rate & order platform built from `../SRS_v2_WhatsApp_Rate_Order_Platform_Baileys.md`. The dashboard lives in `../frontend`.
Businesses link their WhatsApp by scanning a QR in the dashboard (Baileys); customers chat with a numbered
Hinglish menu bot; owners get instant order alerts and manage rates/orders from a phone-first dashboard.
**Database: MongoDB Atlas** (sessions, keys and business data).

## Quick start

```bash
cd backend
npm install
npm run genkey                # prints WA_ENC_KEY and JWT_SECRET - put them in .env
cp .env.example .env          # then fill in MONGODB_URI, WA_ENC_KEY, JWT_SECRET, ADMIN_*
npm run seed -- --rates       # optional: pilot tenant "Nakoda Iron and Cement" + sample catalogue
npm start                     # API on http://localhost:3000 (dashboard: run ../frontend)
```

**Atlas setup:** create a cluster -> Database Access (user/password) -> Network Access (allow your server IP)
-> Connect -> Drivers -> copy the `mongodb+srv://` URI into `MONGODB_URI`. Atlas is a replica set, so key writes
use real transactions (WP-3). Indexes (incl. the unique message-id dedupe index) are created on boot.

Try it without WhatsApp: `WA_PROVIDER=mock npm start` - the "link" is auto-completed and a **Simulator** tab
lets you chat as a customer through the real bot/DB/order flow.

Logins (in the frontend): tenant owners use `/` (sign up or `npm run seed`); the platform admin uses `/#/admin-login`
(seeded from `ADMIN_EMAIL`/`ADMIN_PASSWORD` on first boot).

Set `CORS_ORIGINS` to the frontend's origin if it calls the API cross-origin (not needed when using the frontend dev proxy).

## Layout

```
src/
  server.js            express app, boot, scheduler, graceful shutdown
  config.js db.js crypto.js util.js logger.js
  models/index.js      all collections (tenant-scoped)
  wa/
    authState.js       Mongo-backed Baileys auth state (encrypted creds + signal keys)      SRS 8.2
    lease.js           per-tenant DB lease + heartbeat (single instance)                    SRS 8.5
    provider.baileys.js  socket per tenant, QR/pairing, reconnect/backoff, logout handling  SRS 8.1/8.4
    provider.mock.js   dev provider                                                         SRS 8.7 (adapter)
    outbound.js        per-tenant queue: 1 msg/s, hourly/daily caps, retries, auto-pause    SRS 15
    hub.js             status persistence, inbound dedupe, boot restore, takeover, alerts   SRS 8.3
  bot/engine.js        menu state machine (state in DB)    bot/ownerCommands.js  ACCEPT/RATE/...
  services/            orders (rate snapshot, lifecycle), rates, notify, email, tenantAdmin
  routes/              auth, tenant (rates/orders/...), whatsapp (SSE), admin
test/                  unit tests (offline) + end-to-end flow test (needs MongoDB)
```

## How the key requirements are met

| SRS | Implementation |
|---|---|
| QR in dashboard, SSE stream, expiry (8.1, 12.4) | `/api/whatsapp/connect` + short-lived stream token -> `/stream` SSE; QR rendered server-side, never stored/logged; stops after 5 refreshes |
| Pairing code (FR-W2) | `connect` with `pairingPhone` |
| DB session, encrypted, tenant-isolated (WP-1..6, AC-18) | `wa_sessions.credsEnc`, `wa_keys.valueEnc` = AES-256-GCM, tenant id bound as AAD, key from env |
| Restart recovery, no QR (WC-1..5, SC-5) | `hub.start()` restores `connected/reconnecting/connecting` sessions staggered 0.3-1 s; takeover scan every 10 s; SIGTERM flushes and closes **without logout** |
| Disconnect matrix (8.4) | `provider.baileys.js#_onClose`: backoff; 515 reopen; 440 conflict; 401 wipe + no reconnect; bad session wipe; 403 error |
| Single instance (WS-1) | lease row (`lockOwner`, `lockExpiresAt`) renewed every 10 s; losing it stops the socket |
| Bot flow, CF-1..8, FR-1..8e | `bot/engine.js` (back/menu, 2-retry then owner offer, timeout, handoff, opt-out, stale-rate message, rate re-check at confirm) |
| Owner commands (7.4) | `bot/ownerCommands.js`; only registered owner/staff numbers; staff permission flags honoured |
| Rate snapshot, per-tenant order numbers | `services/orders.js` (atomic `$inc` sequence, immutable `rateSnapshot`) |
| Notifications (FR-9..12, CF-3) | WhatsApp + dashboard alert (with sound) + email; after-hours "morning" mode via scheduler |
| Ban mitigation (AB-1..9) | reply-only, no broadcast, queue + caps, typing delay, STOP honoured, auto-pause on repeated failures, risk acceptance gate (FR-W17) |
| Multi-tenant + admin (FR-A1..5) | tenant id from JWT only; `/api/tenants/:id/whatsapp/*` returns 403 on mismatch (AC-19); suspend / delete with retention / session export-restore (audited) |

## Operations

- **Baileys pinned** to `6.7.24` (exact). On a WhatsApp protocol break: upgrade in staging against a test number, run it, then deploy.
  A burst of `logged_out`/`error` sessions shows on Admin > Health.
- **Deploy:** stop the old instance (SIGTERM) before the new one takes sessions; leases make an overlap safe but noisy.
- **Backups:** Atlas continuous/daily backups include `wasessions`/`wakeys` (already ciphertext; keep `WA_ENC_KEY` in a secret manager,
  separate from the DB). Restoring an old backup of keys can desynchronise a session - a re-link may be needed.
- Changing `WA_ENC_KEY` makes every stored session unreadable (tenants must re-scan). Rotate deliberately.

## Known limitations (be aware)

- **Not yet run against a live MongoDB or real WhatsApp** in the environment it was written in: unit tests pass; modules all load;
  `test/flow.test.js` (full customer/owner flow, AC-8..18) is written but needs `TEST_MONGODB_URI`. Run it before relying on this.
  Linking a real number needs a manual QR scan on a phone.
- **One process hosts API + sockets.** The lease logic is multi-worker safe, but a QR/command hits whichever process serves the HTTP
  request, so horizontal sharding (SRS WS-2, NFR-4 beyond one worker) needs a command channel between API and workers - not built.
- Secondary alert channel is **email only** (SMTP env); SMS / second WhatsApp number are not implemented.
- Phase 2 items (UPI, invoices, credit ledger, Hindi, AI chat, broadcasts, Cloud API provider) are out of scope; the provider
  interface in `wa/` is where a Cloud API implementation would plug in.
- Interactive buttons/lists are intentionally not used (D-6); menus are numbered text.
- Baileys is unofficial: numbers can be restricted or banned (SRS section 15).
