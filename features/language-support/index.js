/**
 * features/language-support/index.js
 * ─────────────────────────────────────────────────────────────────────────────
 * FEATURE: Bilingual Language Support (English + Hindi)
 *
 * Detects or accepts explicit language preference.
 * Returns the correct Twilio voice, language code, and greeting.
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

// ── Language Profiles ────────────────────────────────────────────────────────

const LANGUAGES = {
  en: {
    code:     "en-IN",
    voice:    "Polly.Aditi",          // Indian English neural voice
    name:     "English",
    greeting: "Hello! Welcome. How can I help you today?",
    askLang:  "To continue in Hindi, say Hindi. Otherwise, please go ahead.",
    notUnderstood: "I'm sorry, I didn't understand. Could you please repeat?",
    goodbye:  "Thank you for calling. Have a wonderful day. Goodbye!",
    transferring: "Please hold while I connect you with our team.",
    scheduleConfirm: "Your appointment has been booked. You will receive a confirmation shortly.",
  },
  hi: {
    code:     "hi-IN",
    voice:    "Polly.Aditi",          // Aditi supports both Hindi and English
    name:     "Hindi",
    greeting: "Namaste! Aapka swagat hai. Main aapki kaise madad kar sakta hoon?",
    askLang:  "English mein baat karne ke liye, English bolein.",
    notUnderstood: "Maafi kijiye, mujhe samajh nahi aaya. Kya aap dobara bol sakte hain?",
    goodbye:  "Call karne ke liye shukriya. Aapka din shubh ho. Namaste!",
    transferring: "Kripaya rukein, main aapko hamare team se connect kar raha hoon.",
    scheduleConfirm: "Aapki appointment book ho gayi hai. Aapko jald hi confirmation milega.",
  },
};

// Hindi detection keywords
const HINDI_TRIGGERS = [
  "hindi", "हिंदी", "हिन्दी", "hindi", "hindi mein", "hindi me",
  "hindi bolo", "hindi bolein", "hindi chahiye",
];

const ENGLISH_TRIGGERS = [
  "english", "in english", "english please", "speak english",
  "english mein", "angrezi",
];

// ── Feature Export ────────────────────────────────────────────────────────────

module.exports = {
  id:          "language-support",
  name:        "Bilingual Language Support",
  version:     "1.0.0",
  description: "English and Hindi voice support — auto-detect or user-selected",
  enabled:     true,

  /**
   * ctx: {
   *   speech?:   string   — what user said (for auto-detection)
   *   explicit?: "en"|"hi" — force a language
   *   current?:  "en"|"hi" — currently active language
   * }
   * Returns: {
   *   lang:     "en"|"hi"
   *   profile:  LanguageProfile
   *   switched: boolean
   * }
   */
  async handler(ctx = {}) {
    const { speech = "", explicit, current = "en" } = ctx;

    let detected = current;

    if (explicit && LANGUAGES[explicit]) {
      detected = explicit;
    } else if (speech) {
      const lower = speech.toLowerCase().trim();
      if (HINDI_TRIGGERS.some((t) => lower.includes(t))) detected = "hi";
      else if (ENGLISH_TRIGGERS.some((t) => lower.includes(t))) detected = "en";
    }

    return {
      lang:     detected,
      profile:  LANGUAGES[detected],
      switched: detected !== current,
    };
  },

  // Expose raw profiles for direct use
  getProfile: (lang) => LANGUAGES[lang] || LANGUAGES.en,
  getAll: () => LANGUAGES,
};
