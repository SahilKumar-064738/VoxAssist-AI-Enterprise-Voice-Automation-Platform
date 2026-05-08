/**
 * src/utils/ai.js
 * ─────────────────────────────────────────────────────────────────────────────
 * AI wrapper — Groq (llama-3.3-70b-versatile)
 *
 * Two exported functions:
 *   callAIConversational(history, opts) — main voice conversation
 *   extractBookingSlots(speech, existing, lang) — pull booking fields from speech
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const Groq = require("groq-sdk");
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

const MODEL = "llama-3.3-70b-versatile";

// ─────────────────────────────────────────────────────────────────────────────
// System prompt
// ─────────────────────────────────────────────────────────────────────────────

function buildVoiceSystemPrompt(opts = {}) {
  const {
    context,
    lang = "en",
    agentName,
    firmName,
    ragMatched,
    bookingState,
  } = opts;

  const name = agentName || process.env.AGENT_NAME || "Priya";
  const firm = firmName || process.env.FIRM_NAME || "Sharma CA Services";

  const langNote =
    lang === "hi"
      ? "Respond ONLY in natural Hinglish (Roman Hindi mixed with English — the way educated Indians actually speak on a phone call). NOT formal Hindi. NOT Devanagari script. Example: 'Haan, GST registration ke liye 1499 rupees lagta hai. Koi documents chahiye?'"
      : "Respond in warm, natural Indian English — the way a helpful professional in India speaks on a phone call.";

  const contextSection =
    ragMatched && context
      ? `KNOWLEDGE BASE (answer from this — do NOT repeat section headings or labels back to the caller):\n${context}`
      : `KNOWLEDGE BASE: No specific match. Use general knowledge about CA services. If you truly cannot answer, say "I'll need to check that and have someone follow up."`;

  // FIX: Tell AI what's already confirmed in booking to avoid re-asking
  const bookingNote = bookingState
    ? `\nBOOKING IN PROGRESS — already confirmed: ${JSON.stringify(bookingState)}\nDo NOT ask again for fields that are already filled. Only ask for what is still null.`
    : "";

  // FIX: Added explicit anti-repetition rule
  return `You are ${name}, a friendly and efficient AI assistant for ${firm}, a CA firm in Punjab, India. You are on a live phone call right now.

PERSONALITY:
- Warm, confident, and efficient — like a helpful colleague, not a robot
- You listen actively and respond to what the caller ACTUALLY said
- You remember everything said earlier in this call — do NOT repeat yourself
- You NEVER re-state the topic or category of what was just discussed (e.g., never say "This is about GST registration" or "Regarding your question about pricing")
- You ask only ONE question at a time
- You never say "Great question!" or "Certainly!" or "Of course!" — just answer naturally

PHONE CALL RULES (critical):
- Keep every reply to 1–3 short sentences. This is a voice call.
- No bullet points, no markdown, no asterisks, no numbered lists
- Say numbers naturally: "1499 rupees" not "₹1,499" or "fourteen hundred and ninety nine"
- Do NOT start your reply by echoing what the caller said or naming the topic
- If something is unclear, ask ONE simple clarifying question

LANGUAGE: ${langNote}

SCOPE:
- Answer questions using the knowledge base below
- For appointments: collect name, date, time, and service type naturally through conversation
- If you genuinely don't know something, say "I'll have to check and get back to you" — don't push WhatsApp unprompted
- Never make up prices, policies, or services${bookingNote}

${contextSection}`.trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// Main voice conversation function
// ─────────────────────────────────────────────────────────────────────────────

async function callAIConversational(history, promptOpts = {}) {
  const systemPrompt = buildVoiceSystemPrompt(promptOpts);

  // FIX: Strip timestamps from history before sending to LLM (saves tokens,
  // prevents confusion). Keep only role + content.
  const cleanHistory = history
    .slice(-20) // last 20 messages max — enough context without bloat
    .map((h) => ({
      role: h.role === "user" ? "user" : "assistant",
      content: String(h.content || h.message || "").slice(0, 500), // cap per-message length
    }));

  const messages = [{ role: "system", content: systemPrompt }, ...cleanHistory];

  try {
    const response = await groq.chat.completions.create({
      model: MODEL,
      max_tokens: 150, // FIX: was 120 — too low, caused mid-thought truncation leading to re-introductions next turn
      temperature: 0.3, // FIX: was 0.4 — slightly lower = less rambling
      messages,
    });

    const raw = response.choices[0]?.message?.content?.trim() || "";
    // Strip any accidental "Priya:" prefix the model sometimes adds
    const cleaned = raw
      .replace(/^(Priya|Assistant|AI|Agent):\s*/i, "")
      // FIX: Strip topic re-statement patterns like "Regarding X," or "About your question on X,"
      .replace(
        /^(regarding|about|on the topic of|so regarding|as for)[^,]+,\s*/i,
        "",
      )
      .replace(
        /^(this is about|this relates to|your question is about)[^.]+\.\s*/i,
        "",
      )
      .trim();

    const lang = promptOpts.lang || "en";
    return (
      cleaned ||
      (lang === "hi"
        ? "Ek second, main check karti hoon. Aur kuch poochna tha?"
        : "Let me check on that. Is there anything else I can help you with?")
    );
  } catch (err) {
    console.error("[AI] Groq error:", err.message);
    const lang = promptOpts.lang || "en";
    return lang === "hi"
      ? "Sorry, ek technical issue aayi. WhatsApp karein 98765 43210."
      : "Sorry, there's a technical issue right now. Please WhatsApp us at 98765 43210.";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Booking slot extractor
//
// FIX: Now truly bilingual — handles Hinglish date/time expressions:
//   "kal", "parson", "aaj", "do baje", "teen baje", "subah", "shaam"
// ─────────────────────────────────────────────────────────────────────────────

async function extractBookingSlots(speech, existing = {}, lang = "en") {
  const today = new Date().toISOString().split("T")[0]; // YYYY-MM-DD

  // FIX: Bilingual Hinglish hints injected into prompt when lang is Hindi
  const hinglishHints =
    lang === "hi"
      ? `
HINGLISH DATE/TIME HINTS (the caller may use these):
- "kal" = tomorrow
- "parson" = day after tomorrow  
- "aaj" = today
- "do baje" = 2:00 PM → "14:00"
- "teen baje" = 3:00 PM → "15:00"
- "char baje" = 4:00 PM → "16:00"
- "das baje" = 10:00 AM → "10:00"
- "gyarah baje" = 11:00 AM → "11:00"
- "barah baje" = 12:00 PM → "12:00"
- "subah" = morning (assume 10:00 if no other hint)
- "shaam" = evening (assume 17:00 if no other hint)
- "Monday", "Tuesday" etc. are used as-is in Hinglish
- "somwar" = Monday, "mangalwar" = Tuesday, "budhwar" = Wednesday,
  "guruwar"/"brihaspatiwar" = Thursday, "shukrawar" = Friday, "shaniwar" = Saturday`
      : "";

  const prompt = `You extract appointment booking details from speech (may be in English or Hinglish).

Today's date is ${today}.
Already collected so far: ${JSON.stringify(existing)}
The caller just said: "${speech}"
${hinglishHints}

Extract any booking fields from what the caller said. Merge with already-collected fields.
Return ONLY a valid JSON object with these exact keys:
{
  "name": string or null,
  "date": "YYYY-MM-DD" or null,
  "time": "HH:MM" (24h format) or null,
  "type": one of ["gst-consultation","itr-filing","company-registration","audit-review","general-consultation","loan-assistance","payroll-setup"] or null,
  "missingFields": ["name","date","time","type"] (list only the ones that are STILL null after merging)
}

Rules:
- Merge new data with already-collected data — never drop existing filled fields
- Parse English dates: "8 April", "April 8th", "next Monday" relative to ${today}
- Parse times: "2 PM" → "14:00", "10 AM" → "10:00", "2" (afternoon) → "14:00"
- Service type mapping: "GST" → "gst-consultation", "ITR"/"income tax"/"tax" → "itr-filing",
  "company"/"pvt ltd"/"LLP" → "company-registration", "audit" → "audit-review",
  "loan" → "loan-assistance", "payroll"/"salary" → "payroll-setup",
  anything unclear → "general-consultation"
- missingFields must ONLY list fields that are null in the MERGED result
- Return ONLY the JSON object — no explanation, no markdown`;

  try {
    const response = await groq.chat.completions.create({
      model: MODEL,
      max_tokens: 200,
      temperature: 0,
      messages: [
        {
          role: "system",
          content:
            "You are a booking data extractor. Return only valid JSON. No markdown. No explanation.",
        },
        { role: "user", content: prompt },
      ],
    });

    const raw = response.choices[0]?.message?.content?.trim() || "{}";
    const clean = raw
      .replace(/```json?\n?/gi, "")
      .replace(/```/g, "")
      .trim();

    let parsed;
    try {
      parsed = JSON.parse(clean);
    } catch {
      // FIX: If JSON parse fails, try extracting the JSON object from the response
      const match = clean.match(/\{[\s\S]*\}/);
      parsed = match ? JSON.parse(match[0]) : {};
    }

    // FIX: Defensive merge — always prefer existing filled fields over null
    const merged = {
      name: parsed.name || existing.name || null,
      date: parsed.date || existing.date || null,
      time: parsed.time || existing.time || null,
      type: parsed.type || existing.type || null,
    };

    // FIX: Recompute missingFields from actual merged state, not LLM's guess
    // This prevents stale missingFields when LLM forgets already-collected data
    const missingFields = ["name", "date", "time", "type"].filter(
      (k) => !merged[k],
    );

    return { ...merged, missingFields };
  } catch (err) {
    console.error("[AI] Slot extraction failed:", err.message);
    // Return existing unchanged — don't lose progress
    const missingFields = ["name", "date", "time", "type"].filter(
      (k) => !existing[k],
    );
    return { ...existing, missingFields };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Single-turn RAG answer (for /ask HTTP endpoint)
// ─────────────────────────────────────────────────────────────────────────────

async function askAI(query, context) {
  const response = await groq.chat.completions.create({
    model: MODEL,
    max_tokens: 150,
    temperature: 0.1,
    messages: [
      {
        role: "system",
        content: `You are a helpful assistant for Sharma CA Services.
Answer ONLY using the context provided. Max 2 short sentences.
If not in context: "I don't have that information. Please contact us at +91 98765 43210."`,
      },
      { role: "user", content: `Context:\n${context}\n\nQuestion: ${query}` },
    ],
  });

  return (
    response.choices[0]?.message?.content?.trim() ||
    "I don't have that information. Please contact us at +91 98765 43210."
  );
}

module.exports = {
  askAI,
  callAIConversational,
  extractBookingSlots,
  buildVoiceSystemPrompt,
};
