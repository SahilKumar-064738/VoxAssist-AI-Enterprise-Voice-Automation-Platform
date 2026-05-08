/**
 * src/routes/outbound.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Outbound call handler
 *
 * Fixes in this version:
 *  - Devanagari speech normalization before RAG/regex (fixes Hindi booking)
 *  - Safe require check for ai.js exports (prevents "not a function" crash)
 *  - AI always receives original speech (not transliterated) for best response
 *  - BOOKING_PATTERN now also matches common Devanagari booking words
 *  - AI-initiated hangup detection (AI reply triggers hangup, not just user goodbye)
 *  - Transcript/logs stored in Roman script even when caller speaks Hindi
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const express = require("express");
const router = express.Router();

const { makeCall } = require("../../call");

// Safe import — guard against stale require cache during hot reload
const aiModule = require("../utils/ai");
const callAIConversational = aiModule.callAIConversational;
const extractBookingSlots = aiModule.extractBookingSlots;
if (typeof callAIConversational !== "function") {
  throw new Error(
    "[outbound] callAIConversational is not a function — check src/utils/ai.js exports",
  );
}

const { correctSpeech } = require("../utils/speechCorrect");
const { normalizeSpeech } = require("../utils/speechNormalize");
const { retrieve } = require("../rag/engine");
const { runFeature } = require("../features/registry");
const {
  logConversation,
  toRomanScript,
  saveLead,
} = require("../utils/storage");
const {
  getSession,
  deleteSession,
  updateSession,
  updateBooking,
  appendMessage,
  incrementTurn,
  getCallDuration,
  getAllSessions,
} = require("../session/manager");
const { buildGather, buildHangup, sendTwiML } = require("../utils/twiml");

// ── Constants ─────────────────────────────────────────────────────────────────

const MAX_SILENCE = 3;
const MAX_TURNS = parseInt(process.env.MAX_TURNS || "25", 10);
const TERMINAL_STATUSES = [
  "completed",
  "failed",
  "busy",
  "no-answer",
  "canceled",
];

const GOODBYE_PATTERN =
  /\b(goodbye|bye|hang up|end call|that'?s all|i'?m done|talk later|see you|take care|gotta go|stop|quit|no thanks|nothing else|alvida|theek hai|band karo|shukriya bye)\b/i;

// Detects when the AI reply itself signals end-of-call
const AI_HANGUP_PATTERN =
  /\b(goodbye|bye|take care|have a (great|good) day|alvida|namaste|shukriya bye|ending (the |this )?call|hanging up|band kar(ta|ti) hoon|call (ko |)band)\b/i;

// Roman Hinglish booking words
const BOOKING_PATTERN =
  /\b(book|boka|booka|booking|appoint|appointment|schedule|meeting|consult|slot|milna|milne|fix a time|set up a call|arrange|reserve|call back|callback)\b/i;

// Devanagari booking words (captured after transliteration but also checked raw
// in case normalization misses something)
const DEVANAGARI_BOOKING_PATTERN =
  /[\u0905-\u0939]*(अपॉइंटमेंट|अपोइंटमेंट|बुक|बुकिंग|मिलना|मिलने|शेड्यूल|मीटिंग|स्लॉट)/;

// ── Greetings ─────────────────────────────────────────────────────────────────

const GREETINGS = {
  en: {
    new: "Hello! Welcome to Sharma CA Services. I'm Priya. How can I help you today?",
    returning: (name) =>
      `Welcome back${name ? ", " + name : ""}! This is Priya. What can I do for you today?`,
  },
  hi: {
    new: "Namaste! Sharma CA Services mein aapka swagat hai. Main Priya hoon. Kaise madad karoon?",
    returning: (name) =>
      `Phir se swagat${name ? ", " + name : ""}! Main Priya hoon. Aaj kaise madad karoon?`,
  },
};

// ── POST /outbound/call-user ──────────────────────────────────────────────────

router.post("/call-user", async (req, res) => {
  const { phone } = req.body;
  if (!phone) return res.status(400).json({ error: "'phone' is required." });
  try {
    const call = await makeCall(phone);
    console.log(`📲 Outbound call | SID: ${call.sid} | To: ${phone}`);
    return res.json({ success: true, sid: call.sid });
  } catch (err) {
    console.error(`❌ Call failed: ${err.message}`);
    return res.status(500).json({ error: err.message });
  }
});

// ── ALL /outbound/start ───────────────────────────────────────────────────────

router.all("/start", async (req, res) => {
  const callSid = req.body.CallSid;
  const callerPhone = (req.body.From || "").replace(/\D/g, "").slice(-10);

  console.log(`📞 Call answered | SID: ${callSid} | From: ${callerPhone}`);

  const session = getSession(callSid);
  session.callerPhone = callerPhone;
  session.direction = "outbound";

  let greeting = GREETINGS[session.lang].new;

  try {
    const auditResult = await runFeature("user-audit", {
      action: "lookup",
      phone: callerPhone,
    });
    if (auditResult?.found && auditResult.audit) {
      const audit = auditResult.audit;
      session.userId = audit.userId;
      session.isReturning = true;
      session.lang = audit.preferredLang || "en";
      greeting = GREETINGS[session.lang].returning(audit.name);
      console.log(`🔁 Returning: ${audit.name || callerPhone}`);
    }
  } catch (err) {
    console.error("[Start] Audit error:", err.message);
  }

  updateSession(callSid, {});

  sendTwiML(
    res,
    buildGather(greeting, {
      lang: session.lang,
      actionPath: "/outbound/ai-response",
      noInputPath: "/outbound/no-input",
    }),
  );
});

// ── POST /outbound/ai-response ────────────────────────────────────────────────

router.post("/ai-response", async (req, res) => {
  const callSid = req.body.CallSid;
  const rawSpeech = (req.body.SpeechResult || "").trim();
  const confidence = parseFloat(req.body.Confidence || "0");

  const session = getSession(callSid);

  console.log(
    `🗣  [${callSid}] conf:${confidence.toFixed(2)} | "${rawSpeech}"`,
  );

  // Low confidence / empty
  if (!rawSpeech || confidence < 0.2) {
    session.retryCount = (session.retryCount || 0) + 1;
    updateSession(callSid, { retryCount: session.retryCount });

    if (session.retryCount >= 3) {
      return sendTwiML(
        res,
        buildHangup(
          session.lang === "hi"
            ? "Aapki awaaz sun nahi pa raha. WhatsApp karein 98765 43210. Shukriya!"
            : "I'm having trouble hearing you. Please WhatsApp us at 98765 43210. Goodbye!",
          session.lang,
        ),
      );
    }
    return sendTwiML(
      res,
      buildGather(
        session.lang === "hi"
          ? "Sorry, thoda aur clear bolein?"
          : "Sorry, could you say that again?",
        {
          lang: session.lang,
          actionPath: "/outbound/ai-response",
          noInputPath: "/outbound/no-input",
        },
      ),
    );
  }

  session.retryCount = 0;
  session.silenceCount = 0;

  // ── Devanagari normalization ──────────────────────────────────────────────
  // Normalize BEFORE speech correction so corrector also sees Roman text.
  // `normalized` → used for RAG, regex patterns, language detection
  // `rawSpeech`  → sent to AI (handles Devanagari natively, gives better response)
  const { normalized: normalizedSpeech, isDevanagari: hadDevanagari } =
    normalizeSpeech(rawSpeech);

  // If Devanagari detected and lang isn't already hi, force switch
  if (hadDevanagari && session.lang !== "hi") {
    updateSession(callSid, { lang: "hi" });
    console.log(`🌐 Lang forced → hi (Devanagari detected)`);
  }

  // Speech correction runs on normalized (Roman) text
  const lastAssistantMsg =
    session.history.filter((h) => h.role === "assistant").slice(-1)[0]
      ?.content || "";
  const correctedSpeech = await correctSpeech(
    normalizedSpeech,
    confidence,
    lastAssistantMsg,
  );
  if (correctedSpeech !== normalizedSpeech) {
    console.log(
      `[STT] Normalized: "${normalizedSpeech}" -> Corrected: "${correctedSpeech}"`,
    );
  }

  // Turn limit
  const limitHit = incrementTurn(callSid);
  if (limitHit) {
    await finalizeCall(callSid, session);
    return sendTwiML(
      res,
      buildHangup(
        session.lang === "hi"
          ? "Call thodi lambi ho gayi. WhatsApp karein 98765 43210. Shukriya!"
          : "We've been on a while — please WhatsApp us at 98765 43210 for anything else. Thank you, goodbye!",
        session.lang,
      ),
    );
  }

  // Log user speech in Roman script (readable in records even if spoken in Hindi)
  const userMessageForLog = toRomanScript(rawSpeech);
  appendMessage(callSid, "user", rawSpeech);
  logConversation({
    callSid,
    userId: session.userId,
    role: "user",
    message: userMessageForLog,
    lang: session.lang,
  });

  let aiReply = "";
  let shouldHangup = false;

  try {
    // Language detection — runs on corrected Roman text
    const langResult = await runFeature("language-support", {
      speech: correctedSpeech,
      current: session.lang,
    });
    if (langResult?.switched) {
      updateSession(callSid, { lang: langResult.lang });
      console.log(`🌐 Lang → ${langResult.lang}`);
    }

    // Goodbye — check normalized speech
    if (GOODBYE_PATTERN.test(correctedSpeech)) {
      const bye =
        session.lang === "hi"
          ? "Shukriya call karne ke liye! Koi bhi kaam ho toh WhatsApp karein 98765 43210. Namaste!"
          : "Thanks for calling Sharma CA Services! WhatsApp us anytime at 98765 43210. Take care, goodbye!";
      appendMessage(callSid, "assistant", bye);
      await finalizeCall(callSid, session);
      return sendTwiML(res, buildHangup(bye, session.lang));
    }

    // Escalation check
    const escalation = await runFeature("smart-escalation", {
      speech: correctedSpeech,
      turnCount: session.turnCount,
      sentiment: session.lastSentiment,
      history: session.history,
    });
    if (escalation?.shouldEscalate) {
      console.log(`🚨 Escalating: ${escalation.reason}`);
      appendMessage(callSid, "assistant", escalation.message);
      await finalizeCall(callSid, session);
      return sendTwiML(res, buildHangup(escalation.message, session.lang));
    }

    // Sentiment
    const sentiment = await runFeature("sentiment-analysis", {
      text: correctedSpeech,
    });
    updateSession(callSid, {
      lastSentiment: sentiment?.sentiment || "neutral",
    });

    // Booking intent — check BOTH Roman and raw Devanagari patterns
    const hasBookingIntent =
      BOOKING_PATTERN.test(correctedSpeech) ||
      DEVANAGARI_BOOKING_PATTERN.test(rawSpeech);

    if (session.mode === "booking" || hasBookingIntent) {
      if (session.mode !== "booking") {
        updateSession(callSid, { mode: "booking" });
        console.log(`📅 Booking mode activated for [${callSid}]`);
      }

      // Pass rawSpeech to booking extractor so it gets the full original input
      // (AI handles Devanagari/Hinglish better than our transliteration map)
      const result = await handleBookingConversation(
        callSid,
        session,
        rawSpeech, // original — AI parses this better
      );
      aiReply = result.reply;
      shouldHangup = result.done;
      if (shouldHangup) await finalizeCall(callSid, session);
    } else {
      // Normal RAG + AI conversation
      // RAG uses corrected Roman text; AI gets the original speech
      const { context, matched, matchedHeadings } = retrieve(correctedSpeech);
      updateSession(callSid, { lastRagMatched: matched });

      if (!matched) {
        session.ragMisses = (session.ragMisses || 0) + 1;
        updateSession(callSid, { ragMisses: session.ragMisses });
      } else {
        updateSession(callSid, { ragMisses: 0 });
        if (matchedHeadings?.length)
          console.log(`[RAG] ${matchedHeadings.join(" | ")}`);
      }

      // AI gets session.history (which has rawSpeech) — handles Devanagari fine
      aiReply = await callAIConversational(session.history, {
        context,
        lang: session.lang,
        ragMatched: matched,
      });

      if (session.ragMisses >= 3) {
        const offer =
          session.lang === "hi"
            ? " Yeh topic thoda specific hai — main team se confirm karke batati hoon."
            : " That's a bit specific — let me have someone from the team follow up with you on that.";
        if (!aiReply.includes("follow up") && !aiReply.includes("confirm"))
          aiReply += offer;
        updateSession(callSid, { mode: "fallback" });
      }
    }
  } catch (err) {
    console.error(`[AI Response] Error: ${err.message}`);
    aiReply =
      session.lang === "hi"
        ? "Sorry, ek technical issue aayi. WhatsApp karein 98765 43210."
        : "Sorry, there's a technical issue. Please WhatsApp us at 98765 43210.";
  }

  // Log AI reply in Roman script
  const aiReplyForLog = toRomanScript(aiReply);
  appendMessage(callSid, "assistant", aiReply);
  logConversation({
    callSid,
    userId: session.userId,
    role: "assistant",
    message: aiReplyForLog,
    lang: session.lang,
  });

  // ── Hangup decision ──────────────────────────────────────────────────────
  // Hang up if: booking explicitly flagged done, OR AI reply contains a
  // goodbye/closing phrase (AI decided to end the call itself).
  if (shouldHangup || AI_HANGUP_PATTERN.test(aiReply)) {
    await finalizeCall(callSid, session);
    return sendTwiML(res, buildHangup(aiReply, session.lang));
  }

  sendTwiML(
    res,
    buildGather(aiReply, {
      lang: session.lang,
      actionPath: "/outbound/ai-response",
      noInputPath: "/outbound/no-input",
    }),
  );
});

// ── POST /outbound/no-input ───────────────────────────────────────────────────

router.post("/no-input", (req, res) => {
  const callSid = req.body.CallSid;
  const session = getSession(callSid);
  session.silenceCount = (session.silenceCount || 0) + 1;
  updateSession(callSid, { silenceCount: session.silenceCount });

  console.log(`🔇 Silence [${callSid}] ${session.silenceCount}/${MAX_SILENCE}`);

  if (session.silenceCount >= MAX_SILENCE) {
    return sendTwiML(
      res,
      buildHangup(
        session.lang === "hi"
          ? "Lagta hai aap busy hain. WhatsApp karein 98765 43210. Shukriya!"
          : "Seems you've stepped away. WhatsApp us at 98765 43210 anytime. Goodbye!",
        session.lang,
      ),
    );
  }

  const nudges = {
    en: [
      "Still there? Happy to help with GST, tax filing, or bookings.",
      "Take your time — what can I help you with today?",
    ],
    hi: [
      "Hello? Main yahan hoon — GST, ITR, ya appointment ke liye bolein.",
      "Koi baat nahi — jab ready ho, bolein.",
    ],
  };
  const list = nudges[session.lang] || nudges.en;
  const msg = list[Math.min(session.silenceCount - 1, list.length - 1)];

  sendTwiML(
    res,
    buildGather(msg, {
      lang: session.lang,
      actionPath: "/outbound/ai-response",
      noInputPath: "/outbound/no-input",
    }),
  );
});

// ── POST /outbound/status ─────────────────────────────────────────────────────

router.post("/status", async (req, res) => {
  const { CallSid, CallStatus, Duration, To, From } = req.body;
  const session = getSession(CallSid);

  console.log(
    `📊 Status [${CallSid}] | ${From}→${To} | ${CallStatus} | ` +
      `${Duration || 0}s | Turns: ${session?.turnCount || 0}`,
  );

  if (TERMINAL_STATUSES.includes(CallStatus)) {
    try {
      if (session) await finalizeCall(CallSid, session);
    } catch (err) {
      console.error("[Status] Finalize error:", err.message);
    }
    deleteSession(CallSid);
  }

  res.sendStatus(200);
});

// ── Booking conversation handler ──────────────────────────────────────────────

async function handleBookingConversation(callSid, session, speech) {
  const lang = session.lang;

  const slots = await extractBookingSlots(speech, session.booking, lang);
  updateBooking(callSid, slots);

  const { name, date, time, type, missingFields } = slots;

  if (missingFields && missingFields.length > 0) {
    const nextField = missingFields[0];
    const questions = {
      en: {
        name: "What name should I put the appointment under?",
        date: "What date works best for you? We're open Monday to Saturday.",
        time: "What time works? We're available from 10 AM to 7 PM.",
        type: "What's this for — GST, ITR, company registration, or something else?",
      },
      hi: {
        name: "Kis naam se appointment book karoon?",
        date: "Kaunsi date aapke liye theek rahegi? Monday se Saturday available hain.",
        time: "Kaunsa time? 10 baje se 7 baje ke beech available hain.",
        type: "Kaunse kaam ke liye — GST, ITR, company registration, ya kuch aur?",
      },
    };
    const q = (questions[lang] || questions.en)[nextField];
    return { reply: q, done: false };
  }

  try {
    const result = await runFeature("appointment-scheduler", {
      action: "book",
      userId: session.userId,
      phone: session.callerPhone,
      data: {
        name: name || "Caller",
        date,
        time: time || "10:00",
        type: type || "general-consultation",
        contactPhone: session.callerPhone,
        // Pass existing appointment ID so a time/date change updates the record
        // instead of creating a duplicate booking in schedules.json
        existingId: session.appointmentId || null,
      },
    });

    if (result?.ok) {
      const a = result.appointment;
      // Store the appointment ID in session so future changes reschedule it
      updateSession(callSid, { appointmentId: a.id });
      const reply =
        lang === "hi"
          ? `Ho gaya! ${a.date} ko ${a.time} baje ${a.assignedTo} ke saath appointment confirm hai. Reference number: ${a.id}. Aur kuch chahiye?`
          : `Done! Your appointment is confirmed for ${a.date} at ${a.time} with ${a.assignedTo}. Reference number: ${a.id}. Is there anything else I can help with?`;

      updateSession(callSid, {
        mode: "normal",
        booking: { name: null, date: null, time: null, type: null },
      });
      return { reply, done: false };
    } else if (result?.nextSlots?.length) {
      const alts = result.nextSlots.join(", ");
      const reply =
        lang === "hi"
          ? `Wo slot available nahi hai. ${date} ke liye ${alts} available hain — kaunsa theek rahega?`
          : `That slot's actually taken. I have ${alts} available on ${date} — which works for you?`;
      updateBooking(callSid, { time: null });
      return { reply, done: false };
    } else {
      const reply =
        lang === "hi"
          ? "Sunday ko hum band hain. Koi weekday ya Saturday chalega?"
          : "We're closed on Sundays. Would any weekday or Saturday work for you?";
      updateBooking(callSid, { date: null });
      return { reply, done: false };
    }
  } catch (err) {
    console.error("[Booking] Error:", err.message);
    const reply =
      lang === "hi"
        ? "Booking mein technical issue aayi. WhatsApp karein 98765 43210."
        : "There was a technical issue with the booking. Please WhatsApp us at 98765 43210.";
    updateSession(callSid, { mode: "normal" });
    return { reply, done: false };
  }
}

// ── Call finalization ─────────────────────────────────────────────────────────

async function finalizeCall(callSid, session) {
  if (!session || session._finalized) return;
  session._finalized = true;

  const duration = getCallDuration(callSid);
  const sentimentResult = await runFeature("sentiment-analysis", {
    transcript: session.history,
  }).catch(() => null);

  // Convert transcript to Roman script before saving report
  const romanTranscript = (session.history || []).map((msg) => ({
    ...msg,
    content: toRomanScript(msg.content),
  }));

  await runFeature("call-tracker", {
    action: "report-call",
    data: {
      callSid,
      userId: session.userId,
      phone: session.callerPhone,
      startTime: new Date(session.startTime || Date.now()).toISOString(),
      duration,
      turns: session.turnCount,
      lang: session.lang,
      sentiment: sentimentResult?.sentiment || "neutral",
      outcome: "completed",
      transcript: romanTranscript,
    },
  }).catch(() => {});

  if (session.callerPhone || session.userId) {
    await runFeature("user-audit", {
      action: "upsert",
      phone: session.callerPhone,
      userId: session.userId,
      data: { preferredLang: session.lang },
    }).catch(() => {});
  }

  // Save unknown callers as leads for team follow-up
  if (!session.userId && session.callerPhone) {
    saveLead({
      phone: session.callerPhone,
      lang: session.lang,
      sentiment: sentimentResult?.sentiment || "neutral",
      topics: (session.history || [])
        .filter((h) => h.role === "user")
        .map((h) => toRomanScript(h.content))
        .slice(0, 3),
      source: "outbound",
    });
  }

  console.log(
    `✅ Call done [${callSid}] — ${duration}s, ${session.turnCount} turns, sentiment: ${sentimentResult?.sentiment}`,
  );
}

// ── Debug routes (dev only) ───────────────────────────────────────────────────

if (process.env.NODE_ENV !== "production") {
  router.get("/session/:sid", (req, res) => {
    const s = getSession(req.params.sid);
    if (!s) return res.status(404).json({ error: "No session" });
    res.json(s);
  });
  router.get("/sessions", (req, res) => {
    res.json({
      sessions: getAllSessions().map((s) => ({
        callSid: s.callSid,
        mode: s.mode,
        turns: s.turnCount,
        lang: s.lang,
        booking: s.booking,
      })),
    });
  });
}

module.exports = router;
