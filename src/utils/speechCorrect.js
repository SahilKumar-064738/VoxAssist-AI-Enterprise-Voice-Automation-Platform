/**
 * src/utils/speechCorrect.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Speech-to-text correction layer.
 *
 * Twilio STT makes predictable errors — especially on domain-specific words
 * like "consultation", "GST", "ITR", Hindi words, etc.
 *
 * Pipeline:
 *   1. Rule-based corrections  — fast, zero-latency, handles known mishearings
 *   2. Context-aware LLM pass  — only when confidence is low OR text looks wrong
 *
 * Usage:
 *   const { correctSpeech } = require('./speechCorrect');
 *   const clean = await correctSpeech(rawSpeech, confidence, context);
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const Groq = require("groq-sdk");
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

// ─────────────────────────────────────────────────────────────────────────────
// Known STT mishearings — [wrong, right]
// These are phonetically similar words that STT commonly confuses
// in the context of a CA firm phone call.
// ─────────────────────────────────────────────────────────────────────────────

const CORRECTIONS = [
  // Service names
  ["confirmation", "consultation"],
  ["consolation", "consultation"],
  ["consultations", "consultation"],
  ["consul tation", "consultation"],
  ["consul", "consultation"],
  ["constipation", "consultation"], // yes, this happens
  ["consultation fee", "consultation"],
  ["consult ation", "consultation"],

  ["registration", "registration"], // usually fine but normalize
  ["resistration", "registration"],
  ["rejistration", "registration"],

  ["gst", "GST"],
  ["g s t", "GST"],
  ["g.s.t", "GST"],
  ["just", null], // "just" alone is fine — don't correct
  ["just gst", "GST"], // but "just gst" → "GST"

  ["itr", "ITR"],
  ["i t r", "ITR"],
  ["i.t.r", "ITR"],
  ["income tax return", "ITR"],
  ["income tax returns", "ITR"],

  ["pvt ltd", "Private Limited"],
  ["private limited", "Private Limited"],
  ["p v t", "Private Limited"],
  ["llp", "LLP"],
  ["l l p", "LLP"],
  ["opc", "OPC"],
  ["o p c", "OPC"],

  // Dates / times — STT often mishears these
  ["to clock", "o'clock"],
  ["o clock", "o'clock"],
  ["a m", "AM"],
  ["p m", "PM"],
  ["to pm", "2 PM"],
  ["to am", "2 AM"],
  ["fore pm", "4 PM"],
  ["fore am", "4 AM"],
  ["tree pm", "3 PM"],
  ["tree am", "3 AM"],

  // Hindi/Hinglish common mishearings
  ["appointment chahiye", "appointment chahiye"], // normalize
  ["appoint mint", "appointment"],
  ["appoint ment", "appointment"],
  ["appointement", "appointment"],
  ["appoint man", "appointment"],

  ["schedule", "schedule"],
  ["skedule", "schedule"],
  ["schedual", "schedule"],

  ["booking", "booking"],
  ["bookin", "booking"],

  // Financial terms
  ["audit", "audit"],
  ["or dit", "audit"],
  ["or debt", "audit"],

  ["balance sheet", "balance sheet"],
  ["balance cheat", "balance sheet"],
  ["balance sheat", "balance sheet"],

  ["tds", "TDS"],
  ["t d s", "TDS"],
  ["tax deducted", "TDS"],

  ["pan card", "PAN card"],
  ["pan cart", "PAN card"],
  ["pan cord", "PAN card"],

  ["aadhar", "Aadhaar"],
  ["adhar", "Aadhaar"],
  ["adhaar", "Aadhaar"],
  ["a dhar", "Aadhaar"],

  // Common filler mishearings
  ["just consultation", "consultation"],
  ["only consultation", "consultation"],
  ["general consultation", "general consultation"],

  // Numbers spoken as words
  ["won", "one"],
  ["to", "two"], // careful — context matters
  ["for", "four"], // context matters
  ["ate", "eight"],
  ["nein", "nine"],
  ["ten thousand", "10000"],
  ["fifteen hundred", "1500"],
  ["fourteen ninety nine", "1499"],
];

// ─────────────────────────────────────────────────────────────────────────────
// Rule-based correction — O(n) scan, runs in microseconds
// ─────────────────────────────────────────────────────────────────────────────

function ruleCorrect(text) {
  if (!text) return text;

  let result = text.toLowerCase().trim();

  for (const [wrong, right] of CORRECTIONS) {
    if (right === null) continue; // explicit skip
    // Word-boundary aware replacement
    const escaped = wrong.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`\\b${escaped}\\b`, "gi");
    if (regex.test(result)) {
      result = result.replace(regex, right);
    }
  }

  // Capitalize first letter
  result = result.charAt(0).toUpperCase() + result.slice(1);
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// LLM correction — only called when we suspect the transcript is wrong.
// Conditions: confidence < 0.6 OR the text looks phonetically suspicious.
// ─────────────────────────────────────────────────────────────────────────────

const SUSPICIOUS_PATTERN =
  /\b(confirmation|consolation|constipation|resistration|rejistration|or dit|or debt|balance cheat|pan cart|appoint man|skedule)\b/i;

async function llmCorrect(rawText, sessionContext = "") {
  const prompt = `You are correcting speech-to-text transcription errors for phone calls to an Indian CA (Chartered Accountant) firm.

The caller was speaking to an AI assistant about CA services like GST, ITR, company registration, tax consultation, appointments, etc.

The STT system transcribed: "${rawText}"

This may contain mishearing errors. Common mistakes:
- "confirmation" → "consultation"  
- "consolation" → "consultation"
- "just confirmation" → "just consultation"
- "or dit" → "audit"
- "resistration" → "registration"
- "appoint man" → "appointment"
- Dates/times like "to clock" → "o'clock", "fore pm" → "4 PM"

${sessionContext ? `Conversation context: ${sessionContext}` : ""}

Return ONLY the corrected text, nothing else. If the text looks correct already, return it unchanged. Do not add explanations.`;

  try {
    const response = await groq.chat.completions.create({
      model: "llama-3.3-70b-versatile",
      max_tokens: 80,
      temperature: 0,
      messages: [
        {
          role: "system",
          content:
            "You fix speech-to-text errors. Return only the corrected text.",
        },
        { role: "user", content: prompt },
      ],
    });
    return response.choices[0]?.message?.content?.trim() || rawText;
  } catch (err) {
    console.warn("[SpeechCorrect] LLM fallback failed:", err.message);
    return rawText; // fail safe — return original
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Main export — combines rule-based + optional LLM correction
//
// @param rawText     — raw STT output from Twilio
// @param confidence  — Twilio confidence score (0–1)
// @param context     — optional: last assistant message for context
// @returns           — corrected text
// ─────────────────────────────────────────────────────────────────────────────

async function correctSpeech(rawText, confidence = 1.0, context = "") {
  if (!rawText) return rawText;

  // Step 1: Rule-based (always runs)
  const ruleFixed = ruleCorrect(rawText);

  // Log if we changed something
  if (ruleFixed.toLowerCase() !== rawText.toLowerCase()) {
    console.log(`[STT Fix] "${rawText}" → "${ruleFixed}"`);
  }

  // Step 2: LLM correction — only if confidence is low OR text looks suspicious
  const needsLLM = confidence < 0.6 || SUSPICIOUS_PATTERN.test(ruleFixed);

  if (needsLLM) {
    const llmFixed = await llmCorrect(ruleFixed, context);
    if (llmFixed.toLowerCase() !== ruleFixed.toLowerCase()) {
      console.log(`[STT LLM Fix] "${ruleFixed}" → "${llmFixed}"`);
    }
    return llmFixed;
  }

  return ruleFixed;
}

// Export both for testing
module.exports = { correctSpeech, ruleCorrect };
