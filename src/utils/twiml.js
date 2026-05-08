/**
 * src/utils/twiml.js
 * ─────────────────────────────────────────────────────────────────────────────
 * TwiML builder helpers.
 * All Twilio response construction lives here — keeps routes clean.
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const twilio = require("twilio");
const { sanitizeForTTS } = require("./validators");

const VoiceResponse = twilio.twiml.VoiceResponse;
const BASE_URL      = () => process.env.BASE_URL || "http://localhost:3000";

// ── Voice profiles per language ───────────────────────────────────────────────
const VOICE_PROFILES = {
  en: { voice: "Polly.Aditi", language: "en-IN" },
  hi: { voice: "Polly.Aditi", language: "hi-IN" },
};

function voiceFor(lang = "en") {
  return VOICE_PROFILES[lang] || VOICE_PROFILES.en;
}

// ── Core builders ─────────────────────────────────────────────────────────────

/**
 * Build a gather-then-speak response.
 * Gathers speech input and POSTs to actionPath.
 * If noInputPath is given, redirects there on silence.
 */
function buildGather(message, opts = {}) {
  const {
    lang         = "en",
    actionPath   = "/outbound/ai-response",
    noInputPath  = "/outbound/no-input",
    callSid,
  } = opts;

  const twiml   = new VoiceResponse();
  const profile = voiceFor(lang);

  const gather = twiml.gather({
    input:       "speech",
    action:      `${BASE_URL()}${actionPath}${callSid ? `?sid=${callSid}` : ""}`,
    method:      "POST",
    speechTimeout: "auto",
    speechModel:   "phone_call",
    enhanced:      "true",
    language:      profile.language,
  });

  gather.say({ voice: profile.voice, language: profile.language }, sanitizeForTTS(message));

  if (noInputPath) {
    twiml.redirect({ method: "POST" }, `${BASE_URL()}${noInputPath}`);
  }

  return twiml;
}

/**
 * Build a say-then-hangup response.
 */
function buildHangup(message, lang = "en") {
  const twiml   = new VoiceResponse();
  const profile = voiceFor(lang);
  twiml.say({ voice: profile.voice, language: profile.language }, sanitizeForTTS(message));
  twiml.hangup();
  return twiml;
}

/**
 * Build a say-then-redirect response (no gather).
 */
function buildSayRedirect(message, redirectPath, lang = "en") {
  const twiml   = new VoiceResponse();
  const profile = voiceFor(lang);
  twiml.say({ voice: profile.voice, language: profile.language }, sanitizeForTTS(message));
  twiml.redirect({ method: "POST" }, `${BASE_URL()}${redirectPath}`);
  return twiml;
}

/**
 * Send TwiML response from an Express handler.
 */
function sendTwiML(res, twiml) {
  res.set("Content-Type", "text/xml");
  res.send(twiml.toString());
}

module.exports = { buildGather, buildHangup, buildSayRedirect, sendTwiML, voiceFor };
