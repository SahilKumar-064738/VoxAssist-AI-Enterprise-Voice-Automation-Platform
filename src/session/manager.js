/**
 * src/session/manager.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Session store — hybrid in-memory + file-backed.
 *
 * Why file-backed?  nodemon restarts during dev wipe in-memory sessions
 * while Twilio keeps the call alive.  Writing to /tmp/sessions/ means
 * a restarted process can re-hydrate the session on the next webhook hit
 * and the conversation continues without any break.
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const fs = require("fs");
const path = require("path");

const SESSION_DIR = path.join(require("os").tmpdir(), "voice-agent-sessions");
const MAX_TURNS = parseInt(process.env.MAX_TURNS || "25", 10);

// Ensure session directory exists
if (!fs.existsSync(SESSION_DIR)) fs.mkdirSync(SESSION_DIR, { recursive: true });

// In-memory cache — primary store; file is the fallback
const cache = {};

// ── Helpers ────────────────────────────────────────────────────────────────

function sessionFile(callSid) {
  return path.join(SESSION_DIR, `${callSid}.json`);
}

function persistSession(s) {
  try {
    fs.writeFileSync(sessionFile(s.callSid), JSON.stringify(s), "utf-8");
  } catch (e) {
    console.warn("[Session] Persist failed:", e.message);
  }
}

function loadFromDisk(callSid) {
  try {
    const raw = fs.readFileSync(sessionFile(callSid), "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function deleteDisk(callSid) {
  try {
    fs.unlinkSync(sessionFile(callSid));
  } catch {}
}

// ── Session factory ────────────────────────────────────────────────────────

function createSession(callSid) {
  return {
    callSid,
    mode: "normal", // normal | booking | collecting | fallback
    step: null, // sub-step within mode (unused in AI-driven booking)
    lang: "en",
    userId: null,
    callerPhone: null,
    isReturning: false,
    direction: "outbound",

    // Pending booking slots — filled progressively by AI extraction
    booking: {
      name: null,
      date: null,
      time: null,
      type: null,
    },

    // Lead capture
    lead: {
      name: null,
      phone: null,
      issue: null,
    },

    turnCount: 0,
    ragMisses: 0,
    silenceCount: 0,
    retryCount: 0,
    hasLeadIntent: false,
    lastSentiment: "neutral",
    lastRagMatched: false,
    startTime: Date.now(),

    // Full conversation history sent to LLM each turn
    history: [],
  };
}

// ── Public API ─────────────────────────────────────────────────────────────

function getSession(callSid) {
  // 1. In-memory hit
  if (cache[callSid]) return cache[callSid];

  // 2. Disk fallback (process was restarted mid-call)
  const fromDisk = loadFromDisk(callSid);
  if (fromDisk) {
    console.log(`[Session] Re-hydrated from disk: ${callSid}`);
    cache[callSid] = fromDisk;
    return fromDisk;
  }

  // 3. Brand new session
  const s = createSession(callSid);
  cache[callSid] = s;
  persistSession(s);
  return s;
}

function deleteSession(callSid) {
  delete cache[callSid];
  deleteDisk(callSid);
}

function updateSession(callSid, updates) {
  const s = getSession(callSid);
  Object.assign(s, updates);
  persistSession(s);
  return s;
}

function updateLead(callSid, updates) {
  const s = getSession(callSid);
  Object.assign(s.lead, updates);
  persistSession(s);
}

function updateBooking(callSid, updates) {
  const s = getSession(callSid);
  Object.assign(s.booking, updates);
  persistSession(s);
}

function appendMessage(callSid, role, content) {
  const s = getSession(callSid);
  s.history.push({ role, content, timestamp: Date.now() });
  // Keep history from bloating — trim to last 30 messages
  if (s.history.length > 30) s.history = s.history.slice(-30);
  persistSession(s);
}

function incrementTurn(callSid) {
  const s = getSession(callSid);
  s.turnCount += 1;
  persistSession(s);
  return s.turnCount > MAX_TURNS;
}

function resetSession(callSid) {
  const s = createSession(callSid);
  cache[callSid] = s;
  persistSession(s);
}

function getCallDuration(callSid) {
  const s = cache[callSid] || loadFromDisk(callSid);
  if (!s) return 0;
  return Math.round((Date.now() - s.startTime) / 1000);
}

function getAllSessions() {
  return Object.values(cache);
}

module.exports = {
  getSession,
  deleteSession,
  updateSession,
  updateLead,
  updateBooking,
  appendMessage,
  incrementTurn,
  resetSession,
  getCallDuration,
  getAllSessions,
};
