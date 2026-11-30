import type { ObjectId } from 'mongodb';

export type Role = 'owner' | 'captain' | 'admin';
type Id = ObjectId;

export interface Tenant {
  _id: Id; name: string; brand: string; logoUrl?: string; plan: 'pilot' | 'founding' | 'standard';
  whatsapp_status: WaStatus; createdAt: Date; suspended?: boolean;
  settings: {
    botEnabled: boolean; botTone: 'friendly' | 'formal' | 'casual'; botLanguage: 'auto' | 'en' | 'hi' | 'hinglish';
    greeting: string; workingHours: { enabled: boolean; start: number; end: number }; // IST hours; outside = "after hours" note
    holdMinutes: number; dailyCap?: number; minGapMs?: number; alertEmail?: string;
    paymentGateway: { provider: 'mock' | 'razorpay'; keyId?: string; keySecretEnc?: string; webhookSecretEnc?: string };
    onboarding: { whatsapp: boolean; trip: boolean; faq: boolean; testedBot: boolean; live: boolean };
    holdingMessageMinutes: number;
    /** 'review' = bot collects details then hands the booking to a human; 'auto' = bot creates the hold + payment link */
    botBookingMode: 'auto' | 'review';
    /** Phase-2 features, switched on per tenant by the platform admin once the core loop is proven */
    features: { broadcasts: boolean; travelerExpenses: boolean; waitlist: boolean };
  };
}
export interface User {
  _id: Id; tenant_id: Id | null; name: string; phone?: string; email?: string; role: Role;
  tripIds: Id[]; createdAt: Date; disabled?: boolean; inviteToken?: string;
}
export type WaStatus = 'disconnected' | 'connecting' | 'qr' | 'connected' | 'reconnecting' | 'logged_out' | 'banned';
export interface WaSession {
  _id: Id; tenant_id: Id; number?: string; status: WaStatus; qr?: string; pairingCode?: string; authStateEnc?: string;
  last_seen?: Date; daily_sent: number; daily_date: string; linkedAt?: Date; paused: boolean; // paused = sending halted (UC-14)
  needsManualResume?: boolean; disconnects: { at: Date; reason: string }[]; updatedAt: Date;
}
export interface Customer {
  _id: Id; tenant_id: Id; name?: string; phone: string; tags: string[]; opted_in: boolean; opted_out: boolean;
  notes: string; source?: string; language?: string; createdAt: Date; lastInboundAt?: Date;
}
export interface Conversation {
  _id: Id; tenant_id: Id; customer_id: Id; status: 'bot' | 'human' | 'closed'; needsHuman: boolean; handoffReason?: string;
  assigned_to?: Id | null; last_message_at: Date; last_message_preview: string; unread: number; internalNotes: { by: Id; text: string; at: Date }[];
  failedClarifications: number; holdingSentAt?: Date; lang?: 'en' | 'hi' | 'hinglish'; botState?: BotState; handoffAt?: Date; lastInboundAt?: Date; paymentPending?: boolean; botReplyCount?: number; botReplyWindowStart?: Date;
}
export interface BotState { step: 'trip' | 'name' | 'seats' | 'pickup' | 'confirm'; tripId?: string; seats?: number; pickup?: string; name?: string; updatedAt: Date }
export interface Message {
  _id: Id; tenant_id: Id; conversation_id: Id; wa_message_id?: string; direction: 'in' | 'out'; type: 'text' | 'image' | 'document' | 'location' | 'other';
  text?: string; media_key?: string; media_name?: string; media_mime?: string; timestamp: Date; delivery_status: 'queued' | 'sent' | 'delivered' | 'read' | 'failed';
  sender: 'customer' | 'bot' | 'human' | 'system'; sentBy?: Id; botMeta?: BotLog; error?: string;
}
export interface BotLog { intent: string; language: string; dataUsed: string[]; tool?: string[]; handoff?: boolean; llm?: boolean; corrected?: string }
export interface Lead {
  _id: Id; tenant_id: Id; customer_id: Id; trip_id?: Id | null; stage: 'new' | 'engaged' | 'payment_pending' | 'booked' | 'lost';
  source?: string; createdAt: Date; updatedAt: Date; firstResponseMs?: number; firstInboundAt: Date; seats?: number; pickup?: string; botHandled: boolean;
}
export interface Policy { cancellation: { daysBefore: number; refundPercent: number }[]; text: string; refundText?: string; safetyText?: string; packingList?: string }
export interface Trip {
  _id: Id; tenant_id: Id; title: string; destination: string; start_date: Date; end_date: Date; price: number; advance_amount: number;
  balance_due_date?: Date; seats_total: number; seats_held: number; seats_booked: number;
  itinerary: { day: number; title: string; details: string }[]; inclusions: string[]; exclusions: string[];
  pickup_points: { name: string; time?: string; city?: string }[]; policy: Policy; status: 'draft' | 'open' | 'full' | 'completed' | 'closed';
  published: boolean; itineraryDocKey?: string; itineraryDocName?: string; captainContact?: string; emergencyNumber?: string;
  description?: string; announcements: { text: string; at: Date }[]; roomsPublished: boolean; packingList?: string; weatherNote?: string;
  variants?: { name: string; priceDelta: number }[]; createdAt: Date; waitlist: { customer_id: Id; seats: number; at: Date; notified?: boolean }[];
  portalCode: string; // for traveler magic links
}
export interface Faq { _id: Id; tenant_id: Id; question: string; answer: string; category: 'faq' | 'policy' | 'packing' | 'safety'; createdAt: Date }
export interface BookingTraveler { _id: Id; name: string; age?: number; gender?: 'male' | 'female' | 'other'; phone?: string }
export interface Booking {
  _id: Id; tenant_id: Id; trip_id: Id; customer_id: Id; travelers: BookingTraveler[]; seats: number; amount_total: number; amount_paid: number;
  amount_refunded: number; status: 'held' | 'confirmed' | 'cancelled' | 'expired' | 'transferred'; hold_expires_at?: Date; pickup?: string; variant?: string;
  createdAt: Date; source: 'bot' | 'manual' | 'portal'; cancelledAt?: Date; cancelReason?: string; transferredTo?: Id; portalToken: string; balanceRemindersSent: number[];
  holdReminderSent?: boolean; paidInFull?: boolean;
}
export interface TravelerProfile {
  _id: Id; tenant_id: Id; booking_id: Id; trip_id: Id; booking_traveler_id: Id; name: string; age?: number; gender?: 'male' | 'female' | 'other'; phone?: string;
  id_type?: string; id_number_enc?: string; emergency_contact?: { name: string; phone: string; relation?: string }; dietary_notes?: string; medical_notes?: string;
  room_preference?: string; waiver_accepted_at?: Date; consent_ids_at?: Date; detailsComplete: boolean; tasks: { key: string; done: boolean }[];
}
export interface Payment {
  _id: Id; tenant_id: Id; booking_id: Id; trip_id: Id; amount: number; method: 'gateway' | 'cash' | 'upi' | 'bank' | 'other'; gateway_ref?: string;
  gateway_link_id?: string; link_url?: string; status: 'created' | 'pending' | 'paid' | 'failed' | 'expired' | 'duplicate'; purpose: 'advance' | 'balance' | 'full' | 'other';
  paid_at?: Date; proof_key?: string; createdAt: Date; note?: string; eventIds: string[]; createdBy?: Id;
}
export interface Refund { _id: Id; tenant_id: Id; booking_id: Id; trip_id: Id; amount: number; reason: string; processed_at: Date; by?: Id }
export interface Doc {
  _id: Id; tenant_id: Id; trip_id: Id; booking_id?: Id; traveler_id?: Id; type: string; file_key: string; file_name: string; mime: string; size: number;
  status: 'pending' | 'verified' | 'rejected'; reason?: string; uploadedAt: Date; source: 'portal' | 'whatsapp' | 'organizer'; sharedWithTravelers?: boolean; // organizer-shared (tickets etc.)
}
export interface Room { _id: Id; tenant_id: Id; trip_id: Id; name: string; type: string; capacity: number; occupants: Id[]; genderRule?: 'any' | 'male' | 'female' | 'mixed_ok' }
export interface Expense {
  _id: Id; tenant_id: Id; trip_id: Id; description: string; amount: number; paid_by: Id; split_among: Id[]; kind: 'shared' | 'trip_cost'; createdAt: Date; addedBy?: Id; category?: string;
}
export interface Photo { _id: Id; tenant_id: Id; trip_id: Id; uploaded_by: Id; file_key: string; thumb_key?: string; status: 'visible' | 'removed' | 'reported'; mime: string; createdAt: Date }
export interface Template { _id: Id; tenant_id: Id; name: string; key?: string; body: string; variables: string[]; system?: boolean; kind?: 'message' | 'quick' }
export interface ScheduledMessage {
  _id: Id; tenant_id: Id; booking_id?: Id; customer_id: Id; trip_id?: Id; template_key: string; body?: string; send_at: Date;
  status: 'pending' | 'sent' | 'skipped' | 'failed' | 'cancelled'; kind: string; critical?: boolean; error?: string; dedupeKey?: string; broadcast_id?: Id;
}
export interface Broadcast { _id: Id; tenant_id: Id; name: string; body: string; audience: { type: 'trip' | 'tag'; value: string }; recipients: number; createdAt: Date; by: Id; status: 'scheduled' | 'done' }
export interface AuditLog { _id: Id; tenant_id: Id | null; user_id?: Id; action: string; entity: string; entity_id?: string; meta?: unknown; timestamp: Date }
export interface Otp { _id: Id; identifier: string; purpose: 'login' | 'traveler'; codeHash: string; expiresAt: Date; attempts: number; ctx?: Record<string, string> }
export interface RefreshToken { _id: Id; user_id: Id; hash: string; expiresAt: Date; revoked?: boolean }
export interface InboundQueueItem { _id: Id; tenant_id: Id; msg: NormalizedMessage; status: 'pending' | 'processing' | 'done' | 'dead'; attempts: number; createdAt: Date; lockedAt?: Date; error?: string }
export interface OutboundQueueItem {
  _id: Id; tenant_id: Id; to: string; kind: 'text' | 'media' | 'document'; text?: string; mediaKey?: string; mediaUrl?: string; filename?: string; caption?: string;
  status: 'pending' | 'processing' | 'sent' | 'failed' | 'dead' | 'blocked'; attempts: number; notBefore: Date; createdAt: Date; message_id?: Id; proactive: boolean; critical: boolean; transactional?: boolean;
  customer_id?: Id; error?: string; lockedAt?: Date; idempotencyKey?: string;
}
export interface GatewayCommand { _id: Id; tenant_id: Id; cmd: 'connect' | 'disconnect' | 'resume' | 'pair'; phone?: string; status: 'pending' | 'done'; createdAt: Date }
export interface WebhookEvent { _id: string; provider: string; receivedAt: Date; processed: boolean }
export interface UnansweredQuestion { _id: Id; tenant_id: Id; conversation_id: Id; question: string; createdAt: Date; resolved: boolean; answer?: string; addToKb?: boolean }

export interface NormalizedMessage {
  tenantId: string; from: string; waMessageId: string; type: Message['type']; text?: string; media?: { base64: string; mime: string; filename?: string };
  timestamp: number; pushName?: string; isGroup?: boolean; fromMe?: boolean; location?: { lat: number; lng: number };
}
