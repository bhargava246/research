export type PLang = 'en' | 'hi';
const D = {
  home: { en: 'Home', hi: 'होम' }, itinerary: { en: 'Itinerary', hi: 'कार्यक्रम' }, booking: { en: 'Booking', hi: 'बुकिंग' }, details: { en: 'My details', hi: 'मेरी जानकारी' },
  room: { en: 'Room', hi: 'कमरा' }, photos: { en: 'Photos', hi: 'फ़ोटो' }, expenses: { en: 'Expenses', hi: 'खर्चे' }, help: { en: 'Help', hi: 'मदद' },
  payNow: { en: 'Pay now', hi: 'अभी भुगतान करें' }, balance: { en: 'Balance due', hi: 'बकाया राशि' }, paid: { en: 'Paid', hi: 'चुकाया' }, total: { en: 'Total', hi: 'कुल' },
  countdown: { en: 'days to go', hi: 'दिन बाकी' }, pickup: { en: 'Pickup point', hi: 'पिकअप पॉइंट' }, announcements: { en: 'Announcements', hi: 'सूचनाएँ' }, contacts: { en: 'Key contacts', hi: 'ज़रूरी संपर्क' },
  verify: { en: 'Verify it’s you', hi: 'अपनी पहचान सत्यापित करें' }, sendCode: { en: 'Send code on WhatsApp', hi: 'WhatsApp पर कोड भेजें' }, enterCode: { en: 'Enter the 6-digit code', hi: '6 अंकों का कोड डालें' },
  continue: { en: 'Continue', hi: 'आगे बढ़ें' }, save: { en: 'Save', hi: 'सेव करें' }, tasks: { en: 'Your checklist', hi: 'आपकी चेकलिस्ट' }, upload: { en: 'Upload ID', hi: 'ID अपलोड करें' },
  waiver: { en: 'I accept the waiver', hi: 'मैं सहमति देता/देती हूँ' }, whatsapp: { en: 'Message the organizer on WhatsApp', hi: 'WhatsApp पर संपर्क करें' }, receipts: { en: 'Receipts', hi: 'रसीदें' },
} as const;
export const t = (k: keyof typeof D, l: PLang) => D[k][l];
