# Software Requirements Specification (SRS)

## WhatsApp Rate & Order Platform (Multi-Tenant) with Baileys QR Linking

| Field | Value |
|---|---|
| **Product (working name)** | RateOrder Bot |
| **Pilot customer** | Nakoda Iron and Cement (authorized dealer), Jaipur, Rajasthan |
| **Document version** | 2.0 (Draft) |
| **Supersedes** | v1.0 (Nakoda-only, WhatsApp Cloud API) |
| **Key changes from v1.0** | (1) Generalized to any trader with a catalogue and frequently changing rates. (2) Multi-tenant. (3) WhatsApp connected by **scanning a QR in the dashboard using Baileys**. (4) **Sessions persisted in the database** so a server restart does not disconnect WhatsApp. |

---

## Table of Contents

1. Introduction
2. Overall Description
3. Goals and Success Criteria
4. Users and Roles
5. Scope
6. Catalogue, Rates and Branding
7. Customer Chat Flow
8. WhatsApp Connection Management (Baileys)
9. Functional Requirements
10. Order Lifecycle
11. Data Requirements
12. Interface Requirements
13. Non-Functional Requirements
14. Security and Privacy
15. WhatsApp Policy, Ban Risk and Mitigation
16. System Architecture and Technology
17. Deployment and Operations
18. Commercial Model (Appendix)
19. Phases
20. Inputs Required from Each Business
21. Assumptions, Risks and Open Issues
22. Acceptance Criteria
23. Glossary

---

## 1. Introduction

### 1.1 Purpose
This SRS defines a platform where a business (a "tenant") links its own WhatsApp number to the system by scanning a QR code in the web dashboard. Customers then chat with a menu-based bot that shows the day's rates, takes orders and notifies the owner. The owner updates rates and tracks orders from a mobile-friendly dashboard.

### 1.2 Audience
Product owner, developer/admin, pilot owner (Nakoda), and future tenants' owners/staff.

### 1.3 Product Summary
1. **WhatsApp connector** (Baileys): QR linking, persistent session, auto-reconnect.
2. **Chatbot**: menu-based, no generative AI.
3. **Notification service**: instant owner alerts for every order.
4. **Dashboard**: connection status/QR, rates, orders, customers, products, reports.
5. **Platform admin**: tenant management for the product operator.

---

## 2. Overall Description

### 2.1 Product Perspective
Standalone web platform. WhatsApp access is through **Baileys**, an unofficial WhatsApp Web (multi-device) library. Each tenant's WhatsApp number is linked as a "linked device", exactly like WhatsApp Web, so the shop's phone stays usable.

### 2.2 Key Design Decisions

| # | Decision | Reason |
|---|---|---|
| D-1 | Bot is menu-based, not AI chat | Rates and orders need exact answers |
| D-2 | WhatsApp linked by **QR scan in the dashboard** | No Meta API setup, business verification or template approval needed; fast onboarding |
| D-3 | **Baileys auth state (credentials and signal keys) is stored in the database**, not on disk | Survives restarts, redeploys and container replacement |
| D-4 | **Multi-tenant**: one isolated WhatsApp socket and session per tenant | Product is sold to many businesses |
| D-5 | WhatsApp access is wrapped in a **provider adapter interface** | Allows migration to the official Cloud API later with no change to bot logic |
| D-6 | Primary menus are **numbered text menus**, interactive buttons/lists optional | Baileys interactive messages (buttons/lists) are unreliable on non-official clients; text works everywhere |
| D-7 | Rates are stored ex-tax by default, with a per-tenant setting for tax label | Different businesses quote differently |
| D-8 | Order starts as "Pending owner confirmation"; owner confirms | Estimated total only |

### 2.3 Important Constraint: Unofficial API
Baileys is **not** an official WhatsApp product. Using it can violate WhatsApp's Terms of Service and **accounts can be restricted or banned**, especially for bulk or unsolicited messaging. v1.0 of this SRS explicitly advised avoiding unofficial tools for this reason. v2.0 adopts Baileys by decision of the product owner, so this SRS adds mitigations (Section 15) and the adapter layer (D-5) to keep a path to the official API. Tenants must be informed of this risk (FR-W17).

### 2.4 Assumptions and Dependencies
- Each tenant provides a dedicated WhatsApp number (a fresh SIM is recommended; a number that is also the owner's personal number is discouraged).
- The tenant's phone stays online periodically (a linked device can be logged out if the primary phone stays offline for a long period).
- Server runs continuously on cloud hosting with a persistent database.
- Baileys version is pinned and upgraded deliberately because the WhatsApp Web protocol changes without notice.

---

## 3. Goals and Success Criteria

### 3.1 Goals
| ID | Goal |
|---|---|
| G-1 | Customers get instant 24x7 replies with clear rates. |
| G-2 | Orders are placed entirely in WhatsApp. |
| G-3 | Owner is notified instantly of every order. |
| G-4 | Owner updates rates in about 2 minutes. |
| G-5 | Every order is recorded with a rate snapshot. |
| G-6 | A new business can be onboarded (QR scan to live bot) in under 30 minutes. |
| G-7 | WhatsApp stays connected across server restarts with no re-scan. |

### 3.2 Success Criteria
| ID | Criterion | Measure |
|---|---|---|
| SC-1 | Order without a call | End-to-end order completed in chat |
| SC-2 | 2-minute rate update | Timed on Rate Update page |
| SC-3 | No missed orders | Each order in dashboard and owner notification |
| SC-4 | Zero rate-mismatch complaints | Rate snapshot on each order |
| SC-5 | Session survives restart | After server restart, status returns to Connected without QR within 60 seconds |
| SC-6 | Pilot adoption | Nakoda uses it daily for at least 4 weeks |

---

## 4. Users and Roles

| Role | Description |
|---|---|
| **Customer** | Anyone messaging the tenant's WhatsApp number |
| **Tenant Owner** | Business owner; full control of their tenant |
| **Tenant Staff** | Views orders, updates dispatch status; limited rights |
| **Platform Admin** | Product operator; manages tenants, monitors sessions, support |

### Permission Matrix

| Capability | Owner | Staff | Platform Admin |
|---|:---:|:---:|:---:|
| Link/unlink WhatsApp (QR) | Yes | No | Yes |
| View connection status | Yes | Yes | Yes |
| Update rates | Yes | Optional (setting) | Yes |
| Manage products | Yes | No | Yes |
| View orders | Yes | Yes | Yes |
| Accept/Reject orders | Yes | Optional (setting) | Yes |
| Update dispatch/delivery status | Yes | Yes | Yes |
| Export data | Yes | No | Yes |
| Manage staff users | Yes | No | Yes |
| Create/suspend tenants | No | No | Yes |

---

## 5. Scope

### In scope (Phase 1)
- Tenant onboarding and login
- QR-based WhatsApp linking with persistent DB-stored session
- Menu-based bot (rates and orders)
- Owner notification
- Dashboard (rates, orders, customers, products, summary, export)
- Message log

### Out of scope (Phase 1)
- Online payment / UPI links
- Automatic invoice generation
- Credit ledger
- AI free-text chat
- Official WhatsApp Cloud API (supported later via adapter)
- Bulk promotional broadcasting

---

## 6. Catalogue, Rates and Branding

### 6.1 Generic Catalogue Model
Each tenant defines its own categories, items and variants.

| Level | Example (Nakoda) |
|---|---|
| Category | Cement, White Cement, Steel, Putty, Dr. Fixit, Binding Wire |
| Item/Brand | UltraTech, Birla White, Kamdhenu |
| Variant | PPC, OPC, 8 mm, 10 mm, 12 mm, 16 mm |
| Unit | bag, kg, ton, pack, bundle, piece (configurable) |

Pilot catalogue details for Nakoda still to confirm: cement types, white cement pack sizes, putty brand and sizes, Dr. Fixit products, binding wire brand and unit, steel unit (kg/ton).

### 6.2 Rate Rules
- BR-1: Every item/variant has its own rate field.
- BR-2: Every rate message shows the rate date and tax note (for example "GST extra").
- BR-3: Rates are updated by the owner; "last updated" time is stored.
- BR-4: If a rate was not updated today, the bot says: "Aaj ka rate abhi update ho raha hai, owner se confirm karwa lein."

### 6.3 Branding
- Tenant logo in the dashboard header and optionally as the WhatsApp profile photo (set manually on the phone).
- Brand logos (for example UltraTech, Kamdhenu) may be sent as images with an "Authorized Dealer" tag only if the tenant holds authorization; logo usage guidelines must be checked by the tenant.

---

## 7. Customer Chat Flow

Default language is Hinglish. All menus are **numbered text menus** (D-6). Customers may reply with the number or the item name.

### 7.1 Main Flow

| Step | Actor | Action |
|---|---|---|
| 1 | Customer | Sends any message ("Hi"). |
| 2 | Bot | "Namaste! [Shop Name] mein aapka swagat hai. Aapko kya chahiye? 1) Cement 2) White Cement 3) Steel 4) Putty 5) Dr. Fixit 6) Binding Wire 7) Rate List 8) Owner se baat. Number bhejein." (Menu is generated from the tenant's categories.) |
| 3 | Customer | Replies "1". Bot lists variants (for example UltraTech PPC, OPC). |
| 4 | Bot | Shows today's rate with date and tax note. |
| 5 | Bot | "Kitne bag chahiye?" Customer sends quantity. |
| 6 | Bot | Asks customer name, then delivery area/address. |
| 7 | Bot | Order summary (product, quantity, rate, estimated total). "1) Confirm 2) Change 3) Cancel". |
| 8 | Bot | On Confirm: "Order #1042 place ho gaya. Hum jaldi confirm karenge." Then shows shop contact. |
| 9 | Bot | Optional opt-in question after first order: "Roz ka rate chahiye? 1) Haan 2) Nahi". |

### 7.2 Flow Rules
- CF-1: "0" or the word "Menu" returns to the main menu; "9" or "Back" goes one step back, at every step.
- CF-2: Invalid input gets a polite retry, maximum 2 times, then the bot offers "Owner se baat".
- CF-3: Orders are accepted outside business hours; the order is visible instantly and the owner notification follows the tenant's after-hours setting (immediate, or at a morning time).
- CF-4: In Phase 1 the bot handles only rates and orders. Stock, delivery and other questions go to "Owner se baat".
- CF-5: **Human handoff**: when selected, the bot stops auto-replying on that chat until staff/owner resumes it from the dashboard (or after a configurable timeout, default 12 hours). The owner is alerted.
- CF-6: Session timeout: an incomplete order flow resets after 30 minutes of inactivity (configurable).
- CF-7: Group chats and broadcast/status messages are ignored by the bot.
- CF-8: Only text, and optionally images, are sent. Customer voice notes/images receive "Kripya text mein likhein" and a menu prompt.

### 7.3 Shop Contact
After an order and on "Owner se baat", the bot shows the shop's number (tap-to-call as a clickable number), address with Google Maps link and working hours, all configured per tenant.

### 7.4 Owner Commands over WhatsApp (replaces buttons)
The owner's registered number can send:
- `ACCEPT 1042`, `REJECT 1042 <reason>`
- `DISPATCH 1042`, `DELIVERED 1042`
- `RATE` (bot replies with the current rate list)
- `RATE 5 640` (set rate of item id 5 to 640, with confirmation reply)
- `ORDERS` (today's orders summary)

Commands are accepted only from numbers registered as Owner/Staff for that tenant.

---

## 8. WhatsApp Connection Management (Baileys)

This section is the core addition of v2.0.

### 8.1 Linking Flow (QR in Dashboard)

1. Owner opens **Dashboard > WhatsApp** and presses **Connect WhatsApp**.
2. Backend creates a Baileys socket for that tenant and begins emitting QR strings (`connection.update` events carrying `qr`).
3. The backend streams each QR to the dashboard in real time (Server-Sent Events or WebSocket); the browser renders it as a QR image.
4. Owner opens WhatsApp on the shop phone > **Linked devices > Link a device** and scans.
5. On success (`connection: open`) the backend saves credentials to the database, sets status **Connected**, stores the linked number, and the dashboard shows the number, connected time and a green indicator.
6. QR codes refresh automatically when they expire; after the QR retry limit (for example 5 refreshes) the attempt times out and the dashboard shows "QR expired, press Connect again".
7. Optional: **pairing code** mode (enter phone number, get an 8-character code to type on the phone) for owners scanning on the same phone that shows the dashboard.

### 8.2 Session Persistence in the Database

**Requirement:** Baileys authentication state must never depend on local files. A custom auth-state adapter replaces the default file-based state.

What must be persisted per tenant:

| Item | Description |
|---|---|
| `creds` | Account credentials object (noise key, signed identity key, registration id, me/account info, etc.) |
| Signal keys | `pre-key`, `session`, `sender-key`, `sender-key-memory`, `app-state-sync-key`, `app-state-sync-version`, and similar key types |

Rules:
- **WP-1:** Implement a database-backed auth state exposing `state.creds` and `state.keys` (get, set, and delete by key type and id), and a `saveCreds` function bound to the `creds.update` event. Wrap `keys` with Baileys' cacheable key store for performance, but write-through to the database.
- **WP-2:** Every `creds.update` event must be persisted immediately (debounced to at most 1 to 2 seconds, with guaranteed flush on shutdown).
- **WP-3:** Key writes use transactions so a crash cannot leave partial key state.
- **WP-4:** Values are serialized with Baileys' buffer-safe JSON helper (`BufferJSON` replacer/reviver) and **encrypted at rest** (for example AES-256-GCM, key held in environment/secret manager, not in the database).
- **WP-5:** Data is isolated per tenant (`tenant_id` on every row). One tenant can never read another's keys.
- **WP-6:** Auth data is excluded from logs, exports and error reports.
- **WP-7:** Platform admin can export/restore a tenant's session in an emergency; this is an audited action.

### 8.3 Startup and Restart Recovery
- **WC-1:** On application boot, the connector loads all tenants whose session status is `connected` or `reconnecting` and recreates their sockets from the stored state, with **no QR**.
- **WC-2:** Reconnects are staggered (for example 1 to 3 seconds apart per tenant) to avoid a thundering herd.
- **WC-3:** Target: status returns to Connected within 60 seconds of server restart (SC-5).
- **WC-4:** Graceful shutdown (SIGTERM): flush pending credential writes, close sockets without logging out, mark nothing as logged out.
- **WC-5:** Messages that arrive while the server is down are delivered by WhatsApp on reconnect; the bot must de-duplicate by message id (so a replayed message does not create two orders).

### 8.4 Disconnect Handling

| Disconnect reason | Behaviour |
|---|---|
| Connection lost / timed out / unavailable | Auto-reconnect with exponential backoff (for example 2s, 5s, 15s, 30s, then every 60s); status **Reconnecting** |
| Restart required (stream restart after pairing) | Recreate the socket immediately using stored credentials |
| Connection replaced (another session took over) | Stop auto-reconnect, status **Conflict**, alert owner |
| **Logged out** (device removed from the phone, or account action) | **Delete stored credentials and keys for that tenant**, status **Logged out**, alert the owner, require a new QR scan |
| Bad session / corrupted state | Clear session and require re-link; alert owner and admin |
| Unknown | Retry limited times, then status **Error** and alert admin |

- **WC-6:** Never auto-reconnect after a logout; doing so loops and risks account flags.
- **WC-7:** Dashboard shows live state: Not linked, Waiting for QR, Connecting, Connected, Reconnecting, Logged out, Conflict, Error, with last connected time and last disconnect reason.
- **WC-8:** On Logged out or Error longer than 5 minutes, the owner is alerted through a secondary channel (email, and optionally SMS or a second WhatsApp number) because the WhatsApp channel itself is down.

### 8.5 Single-Instance Guarantee
- **WS-1:** Only one process may run a given tenant's socket at a time. Use a database advisory lock or lease (tenant lock row with heartbeat). Two processes on the same session cause "connection replaced" loops and key corruption.
- **WS-2:** For horizontal scaling, tenants are sharded across worker processes; each tenant is owned by exactly one worker at a time, with automatic takeover if the owner's lease expires.

### 8.6 Dashboard Actions
- Connect / Show QR
- Pairing-code link (optional)
- Disconnect (keep session, stop bot) and Pause bot (stay connected, stop replies)
- **Log out and unlink** (calls logout, deletes session data) with confirmation
- Send test message to the owner's number
- View connection event history

### 8.7 Adapter Interface (D-5)
Bot logic depends only on this interface; Baileys is one implementation, and the Cloud API can be another.

```
WhatsAppProvider
  connect(tenantId)            -> starts or restores connection
  disconnect(tenantId)
  logout(tenantId)
  getStatus(tenantId)          -> state, phone, lastConnectedAt
  onQr(tenantId, handler)
  onMessage(tenantId, handler) -> normalized inbound message
  sendText(tenantId, to, text)
  sendImage(tenantId, to, url, caption)
  onStatusChange(tenantId, handler)
```

---

## 9. Functional Requirements

### 9.1 Chatbot (FR-1 to FR-8, retained from v1.0)

| ID | Requirement |
|---|---|
| FR-1 | Welcome message to new and returning customers. |
| FR-2 | Category selection for all of the tenant's categories. |
| FR-3 | Show current product-wise rate from the dashboard. |
| FR-4 | Collect and validate quantity (numbers only, minimum quantity), name and address. |
| FR-5 | Show order summary and ask for confirmation. |
| FR-6 | Save order to DB with a **rate snapshot**. |
| FR-7 | "Owner se baat" hands the chat to a human and alerts the owner. |
| FR-8 | If today's rate is not updated, show the rate-updating message. |

Additional:

| ID | Requirement |
|---|---|
| FR-8a | Inbound messages are de-duplicated by WhatsApp message id. |
| FR-8b | The bot ignores its own outgoing messages and messages from groups/status. |
| FR-8c | Typing indicator and a small random delay (1 to 3 seconds) before replies, to behave naturally and reduce ban risk. |
| FR-8d | Per-customer conversation state is stored in the DB so it survives restarts. |
| FR-8e | Rate List option sends all current rates in one message with date and tax note. |

### 9.2 Owner Notification

| ID | Requirement |
|---|---|
| FR-9 | On every new order, notify the owner with customer name, number, product, quantity, rate, total, address. |
| FR-10 | Channels: WhatsApp message to the owner's registered number, dashboard alert (with sound), and email backup. |
| FR-11 | Owner can accept/reject by WhatsApp text command (Section 7.4) or from the dashboard. |
| FR-12 | On accept/reject/dispatch/delivery, send a status message to the customer. |

Note: because Baileys sends ordinary messages, the 24-hour template rules of the Cloud API do not apply. Notification to the owner from the shop's own linked number goes to a different number (the owner's), and the owner should save the shop number so messages are not treated as unknown.

### 9.3 Dashboard

| ID | Requirement |
|---|---|
| FR-13 | Login for owner/staff (password or OTP). Platform admin has a separate login. |
| FR-14 | Rate Update page: all products on one screen, edit and Save to go live, show last updated time. |
| FR-15 | Rate history stored (date, user). |
| FR-16 | Orders page: order ID, customer, product, quantity, rate sold at, total, status, date; filters by date, status, product, customer. |
| FR-17 | Status flow: Pending owner confirmation -> Confirmed -> Dispatched -> Delivered / Cancelled. |
| FR-18 | Daily summary: orders, total quantity, total value. |
| FR-19 | Customer list: name, number, total orders, daily-rate opt-in. |
| FR-20 | Export to Excel/CSV. |
| FR-21 | Product add/edit/disable without a developer. |
| FR-22 | **WhatsApp page** (Section 8): QR/pairing, live status, actions, event history. |
| FR-23 | Chat handoff inbox: list of chats waiting for a human; reply from the dashboard; resume bot. |
| FR-24 | Settings: shop name, address, Maps link, contact number, working hours, tax note, minimum quantities, after-hours notification time, staff permissions, bot messages (greeting text). |
| FR-25 | Message log viewer with search by number and date. |

### 9.4 WhatsApp Connector Requirements

| ID | Requirement |
|---|---|
| FR-W1 | Link a tenant's WhatsApp via QR displayed in the dashboard. |
| FR-W2 | Optional pairing-code linking. |
| FR-W3 | Persist credentials and signal keys in the database, encrypted (WP-1 to WP-7). |
| FR-W4 | Restore all sessions automatically on restart without a QR (WC-1 to WC-5). |
| FR-W5 | Auto-reconnect with backoff; never auto-reconnect after logout (WC-6). |
| FR-W6 | Show live connection state and history in the dashboard (WC-7). |
| FR-W7 | Alert the owner by a secondary channel if disconnected for more than 5 minutes (WC-8). |
| FR-W8 | One active socket per tenant, enforced by a lock/lease (WS-1). |
| FR-W9 | Log out and unlink on request, deleting stored session data. |
| FR-W10 | Outbound message queue per tenant with rate limiting (Section 15). |
| FR-W11 | Retry failed sends a limited number of times and record delivery state (sent, delivered, read where available). |
| FR-W12 | Pause/resume bot without disconnecting. |
| FR-W13 | Pin the Baileys version; upgrades are tested against a staging number first. |
| FR-W14 | Session health check every minute (socket alive, last event time); self-heal by recreating the socket. |
| FR-W15 | Platform admin console: all tenants' session states, force reconnect, force logout, view errors. |
| FR-W16 | Event history: linked, connected, disconnected (reason code), logged out, QR requested. |
| FR-W17 | Onboarding screen shows a risk notice (unofficial connection, ban possibility, use a dedicated number) and the tenant accepts it before linking. |

### 9.5 Platform Admin

| ID | Requirement |
|---|---|
| FR-A1 | Create, suspend and delete tenants. |
| FR-A2 | Assign plan (monthly or annual), track renewal dates. |
| FR-A3 | Suspending a tenant stops its socket and bot but retains data. |
| FR-A4 | Deleting a tenant erases its session data, messages and orders after a confirmation and retention period. |
| FR-A5 | Cross-tenant health dashboard. |

---

## 10. Order Lifecycle

| Status | Meaning |
|---|---|
| Pending owner confirmation | Initial state after the customer confirms in the bot (equals "New" in v1.0 FR-17). |
| Confirmed | Owner accepted. |
| Dispatched | Goods sent. |
| Delivered | Goods received. |
| Cancelled | Customer cancelled or owner rejected. |

```
Pending owner confirmation
   |-- accept --> Confirmed --> Dispatched --> Delivered
   |-- reject / customer cancel --> Cancelled
```

Each transition stores user, source (dashboard / WhatsApp command / bot) and timestamp. Customer is messaged on Confirmed, Cancelled, Dispatched and Delivered (FR-12).

---

## 11. Data Requirements

### 11.1 Tables

`tenants`, `users`, `products`, `rates`, `rate_history`, `customers`, `orders`, `order_items`, `order_status_history`, `conversations`, `messages`, `wa_sessions`, `wa_keys`, `wa_events`, `settings`, `subscriptions`.

All business tables carry `tenant_id` (row-level isolation).

### 11.2 WhatsApp Session Tables (key addition)

```sql
CREATE TABLE wa_sessions (
  tenant_id            UUID PRIMARY KEY REFERENCES tenants(id),
  status               TEXT NOT NULL,       -- not_linked | waiting_qr | connecting | connected
                                            -- | reconnecting | logged_out | conflict | error
  creds_enc            BYTEA,               -- encrypted serialized creds
  wa_jid               TEXT,                -- linked number (jid)
  wa_name              TEXT,
  last_connected_at    TIMESTAMPTZ,
  last_disconnect_code INT,
  last_disconnect_note TEXT,
  lock_owner           TEXT,                -- worker id holding the lease
  lock_expires_at      TIMESTAMPTZ,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE wa_keys (
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  key_type    TEXT NOT NULL,                -- pre-key | session | sender-key | app-state-sync-key ...
  key_id      TEXT NOT NULL,
  value_enc   BYTEA NOT NULL,               -- encrypted serialized value
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key_type, key_id)
);

CREATE TABLE wa_events (
  id          BIGSERIAL PRIMARY KEY,
  tenant_id   UUID NOT NULL,
  event       TEXT NOT NULL,                -- qr_requested | connected | disconnected | logged_out | ...
  code        INT,
  detail      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 11.3 Other Key Fields

| Table | Key fields |
|---|---|
| `products` | id, tenant_id, category, item, brand, variant, unit, min_qty, active, sort_order, logo_ref |
| `rates` | product_id, rate, rate_date, updated_at, updated_by |
| `rate_history` | product_id, rate, date, changed_at, changed_by |
| `customers` | id, tenant_id, name, wa_jid/number, opt_in_daily_rate, created_at |
| `orders` | id, tenant_id, order_no (per-tenant sequence), customer_id, address, status, total_estimate, created_at |
| `order_items` | order_id, product_id, qty, unit, rate_snapshot, rate_date, line_total |
| `conversations` | tenant_id, customer, state, context (JSON), handoff (bool), last_activity |
| `messages` | tenant_id, wa_message_id (unique per tenant), direction, customer, body, type, status, created_at |

### 11.4 Data Rules
- Rate on an order is an immutable snapshot.
- Order numbers are sequential per tenant (for example #1042).
- `messages(tenant_id, wa_message_id)` is unique to enforce de-duplication.
- Daily backups include `wa_sessions` and `wa_keys`; backups are encrypted.
- Restoring an old backup of keys can desynchronize a session; restore procedure must note that a re-link may be needed.

---

## 12. Interface Requirements

### 12.1 Dashboard UI
Responsive, phone-first. Pages: Login, Home/Summary, Rates, Orders, Customers, Products, WhatsApp, Handoff Inbox, Message Log, Settings. Platform Admin has a separate console.

### 12.2 WhatsApp Page UI
- Status badge and number when connected.
- QR panel with countdown, auto-refresh, and "Connect again" on expiry.
- Pairing-code option.
- Buttons: Pause bot, Disconnect, Log out and unlink, Send test message.
- Event history list.

### 12.3 Backend Interfaces

| Interface | Purpose |
|---|---|
| REST API (HTTPS, JWT) | Dashboard operations |
| SSE/WebSocket `/tenants/:id/whatsapp/stream` | Live QR and status updates (authenticated, tenant-scoped) |
| Baileys socket (per tenant) | WhatsApp send/receive |
| Email (SMTP/provider) | Backup alerts |
| Optional SMS/second WhatsApp number | Disconnect alerts |

### 12.4 QR Security
- QR stream endpoint requires an authenticated owner/admin of that tenant.
- QR strings are never logged or stored.
- A QR is shown only while a link attempt is active; attempts expire automatically.

---

## 13. Non-Functional Requirements

| ID | Category | Requirement |
|---|---|---|
| NFR-1 | Performance | Bot reply within 3 seconds of receipt (excluding the intentional 1 to 3 s human-like delay, which can be set to 0). |
| NFR-2 | Availability | 99%+ uptime; auto-restart on crash (process manager/container restart policy). |
| NFR-3 | Recovery | Sessions restored without QR within 60 seconds of restart (SC-5). |
| NFR-4 | Capacity | Baseline target: 50 tenants per worker instance; design so tenants shard across workers. |
| NFR-5 | Usability | Dashboard works well on mobile; rates updated in 2 minutes. |
| NFR-6 | Backup | Daily encrypted backup; tested restore. |
| NFR-7 | Auditability | All messages and status changes logged. |
| NFR-8 | Observability | Structured logs, per-tenant connection metrics, alerts on mass disconnects. |
| NFR-9 | Maintainability | Provider adapter (Section 8.7); pinned dependencies; staging environment. |
| NFR-10 | Data durability | No session or order data stored only in memory or local disk. |
| NFR-11 | Idempotency | Duplicate inbound messages never create duplicate orders. |

---

## 14. Security and Privacy

- HTTPS everywhere; HSTS.
- Passwords hashed (Argon2/bcrypt); optional OTP; rate-limited login; session expiry.
- **Session secrets are equivalent to account access**: whoever holds `creds`/keys can act as the tenant's WhatsApp. Therefore: encryption at rest (WP-4), encryption key outside the database, least-privilege DB role for the connector, no auth data in logs or backups unencrypted.
- Strict tenant isolation in every query (row-level security recommended).
- Customer phone numbers are access-controlled and not exposed to staff beyond their tenant.
- Admin access to session data is audited.
- Data retention and deletion policy per tenant; customer data deletion on request.
- Compliance: India's data protection requirements for personal data (customer names, numbers, addresses); tenants are data fiduciaries for their customers, with the platform as processor (legal review recommended).

---

## 15. WhatsApp Policy, Ban Risk and Mitigation

### 15.1 Risk
Baileys is unofficial. Risks: account restriction or ban, sudden protocol changes breaking the connector, and device logout. A ban affects the tenant's business number.

### 15.2 Mitigations (Requirements)

| ID | Requirement |
|---|---|
| AB-1 | Bot replies **only** to customers who message first (inbound-initiated). |
| AB-2 | **No bulk or unsolicited promotional messages** in Phase 1. The daily rate is sent only to customers who opted in AND have chatted recently, at a throttled rate, or via a WhatsApp Channel posted manually. |
| AB-3 | Outbound rate limiting per tenant (for example no more than 1 message per second, hourly and daily caps configurable) and queueing. |
| AB-4 | Randomized small delays and typing indicator before replies. |
| AB-5 | Honor opt-out words ("STOP", "band karo") immediately and record them. |
| AB-6 | Recommend a dedicated, aged number; discourage brand-new numbers sending many messages on day one (warm-up). |
| AB-7 | Detect repeated send failures or "logged out" and automatically pause outbound sending. |
| AB-8 | Tenant risk acknowledgement at onboarding (FR-W17). |
| AB-9 | Keep the provider adapter so a tenant can be migrated to the official Cloud API (with its template rules and per-message costs described in v1.0 Section 8) when they want zero ban risk. |

### 15.3 Official API vs Baileys (for decision reference)

| Aspect | Baileys (this SRS) | Official Cloud API (v1.0) |
|---|---|---|
| Setup | QR scan, minutes | Meta Business account, verification, number registration |
| Cost | No per-message Meta fee | Per-message charges for templates |
| Ban risk | Higher (unofficial) | Low (official) |
| Buttons and lists | Unreliable | Fully supported |
| Number usable on phone | Yes (linked device) | No (number moves to API) |
| Stability | Can break on protocol change | Stable and supported |

---

## 16. System Architecture and Technology

### 16.1 Components

```
Browser (Dashboard)  <--HTTPS/SSE-->  API Server
                                         |
        +--------------------------------+--------------------------+
        |                                |                          |
  Bot Engine (state machine)     WhatsApp Connector Workers     Notifier
        |                       (Baileys sockets, 1 per tenant)     |
        +----------------+--------------+                          |
                         |                                         |
                    PostgreSQL  (business data + wa_sessions + wa_keys)
                         |
                  Queue/Cache (Redis, optional)
```

### 16.2 Suggested Stack (developer decides)

| Layer | Suggestion |
|---|---|
| WhatsApp | Baileys (pinned version), Node.js, wrapped by the provider adapter |
| Backend | Node.js (TypeScript) with Express/Fastify |
| Database | PostgreSQL (sessions, keys, business data) |
| Queue/cache | Redis (outbound queues, locks) or Postgres-based queue to start |
| Dashboard | React/Next.js (mobile-first) |
| Realtime | SSE or WebSocket for QR and status |
| Hosting | Cloud VPS/containers with persistent DB, HTTPS; AWS credits for pilot |
| Process mgmt | Docker with restart policy, or PM2 |

### 16.3 Design Notes
- One Node process can host many sockets, but memory grows per tenant; shard by tenant id.
- Never run two instances (for example blue/green deploy overlap) against the same tenant session; use the lease (WS-1) and drain old instances before starting new ones.
- Bot logic is a deterministic state machine; conversation state is in the DB.

---

## 17. Deployment and Operations

- Environments: development (test number), staging (test numbers), production.
- Deployments are rolling per worker with graceful shutdown (WC-4); sessions reconnect on the new instance.
- Monitoring: connected-tenant count, reconnect rate, logout rate, send failure rate, queue depth, reply latency; alert on a mass disconnect (may indicate a protocol change).
- Runbook: "Baileys stops working after a WhatsApp update": upgrade pinned version in staging, test, roll out; communicate to tenants.
- Backups: daily encrypted DB backups, restore test monthly.
- Support process for re-linking a logged-out tenant.

---

## 18. Commercial Model (Appendix)

*Indicative, from earlier discussion; not a verified market price. Validate with the pilot.*

| Item | Suggestion |
|---|---|
| Setup fee | about 5,000 to 8,000 INR one-time |
| Monthly plan | about 999 to 1,499 INR |
| Annual plan | about 9,999 to 11,999 INR |
| Higher tier | about 1,999 INR/month (staff logins, export, more capacity) |
| Sales partners | commission about 20% of first-year revenue, paid after the customer's first payment |
| Target | 25 to 50 paying tenants in year one after pilot |

With Baileys there are no Meta per-message charges, so variable cost per tenant is mainly hosting, support and the owner-alert email/SMS.

---

## 19. Phases

| Phase | Deliverable |
|---|---|
| **0 (Pilot setup)** | Provision cloud, DB, one tenant (Nakoda), test number linked by QR |
| **1 (MVP)** | Baileys connector with QR linking and DB-persisted sessions, restart recovery, bot flow, rate update, order save, owner notification, owner WhatsApp commands, basic dashboard, message log |
| **1.5** | Handoff inbox with dashboard replies, status messages polish, multi-tenant self-signup, platform admin console |
| **2** | Payment links/UPI, invoices, credit ledger, Hindi language, AI free-text help, reports, opted-in rate broadcast with throttling, optional Cloud API provider |

---

## 20. Inputs Required from Each Business

1. Shop name, logo, address, Maps link, working hours, contact number.
2. Product list: categories, brands, types, sizes, units.
3. Current rates and which items change daily.
4. Minimum order quantity, delivery area, delivery charges, loading/unloading.
5. Tax note (rates with or without GST).
6. Payment terms.
7. Owner and staff WhatsApp numbers (for notifications and commands).
8. A dedicated WhatsApp number for the bot, and access to that phone for the QR scan.
9. Existing customer list (optional).
10. Written acknowledgement of the unofficial-connection risk.

---

## 21. Assumptions, Risks and Open Issues

### 21.1 Risks

| Risk | Mitigation |
|---|---|
| Number banned/restricted | Section 15 mitigations; dedicated number; Cloud API migration path |
| Baileys breaks after a WhatsApp update | Pinned version, staging tests, monitoring, fast-patch runbook |
| Session corruption or loss | DB persistence, transactions, encrypted backups, re-link flow |
| Two processes on one session | Lease/lock (WS-1) |
| Credential theft | Encryption at rest, key outside DB, audit |
| Owner forgets rate update | FR-8 message and dashboard/WhatsApp reminder |
| Phone offline too long, device unlinked | Status alerts, ask owner to open WhatsApp periodically |
| Legal/ToS exposure for the product | Tenant risk acknowledgement; legal review; adapter for official API |

### 21.2 Open Issues
- Pilot catalogue details (cement types, pack sizes, putty brand, Dr. Fixit list, binding wire unit, steel unit).
- Whether the bot number is a new SIM or an existing business number.
- After-hours notification time and secondary alert channel (email only, or SMS too).
- Staff permissions for rate edit and accept/reject.
- Hosting after AWS credits end.
- Legal review of ToS and data-protection obligations.
- Final product name and branding.

---

## 22. Acceptance Criteria

| ID | Scenario | Expected result |
|---|---|---|
| AC-1 | Owner presses Connect on the WhatsApp page | QR appears within 5 seconds and refreshes on expiry |
| AC-2 | Owner scans QR | Status becomes Connected; number shown; credentials and keys saved in DB |
| AC-3 | Server process is restarted | Status returns to Connected within 60 seconds with no QR |
| AC-4 | Container is destroyed and recreated (new disk) | Session restores from DB; no re-scan |
| AC-5 | Owner removes the linked device from the phone | Status becomes Logged out; stored session data deleted; owner alerted; bot stops; re-scan required |
| AC-6 | Network drops for 2 minutes | Auto-reconnect with backoff; no QR needed |
| AC-7 | Two workers start for one tenant | Only one holds the lease; no "connection replaced" loop |
| AC-8 | Customer sends "Hi" | Welcome numbered menu within 3 seconds |
| AC-9 | Customer chooses Cement and a variant | Rate shown with date and tax note |
| AC-10 | Rate not updated today | Rate-updating message shown |
| AC-11 | Invalid quantity twice | Retry twice, then "Owner se baat" offered |
| AC-12 | Customer confirms order | Order ID returned; order saved with rate snapshot; status Pending owner confirmation |
| AC-13 | Order placed | Owner gets WhatsApp message, dashboard alert and email backup |
| AC-14 | Owner replies `ACCEPT 1042` | Order Confirmed; customer receives status message |
| AC-15 | Owner changes a rate after an order | Previous order keeps old snapshot rate |
| AC-16 | Duplicate inbound message delivered after restart | Only one order/response is created |
| AC-17 | Customer selects Owner se baat | Bot stops replying; shop contact shown; owner alerted; chat appears in handoff inbox |
| AC-18 | Database inspected | `creds_enc` and `value_enc` are ciphertext, not readable |
| AC-19 | Tenant A requests Tenant B's QR stream or data | Access denied |
| AC-20 | Platform admin suspends a tenant | Socket stops, bot silent, data retained |

---

## 23. Glossary

| Term | Meaning |
|---|---|
| Baileys | Open-source library implementing the WhatsApp Web multi-device protocol (unofficial) |
| Linked device | A secondary client (such as WhatsApp Web) connected to a phone's WhatsApp account |
| Auth state | Baileys credentials and signal keys needed to resume a session without a QR |
| Signal keys | Encryption keys (pre-keys, sessions, sender keys, app-state keys) used by the protocol |
| Tenant | A business using the platform with its own data and WhatsApp session |
| Lease/lock | Mechanism ensuring only one worker runs a tenant's socket |
| Handoff | Transfer of a chat from the bot to a human |
| Rate snapshot | Rate stored on an order at the time it was placed |
| Cloud API | Meta's official WhatsApp Business API |
| SSE | Server-Sent Events, one-way server-to-browser streaming |
