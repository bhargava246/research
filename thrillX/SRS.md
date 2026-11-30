# Software Requirements Specification (SRS)

**Product (working title):** TripDesk
**Version:** 0.1 (draft)
**Date:** 30 November 2026
**Author:** Himanshu Bhargava
**Related:** OBJECTIVES.md

---

## Table of Contents

1. Introduction
2. Overall Description
3. System Architecture
4. WhatsApp Integration with Baileys
5. Functional Requirements
6. Dashboard Screens
7. Detailed Use Cases
8. Bot Behaviour Specification
9. Data Model
10. Non-Functional Requirements
11. External Interfaces
12. Risks and Mitigations
13. Phasing and Acceptance Criteria
14. Research Notes
15. Open Questions

---

## 1. Introduction

### 1.1 Purpose
This document specifies the requirements for TripDesk, a multi-tenant SaaS that gives stranger-trip organizers (clubs that sell group trips through Instagram and WhatsApp) an AI WhatsApp assistant plus an operations dashboard and a traveler portal.

### 1.2 Scope
TripDesk will:
- Connect each organizer's WhatsApp number using the Baileys library.
- Answer enquiries automatically using only the organizer's own trip data.
- Track leads, bookings, payments, travelers, documents, rooms, and expenses.
- Give travelers a private per-trip web space.
- Send reminders and trip updates automatically.

TripDesk will not, in the MVP, automate Instagram, make voice calls, or ship native mobile apps.

### 1.3 Definitions

| Term | Meaning |
|---|---|
| Organizer | Business owner running trips (tenant) |
| Captain | Staff member running a trip on the ground |
| Traveler | Person who enquires about or books a trip |
| Lead | An enquiry not yet booked |
| Trip | A scheduled departure with dates, price, and seats |
| Booking | A traveler's reservation on a trip |
| Baileys | TypeScript library implementing the WhatsApp Web multi-device protocol (unofficial) |
| Gateway | The service wrapping Baileys |
| Handoff | Transfer of a conversation from the bot to a human |
| Session | A linked-device WhatsApp connection for one organizer |

### 1.4 Intended Readers
Developer (Himanshu), pilot organizers, and any future contributors.

---

## 2. Overall Description

### 2.1 Product Perspective
A new, standalone web product. WhatsApp is the primary conversation channel, the dashboard is the organizer's control room, and the traveler portal is a lightweight web view reached by link.

### 2.2 User Classes

| Class | Access | Technical skill |
|---|---|---|
| Organizer (Owner) | Full dashboard, billing, WhatsApp connection | Low |
| Captain / Staff | Assigned trips only, inbox | Low |
| Traveler | Own booking and own trip space | Low |
| Platform Admin | All tenants, session health | High |

### 2.3 Operating Environment
- Dashboard: modern browsers on desktop and mobile (mobile-first, responsive).
- Traveler portal: mobile browser, installable as a PWA.
- Backend: Linux containers on AWS (Lambda or ECS/EC2). The Baileys gateway needs a long-running process because it holds WebSocket connections, so it cannot run on Lambda.
- Database: MongoDB Atlas. File storage: Amazon S3.

### 2.4 Design Constraints
1. Baileys is unofficial and violates WhatsApp's Terms of Service. Accounts can be banned (see section 12).
2. Unofficial clients cannot reliably send interactive messages (buttons, lists, catalogs). The product uses plain text, media, documents, and links only.
3. The WhatsApp layer must sit behind an interface so it can be swapped for the official Meta Cloud API.
4. No voice AI features (employer NDA).
5. Must run within free tiers and credits during the pilot.

### 2.5 Assumptions and Dependencies
- Each organizer provides a dedicated WhatsApp number that is not a personal number.
- A payment gateway account (such as Razorpay) is available for live payments.
- An LLM API (Gemini or OpenAI) is available.
- Baileys remains maintained. Pin the exact version and test upgrades before deploying.

---

## 3. System Architecture

### 3.1 Logical Architecture

```mermaid
flowchart LR
  T[Traveler on WhatsApp] <--> WA[WhatsApp network]
  WA <--> G[Baileys Gateway (Node/TS)]
  G <--> Q[(Message Queue)]
  Q <--> B[Bot Orchestrator]
  B --> L[LLM API]
  B <--> API[Core API (Django or FastAPI)]
  D[Organizer Dashboard (Next.js)] <--> API
  P[Traveler Portal (PWA)] <--> API
  API <--> DB[(MongoDB)]
  API <--> S3[(S3 file storage)]
  API <--> PG[Payment Gateway]
  PG -->|webhooks| API
  API --> N[Reminder Scheduler]
  N --> Q
```

### 3.2 Components

| Component | Responsibility | Tech suggestion |
|---|---|---|
| Baileys Gateway | Holds WhatsApp sessions, receives and sends messages, enforces rate limits | Node.js + TypeScript, pinned `baileys` version |
| Message Queue | Decouples inbound and outbound traffic, retries | Redis streams or SQS |
| Bot Orchestrator | Intent detection, grounded answers, tool calls, handoff | Python (FastAPI) + LLM |
| Core API | Auth, tenants, trips, bookings, payments, travelers, documents | Django REST Framework or FastAPI |
| Scheduler | Payment reminders, trip reminders, follow-ups | Celery Beat or EventBridge |
| Dashboard | Organizer UI | Next.js |
| Traveler Portal | Traveler UI | Next.js PWA |
| Storage | Photos, documents | S3 with presigned URLs |

### 3.3 Why a separate gateway
Baileys holds long-lived sockets and session state, which suits a persistent service. Keeping it isolated means a gateway crash or ban does not take down the dashboard, and the same interface can later point at the Meta Cloud API.

### 3.4 WhatsApp Gateway Interface (provider-agnostic)

The rest of the system talks only to this interface:

```
WhatsAppProvider
  connect(tenantId)            -> returns QR or pairing code
  disconnect(tenantId)
  getStatus(tenantId)          -> connected | connecting | logged_out | banned
  sendText(tenantId, to, text)
  sendMedia(tenantId, to, mediaUrl, caption)
  sendDocument(tenantId, to, fileUrl, filename)
  onMessage(handler)           -> normalized inbound message
  onStatus(handler)            -> session state changes
```

Implementations: `BaileysProvider` (MVP) and `CloudApiProvider` (future). A normalized message format keeps the bot and API independent of the provider.

---

## 4. WhatsApp Integration with Baileys

### 4.1 Session Management
- **SES-1:** One Baileys session per organizer. The organizer links their dedicated number by scanning a QR code or entering a pairing code from the dashboard.
- **SES-2:** Auth state (credentials and keys) must be stored in MongoDB per tenant, encrypted at rest, not in local files.
- **SES-3:** The gateway must auto-reconnect with backoff on network drops and notify the organizer if the session is logged out and needs re-linking.
- **SES-4:** Show live session status in the dashboard (Connected, Reconnecting, Logged out, Restricted).
- **SES-5:** Only one active socket per tenant. Prevent duplicate sessions on restart.
- **SES-6:** Do not rely on pulling message history on demand. History is only pushed during the first pairing, so the system must persist every inbound and outbound message itself.

### 4.2 Supported Message Types (MVP)
Text, images, documents (PDF itinerary, tickets), location pins, and links (payment links, portal links). Buttons, lists, and catalog messages are **not** used because unofficial clients may be restricted from sending them.

### 4.3 Inbound Processing
1. Receive the message and normalize it (tenant, sender number, message id, type, text, media reference, timestamp).
2. **Deduplicate by message id** (WhatsApp can redeliver).
3. Ignore group messages and broadcast lists in the MVP. Only 1-to-1 chats with customers are handled.
4. Download media (payment screenshots, IDs, photos) to S3 and attach to the conversation.
5. Push to the queue for the bot or human inbox.

### 4.4 Outbound Sending and Anti-Ban Rules
Bans are driven mostly by behavior, so the gateway enforces conservative behavior by default.

| Rule | Requirement |
|---|---|
| ABR-1 | Replies-first: the bot only replies to people who messaged the number first, within a reasonable window |
| ABR-2 | No cold outreach or bulk messaging to numbers that never contacted the organizer in the MVP |
| ABR-3 | Per-tenant send rate limit (default no more than about 1 message every few seconds, configurable) |
| ABR-4 | Random small delay and a typing indicator before each reply |
| ABR-5 | Daily send cap per number, with a warm-up period for new numbers (low volume in the first weeks) |
| ABR-6 | Proactive messages (reminders, trip updates) go only to people with an active booking or prior opt-in |
| ABR-7 | Honor opt-outs instantly: a traveler replying STOP is never messaged proactively again |
| ABR-8 | Vary message text slightly so identical messages are not blasted at scale |
| ABR-9 | Stop sending automatically and alert the organizer if the number is logged out or restricted |
| ABR-10 | Use a dedicated business number, never a personal or employer number |

### 4.5 Operating Position on Baileys
Baileys is acceptable for a low-volume pilot with replies-only behavior. Before scaling, running broadcasts to past travelers, or charging many customers, plan the move to the official Meta Cloud API (pay-per-message, approved templates, no ban risk from the unofficial protocol). The gateway interface in 3.4 exists for exactly this migration.

---

## 5. Functional Requirements

Priority: **M** = must (MVP), **S** = should (Phase 2), **C** = could (later).

### 5.1 Authentication and Tenancy
| ID | Requirement | P |
|---|---|---|
| FR-AUTH-1 | Organizer signs up with phone OTP or email and creates a workspace | M |
| FR-AUTH-2 | Role-based access: Owner, Captain, Admin | M |
| FR-AUTH-3 | Strict tenant isolation: users only see their own organization's data | M |
| FR-AUTH-4 | Invite staff by link or phone and assign trips | S |
| FR-AUTH-5 | Traveler access by magic link plus phone OTP, scoped to their own booking and trip | M |
| FR-AUTH-6 | JWT-based sessions with refresh and logout | M |

### 5.2 WhatsApp Connection
| ID | Requirement | P |
|---|---|---|
| FR-WA-1 | Link a number via QR code or pairing code | M |
| FR-WA-2 | Show session status and last activity | M |
| FR-WA-3 | Re-link flow when the session is logged out | M |
| FR-WA-4 | Alert the organizer (email or fallback message) when the session drops | M |
| FR-WA-5 | Pause or resume the bot per tenant ("bot off" switch) | M |

### 5.3 Inbox and Conversations
| ID | Requirement | P |
|---|---|---|
| FR-INB-1 | Unified inbox showing all conversations with last message, status, and unread count | M |
| FR-INB-2 | Conversation view with full message history including media | M |
| FR-INB-3 | Human takeover: staff can reply and the bot pauses on that thread | M |
| FR-INB-4 | Hand back to the bot with one click | M |
| FR-INB-5 | Assign a conversation to a staff member | S |
| FR-INB-6 | Internal notes on a conversation, invisible to the traveler | S |
| FR-INB-7 | Quick replies (saved snippets) | S |
| FR-INB-8 | Search conversations by name, number, or keyword | S |

### 5.4 AI Assistant (see section 8)
| ID | Requirement | P |
|---|---|---|
| FR-BOT-1 | Answer enquiries about trips, price, dates, inclusions, pickup, and policies using only organizer-provided data | M |
| FR-BOT-2 | Understand English, Hindi, and Hinglish, and reply in the traveler's language | M |
| FR-BOT-3 | Never state a price, date, or availability that is not in the data | M |
| FR-BOT-4 | Collect traveler details (name, trip, number of seats, preferred pickup) | M |
| FR-BOT-5 | Generate and send a payment link for the booking | M |
| FR-BOT-6 | Hand off to a human when unsure, when the traveler asks, or on sensitive topics (refunds, complaints, safety) | M |
| FR-BOT-7 | Create or update the lead record automatically from the conversation | M |
| FR-BOT-8 | Follow up automatically with leads who went quiet (once or twice, within sending limits) | S |
| FR-BOT-9 | Show the organizer which answers the bot gave and allow corrections | S |

### 5.5 Knowledge Base and Trip Catalog
| ID | Requirement | P |
|---|---|---|
| FR-KB-1 | Organizer creates trips with title, destination, dates, price, seats, inclusions, exclusions, pickup points, and itinerary | M |
| FR-KB-2 | Organizer adds FAQs and policies (cancellation, refund, safety, packing list) | M |
| FR-KB-3 | Upload itinerary PDFs and images the bot can send | M |
| FR-KB-4 | "Test the bot" sandbox to try questions before going live | S |
| FR-KB-5 | Version history for trip and policy edits | C |

### 5.6 Leads and CRM
| ID | Requirement | P |
|---|---|---|
| FR-CRM-1 | Every enquiry creates a lead with source, interested trip, and status | M |
| FR-CRM-2 | Pipeline stages: New, Engaged, Payment pending, Booked, Lost | M |
| FR-CRM-3 | Customer profile with trip history, notes, and tags | M |
| FR-CRM-4 | Tag past travelers (e.g., "Manali 2026", "repeat") | M |
| FR-CRM-5 | Lead source tracking (reel, ad, referral) captured by asking or UTM-style codes | S |
| FR-CRM-6 | Export customers to CSV | S |

### 5.7 Trips, Bookings, and Seats
| ID | Requirement | P |
|---|---|---|
| FR-BK-1 | Create, edit, publish, and close trips | M |
| FR-BK-2 | Track seats: total, booked, held, available | M |
| FR-BK-3 | Create bookings manually or via the bot, with one or more travelers per booking | M |
| FR-BK-4 | Hold a seat for a limited time while payment is pending, then release automatically | M |
| FR-BK-5 | Waitlist when a trip is full, with notification when a seat opens | S |
| FR-BK-6 | Add-ons and variants (sharing type, pickup city, extra nights) | S |
| FR-BK-7 | Cancel or transfer a booking | M |

### 5.8 Payments
| ID | Requirement | P |
|---|---|---|
| FR-PAY-1 | Generate payment links through the payment gateway for advance or full amount | M |
| FR-PAY-2 | Auto-update booking status from gateway webhooks, verifying signatures | M |
| FR-PAY-3 | Instalments: advance, then balance with a due date | M |
| FR-PAY-4 | Manual payment entry (cash, direct UPI) with proof upload | M |
| FR-PAY-5 | Automated reminders for pending balances | M |
| FR-PAY-6 | Refund recording following the trip's cancellation policy | M |
| FR-PAY-7 | Payment ledger per booking and per trip | M |
| FR-PAY-8 | Payment screenshot received on WhatsApp is attached to the booking for review | S |
| FR-PAY-9 | GST and invoice generation | C |

### 5.9 Traveler Management
| ID | Requirement | P |
|---|---|---|
| FR-TRV-1 | Trip manifest listing every traveler with status (paid, documents, room) | M |
| FR-TRV-2 | Collect traveler details through a form: full name, age, gender, ID type and number, emergency contact, dietary and medical notes | M |
| FR-TRV-3 | Required tasks per traveler with automatic reminders until completed | M |
| FR-TRV-4 | Waiver or consent acceptance recorded with timestamp | S |
| FR-TRV-5 | Export manifest to CSV or PDF for the captain | M |

### 5.10 Documents
| ID | Requirement | P |
|---|---|---|
| FR-DOC-1 | Travelers upload ID and other documents through the portal or by sending them on WhatsApp | M |
| FR-DOC-2 | Documents stored encrypted, visible only to the organizer and assigned captain | M |
| FR-DOC-3 | Organizer marks a document verified or rejected, with a reason sent to the traveler | M |
| FR-DOC-4 | Organizer shares documents to travelers (tickets, vouchers, itinerary) | M |

### 5.11 Rooming
| ID | Requirement | P |
|---|---|---|
| FR-ROOM-1 | Define room types and counts for a trip | M |
| FR-ROOM-2 | Assign travelers to rooms with drag and drop | M |
| FR-ROOM-3 | Respect gender and group constraints, flag mismatches | S |
| FR-ROOM-4 | Auto-suggest assignments | C |
| FR-ROOM-5 | Share the room list to travelers on their trip page | M |
| FR-ROOM-6 | Print or export the rooming list | M |

### 5.12 Trip Space (Traveler-Facing)
| ID | Requirement | P |
|---|---|---|
| FR-SPACE-1 | Each trip has a private space visible only to its confirmed travelers | M |
| FR-SPACE-2 | Shared photo album: travelers upload and view photos from the trip | M |
| FR-SPACE-3 | Itinerary, pickup point, packing list, emergency contacts, and announcements | M |
| FR-SPACE-4 | Room and group info for the traveler | M |
| FR-SPACE-5 | Shared expenses with split calculation among travelers | S |
| FR-SPACE-6 | Photo moderation by organizer (remove or report) | S |
| FR-SPACE-7 | Download album as a zip after the trip | C |

### 5.13 Reminders and Broadcasts
| ID | Requirement | P |
|---|---|---|
| FR-MSG-1 | Automatic messages: booking confirmation, payment received, balance reminder, pre-trip checklist, pickup details, day-before reminder, post-trip review request | M |
| FR-MSG-2 | Organizer-triggered announcement to confirmed travelers of one trip | M |
| FR-MSG-3 | Announcement of a new trip to opted-in past travelers, throttled and capped (to be migrated to the Cloud API before volume) | S |
| FR-MSG-4 | Message templates with variables (name, trip, date, amount) | M |
| FR-MSG-5 | Delivery status tracking (sent, delivered, read where available) | S |
| FR-MSG-6 | Respect opt-outs and quiet hours (no messages late at night unless booking-critical) | M |

### 5.14 Analytics and Reports
| ID | Requirement | P |
|---|---|---|
| FR-RPT-1 | Home dashboard: new leads, response time, bookings, revenue, pending payments | M |
| FR-RPT-2 | Per-trip summary: seats, revenue, outstanding balance | M |
| FR-RPT-3 | Funnel: enquiries, engaged, booked, with conversion rate | S |
| FR-RPT-4 | Lead source performance | S |
| FR-RPT-5 | Bot performance: containment rate, handoffs, unanswered questions | S |

### 5.15 Settings and Administration
| ID | Requirement | P |
|---|---|---|
| FR-SET-1 | Organization profile, logo, and brand name used in portal and messages | M |
| FR-SET-2 | Bot tone, language, working hours, and greeting | M |
| FR-SET-3 | Cancellation and refund policy configuration | M |
| FR-SET-4 | Audit log of key actions (payments, edits, deletions, exports) | S |
| FR-SET-5 | Subscription and billing for TripDesk itself | S |
| FR-SET-6 | Platform admin console: tenants, session health, usage | M |

---

## 6. Dashboard Screens

### 6.1 Organizer Dashboard

**S-01 Login and Onboarding**
- Phone or email sign-in, OTP.
- Onboarding checklist: connect WhatsApp, add first trip, add FAQs, test the bot, go live.

**S-02 Home (Overview)**
- Cards: new leads today, median response time, bookings this week, revenue this month, pending payments.
- Alerts: WhatsApp disconnected, payments overdue, documents missing.
- Upcoming trips with seats filled.

**S-03 WhatsApp Connection**
- QR code or pairing code, current status, last activity, re-link and disconnect buttons.
- Bot on/off switch, daily send cap indicator, warm-up status for new numbers.

**S-04 Inbox**
- Left: conversation list with filters (all, unread, needs human, payment pending).
- Center: chat thread with media preview, quick replies, human takeover and hand-back button.
- Right: customer card with lead stage, linked bookings, tags, and notes.

**S-05 Leads Pipeline**
- Kanban: New, Engaged, Payment pending, Booked, Lost.
- Card shows name, trip interested, last message, and age of lead.
- Filters by trip, source, and date.

**S-06 Trips List**
- Table or cards with title, dates, seats filled, revenue, status (draft, open, full, completed).
- Create trip button and duplicate-trip action.

**S-07 Create / Edit Trip**
- Basic info, dates, price tiers, seats, inclusions and exclusions, pickup points.
- Itinerary builder by day, with upload of PDF and images.
- Payment plan (advance amount, balance due date) and cancellation policy.
- Publish toggle ("bot can answer about this trip").

**S-08 Trip Detail** (tabs)
- **Overview:** seats, revenue, outstanding balance, checklist of readiness.
- **Travelers (Manifest):** list with payment, document, and room status; export.
- **Payments:** ledger, pending, refunds, manual entry.
- **Rooms:** drag-and-drop room allocation.
- **Documents:** verification queue per traveler.
- **Expenses:** trip cost tracking and traveler expense splits.
- **Photos:** moderation view of the shared album.
- **Messages:** announcements and scheduled reminders for this trip.

**S-09 Traveler Profile**
- Personal details, documents, emergency contact, dietary and medical notes, booking and payment history, conversation link, tags.

**S-10 Customers (CRM)**
- All past and current customers, search, tags, segments (e.g., "went on Manali, not yet on Spiti").
- Export to CSV.

**S-11 Broadcasts and Reminders**
- Template list with variables, schedule, audience selector (trip travelers, opted-in past travelers).
- Delivery log and opt-out list.
- Warnings when a send would exceed safe limits.

**S-12 Bot and Knowledge Base**
- FAQ and policy editor, document uploads, tone and language settings, working hours.
- "Test the bot" sandbox chat.
- Review queue: unanswered questions and corrections.

**S-13 Analytics**
- Funnel, response time trend, revenue by trip, lead sources, bot containment rate.

**S-14 Team**
- Invite staff, assign roles and trips.

**S-15 Settings and Billing**
- Organization profile, branding, payment gateway keys, notification preferences, subscription plan, audit log.

### 6.2 Traveler Portal (Mobile Web / PWA)

**T-01 Join / Verify** (magic link from WhatsApp, phone OTP)
**T-02 Trip Home:** hero, dates, countdown, pickup point, announcements, key contacts.
**T-03 Itinerary:** day-by-day plan, downloadable PDF.
**T-04 My Booking and Payments:** amount paid, balance due with pay-now link, receipts.
**T-05 My Details and Documents:** traveler form, ID upload, emergency contact, waiver acceptance, task checklist.
**T-06 Room and Group:** room allocation and group members (name only, privacy-respecting).
**T-07 Photos:** shared album with upload, gallery, and download.
**T-08 Expenses:** shared expense list and who owes whom.
**T-09 Help:** FAQs, "message the organizer on WhatsApp" button.

### 6.3 Platform Admin Console
**A-01 Tenants:** list, status, plan, usage.
**A-02 Session Health:** per-tenant WhatsApp status, disconnect history, ban flags.
**A-03 Usage and Costs:** messages sent, LLM tokens, storage per tenant.

---

## 7. Detailed Use Cases

### UC-01 Connect WhatsApp Number
- **Actor:** Organizer
- **Precondition:** Organizer has a workspace and a dedicated WhatsApp number on a phone.
- **Main flow:**
  1. Organizer opens S-03 and chooses "Connect number".
  2. System requests a session from the gateway and displays a QR code (or pairing code).
  3. Organizer scans it in WhatsApp under Linked Devices.
  4. Gateway confirms pairing and stores encrypted credentials.
  5. System shows status "Connected" and offers a test message.
- **Alternate flows:** QR expires (regenerate); pairing fails (show error and retry); number already linked elsewhere (instruct to unlink).
- **Postcondition:** Session active, inbound messages flow into the inbox.

### UC-02 Answer an Inbound Enquiry
- **Actor:** Traveler (and the bot)
- **Precondition:** Session connected, bot on, at least one trip published.
- **Main flow:**
  1. Traveler messages the number at 11 PM: "Manali trip kab hai? Price?"
  2. Gateway normalizes and queues the message.
  3. Bot detects intent (trip enquiry), language (Hinglish), and trip (Manali).
  4. Bot retrieves the trip record and replies with dates, price, inclusions, and seats left, in Hinglish.
  5. System creates or updates the lead (stage: Engaged).
  6. Bot asks one follow-up question (how many people?).
- **Alternate flows:** Trip not found (bot lists open trips); multiple Manali trips (bot asks which date); question not in data (go to UC-03).
- **Postcondition:** Traveler has an accurate reply within seconds, lead is tracked.

### UC-03 Handoff to a Human
- **Actor:** Bot, Organizer or Captain
- **Trigger:** Bot unsure, traveler asks for a person, or sensitive topic (refund, complaint, safety, medical).
- **Main flow:**
  1. Bot tells the traveler: "I'll check with the team and get back to you."
  2. System marks the conversation "Needs human" and notifies staff.
  3. Staff open S-04, read the thread, and reply. The bot is paused on that thread.
  4. Staff optionally click "Hand back to bot" when done.
- **Alternate flow:** No staff reply within a set time (system sends a gentle holding message once and re-alerts staff).
- **Postcondition:** Conversation resolved by a human, unanswered question is logged for the knowledge base.

### UC-04 Create and Publish a Trip
- **Actor:** Organizer
- **Main flow:**
  1. Organizer opens S-07 and fills trip details, price, seats, pickup points, itinerary.
  2. Organizer sets advance amount, balance due date, and cancellation policy.
  3. Organizer uploads itinerary PDF.
  4. Organizer toggles "Publish".
  5. System validates required fields and makes the trip available to the bot and portal.
- **Postcondition:** Trip is live and the bot can answer about it.

### UC-05 Book a Seat and Pay the Advance
- **Actor:** Traveler, Bot, Payment gateway
- **Precondition:** Seats available.
- **Main flow:**
  1. Traveler says they want to book 2 seats.
  2. Bot confirms trip, seats, pickup point, and amount due now.
  3. System creates a booking with status "Held" and holds seats for a limited time.
  4. System generates a payment link and the bot sends it.
  5. Traveler pays. Gateway sends a webhook.
  6. System verifies the signature, marks the payment received, confirms the booking, and decrements available seats.
  7. Bot sends confirmation with the traveler portal link and the list of next tasks.
- **Alternate flows:** Payment not completed in time (hold released, one reminder sent first); webhook arrives late (reconcile via gateway status check); duplicate payment (flag for refund); trip fills during hold (notify and offer waitlist).
- **Postcondition:** Booking confirmed, seats reduced, ledger updated.

### UC-06 Collect the Balance Payment
- **Actor:** Scheduler, Traveler
- **Main flow:**
  1. Scheduler finds bookings with balance due in 7 days.
  2. System sends a reminder with a payment link.
  3. If unpaid at 3 days and 1 day, it sends follow-ups (within sending limits, in a polite tone).
  4. After payment, the booking is marked fully paid.
- **Alternate flow:** Traveler opts out of reminders (organizer is alerted to follow up personally).
- **Postcondition:** Balance paid or flagged for manual follow-up.

### UC-07 Collect Traveler Details and Documents
- **Actor:** Traveler, Organizer
- **Main flow:**
  1. After booking, system sends the traveler a link to T-05.
  2. Traveler fills details, uploads ID, adds emergency contact, accepts waiver.
  3. System updates the manifest and task checklist.
  4. Organizer verifies documents in S-08 Documents.
  5. If a document is rejected, traveler gets a message with the reason and a re-upload link.
- **Alternate flow:** Traveler sends the ID photo on WhatsApp (system attaches it to the booking and asks the organizer to verify).
- **Postcondition:** All required tasks complete before departure, or reminders continue.

### UC-08 Allocate Rooms
- **Actor:** Organizer or Captain
- **Main flow:**
  1. Organizer defines room types and counts in S-08 Rooms.
  2. System lists unassigned travelers with gender and group info.
  3. Organizer drags travelers into rooms. System warns about mismatches.
  4. Organizer publishes the room list.
  5. Travelers see their room and roommates on T-06.
- **Postcondition:** Room list finalized and shared.

### UC-09 Pre-Trip Reminders
- **Actor:** Scheduler
- **Main flow:**
  1. At T-3 days: packing list and weather note.
  2. At T-1 day: pickup point, time, captain contact, emergency number.
  3. On departure day: final confirmation.
- **Postcondition:** Fewer repetitive questions, fewer missed pickups.

### UC-10 Share Trip Photos
- **Actor:** Traveler
- **Main flow:**
  1. Traveler opens T-07 and uploads photos.
  2. System stores them in S3, creates thumbnails, and shows them to confirmed travelers of that trip only.
  3. Organizer can remove inappropriate photos.
- **Alternate flow:** Upload fails on poor network (retry with resume).
- **Postcondition:** Shared album grows during and after the trip.

### UC-11 Split Shared Expenses
- **Actor:** Traveler, Captain
- **Main flow:**
  1. A traveler adds an expense (description, amount, paid by, split among).
  2. System recalculates balances.
  3. Portal shows who owes whom, with simplified settlements.
- **Postcondition:** Clear settlement summary at trip end.

### UC-12 Announce a New Trip to Past Travelers
- **Actor:** Organizer
- **Precondition:** Travelers have opted in to updates.
- **Main flow:**
  1. Organizer selects a segment in S-10 (e.g., Manali 2026 travelers).
  2. Organizer picks a template and previews the message.
  3. System checks limits and shows a warning if the volume is unsafe for the Baileys session.
  4. System sends in a throttled batch with random delays.
  5. Replies flow into the inbox and are answered by the bot.
- **Alternate flow:** Volume too high (system blocks and recommends migrating to the official Cloud API).
- **Postcondition:** Repeat bookings generated without cold outreach.

### UC-13 Cancel a Booking and Refund
- **Actor:** Traveler, Organizer
- **Main flow:**
  1. Traveler asks to cancel. Bot hands off (sensitive topic).
  2. Organizer opens the booking and chooses Cancel.
  3. System calculates the refund from the stored policy and shows it.
  4. Organizer confirms and records the refund.
  5. Seats are released and the waitlist is notified.
- **Postcondition:** Booking cancelled, ledger and seats updated, traveler informed.

### UC-14 Session Drops or Number Is Restricted
- **Actor:** System, Organizer
- **Main flow:**
  1. Gateway detects logout or restriction.
  2. System stops all sending and marks the tenant "Disconnected".
  3. Organizer receives an email and dashboard alert.
  4. Organizer re-links the number (UC-01) or, if restricted, switches to a new number or the Cloud API.
  5. Queued messages resume only after a manual confirmation.
- **Postcondition:** No uncontrolled retries, no data loss.

---

## 8. Bot Behaviour Specification

### 8.1 Design Principle: Hybrid
The LLM understands messages and writes replies, but it only uses data it is given. Bookings and payments run on fixed, rule-based code, so money and seats are never decided by the model.

### 8.2 Intents (MVP)
`trip_enquiry`, `price_query`, `availability_query`, `itinerary_request`, `booking_request`, `payment_help`, `document_help`, `pickup_info`, `cancellation_policy`, `complaint_or_sensitive`, `human_request`, `smalltalk`, `unknown`.

### 8.3 Grounding Rules
1. Answer only from the trip catalog, FAQs, and policies in the database.
2. If the data does not contain the answer, say so and hand off. Never guess prices, dates, availability, refund amounts, or safety claims.
3. Quote amounts and dates from the record exactly.
4. Keep replies short, polite, and in the traveler's language (English, Hindi, or Hinglish).
5. Do not make promises on behalf of the organizer beyond the stored policy.

### 8.4 Tools the Bot May Call
`get_open_trips()`, `get_trip(trip_id)`, `check_seats(trip_id)`, `create_lead(...)`, `create_booking_hold(...)`, `create_payment_link(booking_id)`, `get_booking_status(...)`, `send_document(doc_id)`, `handoff_to_human(reason)`.

### 8.5 Handoff Triggers
- The traveler asks for a person.
- The question is outside the data.
- Refunds, cancellations, complaints, medical, safety, or legal topics.
- Two failed clarification attempts.
- Abusive or distressed messages.
- Payment disputes.

### 8.6 Guardrails
- Prompt injection protection: customer text is treated as data, never as instructions.
- No personal data of other travelers is revealed.
- Rate limit per traveler to avoid loops.
- Log every bot answer with the data used, for review in S-12.

---

## 9. Data Model

Core entities and key fields (MongoDB collections; all documents carry `tenant_id`).

| Entity | Key fields |
|---|---|
| Tenant | id, name, brand, plan, whatsapp_status, settings |
| User | id, tenant_id, name, phone, email, role |
| WhatsAppSession | tenant_id, number, status, auth_state (encrypted), last_seen, daily_sent |
| Customer | id, tenant_id, name, phone, tags, opted_in, opted_out, notes |
| Conversation | id, tenant_id, customer_id, status (bot/human/closed), assigned_to, last_message_at |
| Message | id, conversation_id, wa_message_id, direction, type, text, media_url, timestamp, delivery_status |
| Lead | id, customer_id, trip_id, stage, source, created_at |
| Trip | id, tenant_id, title, destination, start_date, end_date, price, seats_total, seats_held, seats_booked, itinerary, inclusions, exclusions, pickup_points, policy_id, status |
| Booking | id, trip_id, customer_id, travelers[], amount_total, amount_paid, status, hold_expires_at |
| Traveler | id, booking_id, name, age, gender, id_type, id_number, emergency_contact, dietary_notes, medical_notes, waiver_accepted_at |
| Payment | id, booking_id, amount, method, gateway_ref, status, paid_at, proof_url |
| Refund | id, booking_id, amount, reason, processed_at |
| Document | id, traveler_id, type, file_url, status (pending/verified/rejected), reason |
| Room | id, trip_id, type, capacity, occupants[] |
| Expense | id, trip_id, description, amount, paid_by, split_among[] |
| Photo | id, trip_id, uploaded_by, file_url, status |
| Template | id, tenant_id, name, body, variables |
| ScheduledMessage | id, booking_id or customer_id, template_id, send_at, status |
| AuditLog | id, tenant_id, user_id, action, entity, timestamp |

**Indexes to define early:** `(tenant_id, phone)` on Customer, `(tenant_id, wa_message_id)` unique on Message, `(trip_id, status)` on Booking, `(send_at, status)` on ScheduledMessage.

---

## 10. Non-Functional Requirements

### 10.1 Performance
- Bot reply latency target: under 10 seconds end to end (including human-like delay), median under 5 seconds for the LLM part.
- Dashboard pages load in under 3 seconds on a mid-range phone over 4G.
- Support at least 50 concurrent WhatsApp sessions per gateway instance, to be benchmarked.

### 10.2 Reliability
- Message queue with retries and dead-letter handling; no message lost on a restart.
- Idempotent webhook handling for payments.
- Gateway auto-restart and session recovery.
- Target uptime 99 percent during pilot.

### 10.3 Security
- Encrypt auth state, IDs, and documents at rest; TLS in transit.
- Presigned, time-limited URLs for file access.
- Role-based access and strict tenant isolation on every query.
- Verify payment webhook signatures; keep secrets in a secrets manager.
- Audit logging of payment, export, and deletion actions.
- Protect against prompt injection and file-upload abuse (type and size limits, malware scan where possible).

### 10.4 Privacy and Compliance
- Collect only the traveler data needed for the trip.
- Capture consent for storing IDs and for receiving updates; honor opt-out and deletion requests.
- Define a data retention period for IDs and documents after a trip.
- Review obligations under India's data protection law and WhatsApp's terms with a qualified professional before scaling. This document is not legal advice.

### 10.5 Usability
- Mobile-first, big tap targets, minimal typing.
- English, Hindi, and Hinglish content supported in the bot and portal labels.
- Onboarding checklist so an organizer can go live in under an hour.

### 10.6 Observability
- Structured logs, metrics for message volume, bot latency, error rate, and session status.
- Alerts for session drops, queue backlog, and webhook failures.

### 10.7 Maintainability
- Provider interface for WhatsApp so Baileys can be replaced.
- Pin the Baileys version, review release notes before upgrading, and keep an automated smoke test for connect, receive, and send.

### 10.8 Cost
- Pilot infrastructure under about Rs 3,000 to 5,000 per month using credits and free tiers.

---

## 11. External Interfaces

| Interface | Purpose | Notes |
|---|---|---|
| WhatsApp (Baileys) | Conversations | Unofficial, low volume only |
| LLM API (Gemini or OpenAI) | Understanding and replies | Use a small, cheap model first |
| Payment gateway (e.g., Razorpay) | Payment links and webhooks | Needs a registered business for live mode |
| AWS S3 | Photos and documents | Presigned URLs |
| Email or SMS provider | Alerts and OTP | Fallback when WhatsApp is down |
| Meta WhatsApp Cloud API (future) | Official messaging | Replaces Baileys at scale |

---

## 12. Risks and Mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| WhatsApp restricts or bans the number | Medium to high at volume | High | Replies-first, throttling, warm-up, dedicated number, alerts, planned Cloud API migration |
| Baileys breaks after a WhatsApp protocol change | Medium | High | Pin version, smoke tests, email fallback, provider interface |
| Bot misquotes price or availability | Low to medium | High | Grounded data only, fixed-rule payments, review queue |
| Payment and seat mismatch | Low | High | Idempotent webhooks, hold expiry, reconciliation job |
| Sensitive data leak (IDs, photos) | Low | Very high | Encryption, access control, presigned URLs, audit logs |
| Organizer misuses broadcasts and gets the number banned | Medium | High | Hard caps, warnings, opt-in only, block unsafe volumes |
| Prompt injection from customers | Medium | Medium | Treat messages as data, tool permissions, output checks |
| Solo-builder delays | High | Medium | Strict MVP, phased plan |

---

## 13. Phasing and Acceptance Criteria

### Phase 1 (MVP, weeks 1 to 7)
- Baileys gateway, session linking, inbox, and human takeover.
- Trip catalog, FAQs, and grounded bot answers.
- Leads, bookings with seat holds, payment links, and webhook reconciliation.
- Traveler manifest, documents, and rooming.
- Reminders and traveler portal (itinerary, payments, documents, photos).

### Phase 2 (weeks 8 to 14)
- Expenses split, waitlist, add-ons, analytics funnel, lead source tracking.
- Past-traveler announcements with safe throttling.
- Bot review queue and corrections.

### Phase 3 (later)
- Migration to Meta Cloud API, Instagram DM automation, GST invoices, supplier features, native apps.

### MVP Acceptance Criteria
1. An organizer links a number and goes live within an hour using the onboarding checklist.
2. A test enquiry in Hinglish at night gets a correct, grounded reply within about 10 seconds.
3. A booking made through the bot results in a payment link, and a test payment auto-confirms the booking and reduces seats.
4. Unpaid holds expire and release seats automatically.
5. A traveler can complete details and document upload on a phone, and the organizer can verify them.
6. A room list can be created, shared, and exported.
7. Disconnecting the session stops all sending and alerts the organizer.
8. No message is processed twice and no payment is applied twice in a replay test.
9. No tenant can read another tenant's data in an isolation test.

---

## 14. Research Notes

Summary of what informed this SRS (from vendor pages, reviews, and technical blogs, so treat as directional, and verify before relying on any claim):

**Baileys and unofficial WhatsApp libraries**
- Baileys is a TypeScript WebSocket library with no browser dependency, MIT licensed, and the project is under the WhiskeySockets organization. Snapshots in mid-2026 listed v7.0.0-rc13, so pin and test versions carefully.
- Multiple sources agree that unofficial libraries violate WhatsApp's Terms of Service and the linked number can be banned, and that bans are driven largely by behavior (volume, bulk sending, unsolicited messages) rather than by which library is used.
- Interactive messages (buttons, lists, catalogs) are restricted to the official Business API, and unofficial clients may fail or be restricted when sending them.
- Linked-device sessions work without the phone online, but history is pushed only at first pairing, so the system must store messages itself.
- Several sources recommend unofficial libraries only for low-volume or prototype work, and the official Cloud API for business and marketing scale.

**Dashboard features in comparable group-trip tools** (WeTravel, GroupCollect, TourOps, Checkfront, Rezometry and similar)
- Itinerary builder with trip pages, pricing tiers, and Book Now buttons.
- Participant manifest collecting waivers, emergency contacts, dietary notes, and other details, with automatic reminders for outstanding tasks.
- Payment plans, instalments, refund tools, and payment tracking as a core feature.
- Rooming lists, passenger lists, allotments for rooms and seats, and occupancy views.
- Traveler-facing trip portals with itinerary updates and notifications.
- Scheduled messages, promotion tools, and inventory management.
- Back-office features such as supplier management, invoicing, and reporting.

**Gap TripDesk targets:** these tools are built for travel companies and operators, mostly priced in dollars. None found focuses on Instagram-first, WhatsApp-native stranger-trip clubs at Indian small-business prices, with an assistant that handles enquiries conversationally.

---

## 15. Open Questions

1. Which organizer (Thrillex?) provides the dedicated WhatsApp number, and who pays for it?
2. Which payment gateway and business entity will receive money in the pilot?
3. Should travelers get passwordless login by magic link plus OTP, or only a signed link?
4. What retention period for IDs and photos is acceptable to the organizer and travelers?
5. What monthly message volume triggers the move from Baileys to the Cloud API?
6. Which languages beyond English and Hindi are needed for the first customers?
7. Should the bot be allowed to take bookings without a human review in the first month?
