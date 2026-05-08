/**
 * src/utils/speechNormalize.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Normalizes speech input for RAG matching and regex patterns.
 *
 * Problem: Twilio STT sometimes returns Devanagari script even when the caller
 * is speaking Hinglish (mixed Hindi/English). This breaks:
 *   1. BOOKING_PATTERN regex (only matches Roman script)
 *   2. RAG engine (trained on English/Roman text)
 *   3. Language detection (confuses hi vs en)
 *
 * Solution: Detect Devanagari, transliterate common booking/query words
 * to their Roman equivalents so downstream processing works correctly.
 * The original speech is preserved for the AI (which handles both scripts).
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

// Devanagari Unicode range: \u0900-\u097F
const DEVANAGARI_REGEX = /[\u0900-\u097F]/;

/**
 * Returns true if the string contains significant Devanagari characters.
 */
function isDevanagari(text) {
  const devanagariChars = (text.match(/[\u0900-\u097F]/g) || []).length;
  return devanagariChars > 2; // at least 3 chars to avoid false positives
}

/**
 * Word-level transliteration map — common Hinglish words that appear in
 * Devanagari when Twilio STT mishears or returns script form.
 * Covers: booking intent, greetings, question words, service names.
 */
const TRANSLITERATION_MAP = {
  // Booking / appointment
  अपॉइंटमेंट: "appointment",
  अपोइंटमेंट: "appointment",
  बुक: "book",
  बुकिंग: "booking",
  शेड्यूल: "schedule",
  मीटिंग: "meeting",
  स्लॉट: "slot",
  मिलना: "milna",
  मिलने: "milne",
  करना: "karna",
  करनी: "karni",
  है: "hai",
  हैं: "hain",
  मेरे: "mere",
  मुझे: "mujhe",
  एक: "ek",
  को: "ko",

  // Greetings / common
  नमस्ते: "namaste",
  हेलो: "hello",
  हाय: "hi",
  हाँ: "haan",
  हां: "haan",
  नहीं: "nahi",
  नही: "nahi",
  ठीक: "theek",
  अच्छा: "achha",
  जी: "ji",

  // Questions
  क्या: "kya",
  कैन: "can",
  कैसे: "kaise",
  कहाँ: "kahan",
  कब: "kab",
  कितना: "kitna",
  कितने: "kitne",

  // Talk / language
  बात: "baat",
  बोलें: "bolein",
  बोलो: "bolo",
  इंग्लिश: "english",
  हिंदी: "hindi",
  टॉक: "talk",

  // Services
  जीएसटी: "gst",
  आईटीआर: "itr",
  टैक्स: "tax",
  कंपनी: "company",
  रजिस्ट्रेशन: "registration",
  ऑडिट: "audit",
  लोन: "loan",

  // Time / date words
  कल: "kal",
  परसों: "parson",
  आज: "aaj",
  बजे: "baje",
  सुबह: "subah",
  शाम: "shaam",
  सोमवार: "somwar",
  मंगलवार: "mangalwar",
  बुधवार: "budhwar",
  गुरुवार: "guruwar",
  शुक्रवार: "shukrawar",
  शनिवार: "shaniwar",
  रविवार: "raviwar",

  // Numbers (for time)
  दो: "do",
  तीन: "teen",
  चार: "char",
  पाँच: "paanch",
  छह: "chhe",
  सात: "saat",
  आठ: "aath",
  नौ: "nau",
  दस: "das",
  ग्यारह: "gyarah",
  बारह: "barah",

  // Pronouns / misc
  मैं: "main",
  मेरा: "mera",
  आप: "aap",
  आपका: "aapka",
  हमारा: "hamara",
  यह: "yeh",
  वह: "woh",
  और: "aur",
  या: "ya",
  के: "ke",
  से: "se",
  में: "mein",
  पर: "par",
  लिए: "liye",
  साथ: "saath",
  नाम: "naam",
  तारीख: "tarikh",
  समय: "samay",
  टाइम: "time",
};

/**
 * Transliterates Devanagari words to Roman equivalents using the map above.
 * Unknown Devanagari words are dropped (they're usually filler).
 * Roman words in the string are preserved as-is.
 *
 * @param {string} text  — raw speech (may contain Devanagari + Roman mix)
 * @returns {string}     — Roman-script version for RAG/regex use
 */
function transliterateToRoman(text) {
  // Split on spaces and punctuation, preserving Roman words
  const words = text.split(/[\s।,?!]+/);
  const result = [];

  for (const word of words) {
    if (!word) continue;

    if (DEVANAGARI_REGEX.test(word)) {
      // Try exact map lookup
      const mapped = TRANSLITERATION_MAP[word.trim()];
      if (mapped) {
        result.push(mapped);
      }
      // Unknown Devanagari word — skip (usually grammatical particles)
    } else {
      // Roman word — keep as-is (lowercased)
      result.push(word.toLowerCase());
    }
  }

  return result.join(" ").trim();
}

/**
 * Main export: normalize speech for downstream processing.
 *
 * Returns:
 *   { normalized: string, isDevanagari: bool, original: string }
 *
 * - `normalized` is what gets sent to RAG engine and regex patterns
 * - `original` is what gets sent to the AI (it handles both scripts natively)
 */
function normalizeSpeech(text) {
  const hasDevanagari = isDevanagari(text);

  if (!hasDevanagari) {
    return { normalized: text, isDevanagari: false, original: text };
  }

  const normalized = transliterateToRoman(text);
  console.log(`[Normalize] Devanagari detected`);
  console.log(`[Normalize] Original : "${text}"`);
  console.log(`[Normalize] Normalized: "${normalized}"`);

  return { normalized, isDevanagari: true, original: text };
}

module.exports = { normalizeSpeech, isDevanagari, transliterateToRoman };
