export type Lang = 'en' | 'hi' | 'hinglish';
export type Intent = 'trip_enquiry' | 'price_query' | 'availability_query' | 'itinerary_request' | 'booking_request' | 'payment_help' | 'document_help' | 'pickup_info' | 'cancellation_policy' | 'complaint_or_sensitive' | 'human_request' | 'smalltalk' | 'unknown';

const HINGLISH = /\b(kab|kitna|kitne|kitni|hai|hain|hoga|hogi|nahi|nahin|kya|kaise|kahan|kyun|mujhe|mereko|humein|chahiye|batao|bataiye|bataye|bhai|yaar|karna|karo|kar do|jana|jaana|dena|milega|milegi|wala|wali|abhi|aap|ap|tum|mera|meri|paise|ek|do|teen|char|paanch|dost|sath|saath|trip kab|rate kya|haan|ji)\b/i;

export function detectLang(t: string): Lang {
  if (/[ऀ-ॿ]/.test(t)) return 'hi';
  const hits = (t.match(new RegExp(HINGLISH.source, 'gi')) ?? []).length;
  return hits >= 1 ? 'hinglish' : 'en';
}

const R = {
  optout: /^\s*(stop|unsubscribe|opt[\s-]?out|band karo|mat bhejo)\s*[.!]*\s*$/i,
  optin: /^\s*(start|subscribe|opt[\s-]?in|yes updates)\s*$/i,
  human: /\b(human|real person|agent|owner|manager|speak to|talk to (a |some)?(one|person|human|someone)|call me|insaan|admin)\b|baat karni|baat karao|kisi se baat|call karo|संपर्क|इंसान/i,
  sensitive: /refund|cancel|complain|scam|fraud|cheat|police|legal|lawyer|consumer|court|medical|doctor|hospital|accident|injur|unsafe|safety|harass|dispute|chargeback|paise wapas|wapas chahiye|dhokha|shikayat|धोखा|शिकायत|रिफंड|पैसे वापस/i,
  policyQ: /\b(policy|policies|rules?|terms)\b|kya hai.*(policy|rule)|क्या है.*पॉलिसी/i,
  myCancel: /\b(my|mera|meri|i want|i wish|i need|i'd like|please|karna|kar do|karo|chahta|chahti|cancel kar|cancel my)\b/i,
  abusive: /\b(fuck|f\*ck|bastard|bitch|idiot|stupid|chutiya|madarchod|bhosdi|harami|saala|kutta)\b/i,
  price: /price|cost|kitna|kitne|kitni|rate|charges?|fees?|budget|pricing|per person|per head|कीमत|कितना|कितने|₹|\brs\.?\b|\binr\b/i,
  avail: /seats?|available|availability|slots?|spots?|vacancy|left|bacha|bachi|khali|\bfull\b|space|उपलब्ध/i,
  itinerary: /itinerary|schedule|day[\s-]?wise|brochure|\bpdf\b|plan\b|inclusions?|exclusions?|what('?s| is) included|kya kya (milega|include)|activities/i,
  booking: /\b(book|booking|reserve|register|join|lock|count me|i'?m in|confirm my|sign me)\b|seat chahiye|bookin|kar do|karna hai|jaana hai|jana hai|मुझे.*जाना|बुक/i,
  payment: /\b(pay|paid|payment|link|upi|screenshot|transaction|advance|balance|gpay|phonepe|paytm|invoice|receipt)\b|bhej diya|payment kar/i,
  document: /\b(id|aadhaar|aadhar|passport|document|documents|licen[cs]e|upload|kyc)\b/i,
  pickup: /pick[\s-]?up|boarding|meeting point|reporting|drop|kahan se|kahan milna|where.*(meet|start|board)|from where|pickup point/i,
  trip: /\btrips?\b|\btours?\b|trek|package|kab|\bwhen\b|\bdates?\b|upcoming|destination|where|kahan|jana|going|ट्रिप|कब/i,
  smalltalk: /^\s*(hi+|hello+|hey+|hii+|namaste|namaskar|good\s*(morning|evening|night|afternoon)|thanks?|thank you|thx|ok(ay)?|okk+|cool|great|nice|👍|🙏|dhanyawad|shukriya|theek hai|thik hai|hmm+)\b[\s!.🙏👍😊]*$/i,
};
export const isOptOut = (t: string) => R.optout.test(t);
export const isOptIn = (t: string) => R.optin.test(t);
export const isAbusive = (t: string) => R.abusive.test(t);

export function classify(t: string): Intent {
  if (R.human.test(t)) return 'human_request';
  if (R.sensitive.test(t)) {
    // "what is your cancellation policy?" is answerable from data; "cancel my booking" is not.
    if (R.policyQ.test(t) && !R.myCancel.test(t) && !/complain|scam|fraud|cheat|police|legal|lawyer|medical|accident|injur|harass|dispute/i.test(t)) return 'cancellation_policy';
    return 'complaint_or_sensitive';
  }
  if (R.smalltalk.test(t)) return 'smalltalk';
  if (R.booking.test(t)) return 'booking_request';
  if (R.pickup.test(t)) return 'pickup_info';
  if (R.itinerary.test(t)) return 'itinerary_request';
  if (R.price.test(t)) return 'price_query';
  if (R.avail.test(t)) return 'availability_query';
  if (R.payment.test(t)) return 'payment_help';
  if (R.document.test(t)) return 'document_help';
  if (R.trip.test(t)) return 'trip_enquiry';
  return 'unknown';
}

const WORDS: Record<string, number> = { ek: 1, one: 1, do: 2, two: 2, teen: 3, three: 3, char: 4, chaar: 4, four: 4, paanch: 5, panch: 5, five: 5, chhe: 6, six: 6, saat: 7, seven: 7, aath: 8, eight: 8, nau: 9, nine: 9, das: 10, ten: 10, solo: 1, couple: 2 };
export function parseSeats(t: string): number | null {
  const m = t.match(/\b(\d{1,2})\b(?!\s*(?:st|nd|rd|th|am|pm|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i);
  if (m) { const n = Number(m[1]); if (n >= 1 && n <= 20) return n; }
  const words = t.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  for (const w of words) {
    if (!WORDS[w]) continue;
    if (w === 'do' && words.length > 4) continue; // "do" is also an English verb / Hindi "give"
    return WORDS[w];
  }
  return null;
}
export const isYes = (t: string) => /^\s*(y|yes|yep|yeah|yup|ok|okay|haan|han|ha|ji|ji haan|sure|confirm|confirmed|done|theek hai|thik hai|kar do|proceed|हाँ|हां|जी)\b/i.test(t);
export const isNo = (t: string) => /^\s*(n|no|nope|nahi|nahin|cancel|stop|rehne do|mat karo|नहीं)\b/i.test(t);
