/**
 * src/utils/storage.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Atomic file-based storage helpers.
 *
 * Fixes in this version:
 *  - toRomanScript() — converts Devanagari to Roman/Hinglish script for storage.
 *    Records and transcripts stay in Roman script even when caller spoke Hindi.
 *  - logConversation() now applies toRomanScript() before writing to logs.json
 *  - saveLead() is now actively used — wires up leads.json for unknown callers.
 *
 * Replace readJSON/writeJSON internals to point at Supabase when ready.
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "../../data");
const LEADS_FILE = path.join(DATA_DIR, "leads.json");
const LOGS_FILE = path.join(DATA_DIR, "logs.json");

// ── Generic helpers ───────────────────────────────────────────────────────────

function readJSON(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return [];
  }
}

function writeJSON(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmp, filePath); // atomic rename
}

// ── Devanagari → Roman script converter ──────────────────────────────────────
//
// Keeps Hindi LANGUAGE but writes it in Roman/English SCRIPT in all records,
// logs, and transcripts. This way:
//   - logs.json is human-readable (no Devanagari boxes)
//   - call reports are readable without a Hindi font
//   - The actual voice call is still fully in Hindi (Priya speaks Hindi)
//
// This is a character-level transliteration map covering all common consonants,
// vowels, matras (vowel marks), numerals, and grammatical particles.
// ─────────────────────────────────────────────────────────────────────────────

const DEVANAGARI_MAP = {
  // Independent vowels
  अ: "a",
  आ: "aa",
  इ: "i",
  ई: "ee",
  उ: "u",
  ऊ: "oo",
  ए: "e",
  ऐ: "ai",
  ओ: "o",
  औ: "au",
  ऋ: "ri",
  अं: "an",
  अः: "ah",

  // Consonants — ka group
  क: "k",
  ख: "kh",
  ग: "g",
  घ: "gh",
  ङ: "ng",

  // Consonants — cha group
  च: "ch",
  छ: "chh",
  ज: "j",
  झ: "jh",
  ञ: "ny",

  // Consonants — ta group (retroflex)
  ट: "t",
  ठ: "th",
  ड: "d",
  ढ: "dh",
  ण: "n",

  // Consonants — ta group (dental)
  त: "t",
  थ: "th",
  द: "d",
  ध: "dh",
  न: "n",

  // Consonants — pa group
  प: "p",
  फ: "ph",
  ब: "b",
  भ: "bh",
  म: "m",

  // Semi-vowels and sibilants
  य: "y",
  र: "r",
  ल: "l",
  व: "v",
  श: "sh",
  ष: "sh",
  स: "s",
  ह: "h",

  // Additional
  ळ: "l",
  क्ष: "ksh",
  ज्ञ: "gyn",
  त्र: "tr",
  श्र: "shr",

  // Vowel matras (dependent vowel signs attached to consonants)
  "ा": "a",
  "ि": "i",
  "ी": "ee",
  "ु": "u",
  "ू": "oo",
  "े": "e",
  "ै": "ai",
  "ो": "o",
  "ौ": "au",
  "ृ": "ri",

  // Anusvara, visarga, halant, zero-width characters
  "ं": "n",
  "ः": "h",
  "्": "",
  "\u200d": "",
  "\u200c": "",

  // Devanagari numerals
  "०": "0",
  "१": "1",
  "२": "2",
  "३": "3",
  "४": "4",
  "५": "5",
  "६": "6",
  "७": "7",
  "८": "8",
  "९": "9",

  // Punctuation
  "।": ".",
  "॥": ".",
};

/**
 * Convert a string from Devanagari script to Roman/Hinglish script.
 * Roman characters in the string are preserved as-is.
 * If the string has no Devanagari at all, it is returned unchanged (fast path).
 *
 * @param {string} text
 * @returns {string}
 */
function toRomanScript(text) {
  if (!text || typeof text !== "string") return text;

  // Fast path — no Devanagari present, skip processing
  if (!/[\u0900-\u097F]/.test(text)) return text;

  let result = "";
  // Iterate character by character; check 2-char sequences first (matras + halant combos)
  let i = 0;
  while (i < text.length) {
    // Try 2-character sequence first (e.g. "अं", "अः")
    const twoChar = text.slice(i, i + 2);
    if (DEVANAGARI_MAP[twoChar] !== undefined) {
      result += DEVANAGARI_MAP[twoChar];
      i += 2;
      continue;
    }
    // Single character
    const oneChar = text[i];
    if (DEVANAGARI_MAP[oneChar] !== undefined) {
      result += DEVANAGARI_MAP[oneChar];
    } else {
      // Non-Devanagari character (Roman letters, spaces, punctuation) — keep as-is
      result += oneChar;
    }
    i++;
  }

  // Clean up: collapse multiple spaces, trim
  return result.replace(/\s{2,}/g, " ").trim();
}

// ── Lead operations ───────────────────────────────────────────────────────────
//
// leads.json stores unknown callers (no userId) as prospects.
// The call routes call saveLead() at the end of every call where the caller
// was not a registered user. Your team can review leads.json to follow up.
// ─────────────────────────────────────────────────────────────────────────────

function saveLead(lead) {
  const leads = readJSON(LEADS_FILE);
  leads.push({
    ...lead,
    // Ensure any text fields are stored in Roman script
    topics: Array.isArray(lead.topics)
      ? lead.topics.map((t) => toRomanScript(t))
      : lead.topics,
    capturedAt: new Date().toISOString(),
  });
  writeJSON(LEADS_FILE, leads);
}

// ── Conversation logging ──────────────────────────────────────────────────────
//
// Stores logs in Roman script regardless of input script.
// This keeps logs.json readable even for Hindi calls.
// ─────────────────────────────────────────────────────────────────────────────

function logConversation(entry) {
  try {
    const logs = readJSON(LOGS_FILE);
    logs.push({
      ...entry,
      // Convert Devanagari → Roman so logs are always readable in any text editor
      message: toRomanScript(entry.message),
      timestamp: new Date().toISOString(),
    });
    // Rolling cap — avoid unbounded growth
    if (logs.length > 10000) logs.splice(0, logs.length - 10000);
    writeJSON(LOGS_FILE, logs);
  } catch (err) {
    console.error("[Storage] Failed to log:", err.message);
  }
}

module.exports = {
  readJSON,
  writeJSON,
  saveLead,
  logConversation,
  toRomanScript,
};
