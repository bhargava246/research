# OBJECTIVES.md

**Product (working title):** TripDesk, an AI WhatsApp assistant and operations dashboard for stranger-trip organizers
**Owner:** Himanshu Bhargava
**Version:** 0.1 (draft)
**Date:** 30 November 2026

---

## 1. Vision

Give small trip organizers who sell group trips through Instagram reels and WhatsApp the same back-office power as a travel company, without registers, spreadsheets, or missed enquiries. One product replaces the chat chaos: an assistant that answers every lead instantly, and a dashboard that runs the trip from first enquiry to post-trip photos.

## 2. Problem Statement

Organizers like Thrillex get most leads from Instagram and WhatsApp, often late at night. Today:

1. **Slow replies lose bookings.** Late-night enquiries are answered the next day, and the organizer who replies first often wins.
2. **Payments are chased manually** through UPI screenshots and memory.
3. **Traveler data is scattered** across chats, registers, and spreadsheets (IDs, emergency contacts, dietary needs, room preferences).
4. **Repeat business is untapped.** There is no database of past travelers to announce the next trip to.
5. **Groups generate repetitive questions** (pickup point, packing list, timings) that eat the organizer's day.

## 3. Target Users

| User | Description | Primary need |
|---|---|---|
| Organizer / owner | Runs trips, sells via Instagram and WhatsApp | More bookings, less admin |
| Trip captain / staff | Runs a trip on the ground | Traveler list, rooms, emergency info |
| Traveler | Stranger joining a group trip | Clear info, easy payment, shared photos |
| Platform admin | Himanshu (initially) | Tenant health, WhatsApp session status |

**Initial market:** Instagram-first stranger-trip clubs in Jaipur, then other tier-2 cities.

## 4. Business Objectives

| ID | Objective | Target | Timeframe |
|---|---|---|---|
| BO-1 | Validate with a design partner (Thrillex) | 1 organizer live on real trips | Within 30 days of build start |
| BO-2 | Prove the bot recovers bookings | At least 80% of after-hours enquiries get a reply within 1 minute | During pilot |
| BO-3 | Convert pilot to paid | 2 of 3 to 5 pilot organizers pay | By end of month 2 |
| BO-4 | Reach first recurring revenue | 10 paying organizers | Within 6 months |
| BO-5 | Keep unit cost low | Infra and messaging cost under Rs 1,000 per organizer per month at pilot scale | Ongoing |

**Pricing hypotheses to test (not final):** pilot free for 30 to 60 days; founding rate Rs 2,000 to 3,000 per month locked for a year; standard Rs 5,000 to 8,000; optional 0.5 to 1 percent booking fee.

## 5. Product Objectives

| ID | Objective | Measure of done |
|---|---|---|
| PO-1 | Instant, grounded answers on WhatsApp 24/7 | Bot answers from the organizer's own trip data and never invents prices or dates |
| PO-2 | Zero lost leads | Every enquiry becomes a tracked lead with a status |
| PO-3 | Automated payment collection | Payment link sent automatically, status updated via webhook, reminders auto-sent |
| PO-4 | Replace registers | Traveler list, documents, rooms, and expenses live in the dashboard |
| PO-5 | Reduce repetitive questions | Pre-trip info and reminders go out automatically |
| PO-6 | Enable repeat bookings | Past travelers are tagged and can be messaged about new trips (opt-in only) |
| PO-7 | Delight travelers | Private trip space with itinerary, room info, and shared photos |
| PO-8 | Stay safe on WhatsApp | Conservative sending behaviour and a clean migration path to the official Cloud API |

## 6. Success Metrics (KPIs)

- **Median first-response time** to an enquiry (target: under 60 seconds)
- **Enquiry-to-booking conversion rate** (baseline from Thrillex, then improvement)
- **Payment collection time** (enquiry to advance paid)
- **Percentage of payments completed without manual chasing**
- **Hours of admin saved per trip** (self-reported by organizer)
- **Bot containment rate** (share of conversations resolved without human handoff)
- **Wrong-answer rate** (target: near zero; reviewed weekly during pilot)
- **WhatsApp session uptime** and number of disconnects or restrictions
- **Pilot NPS** from organizers and travelers

## 7. Scope Summary

**In scope for MVP**

- WhatsApp connection through Baileys (one session per organizer)
- AI assistant with fixed rules for bookings and payments
- Organizer dashboard (inbox, leads, trips, travelers, payments, documents, rooms)
- Traveler web portal (itinerary, payments, documents, photos, room info)
- Payment links and webhook reconciliation
- Automated reminders and trip updates

**Out of scope for MVP**

- Instagram DM and reel-comment automation
- Voice calls and voice AI (kept out deliberately because of the NDA with the current employer)
- Native mobile apps (web and PWA first)
- Supplier marketplace, multi-currency, and international payments
- Ad attribution dashboard (Phase 2)

## 8. Constraints

1. **WhatsApp via Baileys is unofficial.** It violates WhatsApp's Terms of Service and the linked number can be banned without warning. Mitigation is built into the design (see SRS section 4), and migration to the official Meta Cloud API is a planned step before scaling or any bulk messaging.
2. **Employer NDA.** The product must stay clear of voice AI and of any confidential material from the current employer. Build on personal time, hardware, and accounts.
3. **Solo builder.** Himanshu builds with AI assistance alongside a full-time job, so scope must stay small.
4. **Budget.** Pilot runs on free tiers and credits (AWS credits, MongoDB free tier, owned domain).
5. **Language.** Customers write in English, Hindi, and Hinglish.

## 9. Key Assumptions

- Organizers will give access to a dedicated WhatsApp number for the pilot.
- Meta's WhatsApp ban risk stays manageable at low volume with replies-only behaviour.
- Travelers are willing to use a web link rather than install an app.
- Organizers already collect advances online by UPI or payment link.

## 10. Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| WhatsApp bans the Baileys number | Bot goes offline, leads lost | Dedicated number, replies-only, rate limits, human-like delays, health alerts, fast migration path to Cloud API |
| Bot gives a wrong price or date | Trust damage | Grounded answers only, fixed-rule bookings, human handoff, weekly review |
| Organizer does not adopt the dashboard | No retention | Weekly check-ins, WhatsApp-first workflows, minimal required setup |
| Free pilot never converts | No revenue | Fixed 30 to 60 day end date, discounted paid plan after |
| Solo builder burnout | Delays | Strict MVP scope, phased delivery |
| Data privacy issues with IDs and photos | Legal and trust risk | Encryption, access control, consent capture, retention policy; confirm obligations with a professional |

## 11. Milestones

| Phase | Deliverable | Target |
|---|---|---|
| 0 | Validate with Thrillex (5 questions, 3 trip organizers) | Week 1 |
| 1 | Baileys gateway, inbox, bot answering from trip data | Weeks 2 to 3 |
| 2 | Trips, bookings, payment links, traveler list | Weeks 4 to 5 |
| 3 | Documents, rooming, reminders, traveler portal | Weeks 6 to 7 |
| 4 | Pilot live on 1 to 3 real trips, weekly review | Weeks 8 to 11 |
| 5 | Convert pilots to paid, decide Cloud API migration | Week 12 |

## 12. Pilot Exit Criteria

The pilot is a success if, by the end of the pilot window:

1. The organizer says they would pay and does pay at least the founding rate.
2. After-hours enquiries get a reply within a minute with no wrong answers escalated.
3. At least one trip is fully run (payments, documents, rooms) from the dashboard.
4. The WhatsApp number has had no restriction.
5. The organizer gives a testimonial and one referral.

## 13. Open Questions

1. Which organizer owns the WhatsApp number, and is it a dedicated business number?
2. What payment gateway account will be used (Razorpay needs a registered business for live mode)?
3. Will travelers need to log in, or is a magic link plus phone OTP enough?
4. What is the first trip the pilot will run on?
5. At what monthly volume do we move from Baileys to the official Cloud API?
