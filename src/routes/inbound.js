/**
 * src/routes/inbound.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Inbound call handler
 *
 * Fixes in this version:
 *  - Devanagari speech normalization before RAG/regex (mirrors outbound fix)
 *  - Safe import guard for ai.js
 *  - BOOKING_PATTERN checks both Roman and Devanagari
 *  - AI-initiated hangup detection (AI reply triggers hangup, not just user goodbye)
 *  - Transcript/logs stored in Roman script even when caller speaks Hindi
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const express = require("express");
const router = express.Router();

// Safe import guard
const aiModule = require("../utils/ai");
const callAIConversational = aiModule.callAIConversational;
const extractBookingSlots = aiModule.extractBookingSlots;
if (typeof callAIConversational !== "function") {
  throw new Error(
    "[inbound] callAIConversational is not a function — check src/utils/ai.js exports",
  );
}

const { correctSpeech } = require("../utils/speechCorrect");
const { normalizeSpeech } = require("../utils/speechNormalize");
const { retrieve } = require("../rag/engine");
const { runFeature } = require("../features/registry");
const { logConversation, toRomanScript } = require("../utils/storage");
const {
  getSession,
  deleteSession,
  updateSession,
  updateBooking,
  appendMessage,
  incrementTurn,
  getCallDuration,
} = require("../session/manager");
const { buildGather, buildHangup, sendTwiML } = require("../utils/twiml");

const TERMINAL_STATUSES = [
  "completed",
  "failed",
  "busy",
  "no-answer",
  "canceled",
];

const GOODBYE_PATTERN =
  /\b(goodbye|bye|hang up|end call|that'?s all|i'?m done|talk later|see you|take care|stop|quit|no thanks|nothing else|alvida|theek hai|band karo|shukriya bye)\b/i;

// Detects when the AI reply itself signals end-of-call
const AI_HANGUP_PATTERN =
  /\b(goodbye|bye|take care|have a (great|good) day|alvida|namaste|shukriya bye|ending (the |this )?call|hanging up|band kar(ta|ti) hoon|call (ko |)band)\b/i;

const BOOKING_PATTERN =
  /\b(book|boka|booka|booking|appoint|appointment|schedule|meeting|consult|slot|milna|milne|fix a time|set up a call|arrange|reserve|call back|callback)\b/i;

const DEVANAGARI_BOOKING_PATTERN =
  /[\u0905-\u0939]*(अपॉइंटमेंट|अपोइंटमेंट|बुक|बुकिंग|मिलना|मिलने|शेड्यूल|मीटिंग|स्लॉट)/;

// ── POST /inbound/start ───────────────────────────────────────────────────────

router.all("/start", async (req, res) => {
  const callSid = req.body.CallSid;
  const callerPhone = (req.body.From || "").replace(/\D/g, "").slice(-10);

  console.log(`📲 Inbound | SID: ${callSid} | From: +${callerPhone}`);

  const session = getSession(callSid);
  session.callerPhone = callerPhone;
  session.direction = "inbound";

  let greeting =
    "Hello! Thank you for calling Sharma CA Services. I'm Priya. How can I help you today?";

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
      const name = audit.name ? `, ${audit.name}` : "";
      greeting =
        session.lang === "hi"
          ? `Dobara swagat hai${name}! Main Priya hoon. Aaj kaise madad karoon?`
          : `Welcome back${name}! This is Priya from Sharma CA Services. What can I do for you today?`;
    }
  } catch {}

  updateSession(callSid, {});

  sendTwiML(
    res,
    buildGather(greeting, {
      lang: session.lang,
      actionPath: "/inbound/respond",
      noInputPath: "/inbound/no-input",
    }),
  );
});

// ── POST /inbound/respond ─────────────────────────────────────────────────────

router.post("/respond", async (req, res) => {
  const callSid = req.body.CallSid;
  const rawSpeech = (req.body.SpeechResult || "").trim();
  const confidence = parseFloat(req.body.Confidence || "0");

  const session = getSession(callSid);

  // Low confidence
  if (!rawSpeech || confidence < 0.2) {
    session.retryCount = (session.retryCount || 0) + 1;
    updateSession(callSid, { retryCount: session.retryCount });
    if (session.retryCount >= 3) {
      return sendTwiML(
        res,
        buildHangup(
          session.lang === "hi"
            ? "Awaaz nahi aa rahi. WhatsApp karein 98765 43210. Shukriya!"
            : "I'm having trouble hearing you. Please WhatsApp us at 98765 43210. Goodbye!",
          session.lang,
        ),
      );
    }
    return sendTwiML(
      res,
      buildGather(
        session.lang === "hi"
          ? "Dobara bolein?"
          : "Sorry, could you say that again?",
        {
          lang: session.lang,
          actionPath: "/inbound/respond",
          noInputPath: "/inbound/no-input",
        },
      ),
    );
  }

  session.retryCount = 0;
  session.silenceCount = 0;

  // Devanagari normalization
  const { normalized: normalizedSpeech, isDevanagari: hadDevanagari } =
    normalizeSpeech(rawSpeech);

  if (hadDevanagari && session.lang !== "hi") {
    updateSession(callSid, { lang: "hi" });
    console.log(`🌐 Lang forced → hi (Devanagari detected)`);
  }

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

  const limitHit = incrementTurn(callSid);
  if (limitHit) {
    await finalizeInboundCall(callSid, session);
    return sendTwiML(
      res,
      buildHangup(
        session.lang === "hi"
          ? "Call thodi lambi ho gayi. WhatsApp karein 98765 43210. Shukriya!"
          : "We've been on a while — WhatsApp us at 98765 43210 for anything else. Thank you, goodbye!",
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
    // Language detection on normalized text
    const langResult = await runFeature("language-support", {
      speech: correctedSpeech,
      current: session.lang,
    });
    if (langResult?.switched) {
      updateSession(callSid, { lang: langResult.lang });
      console.log(`🌐 Lang → ${langResult.lang}`);
    }

    // Escalation
    const escalation = await runFeature("smart-escalation", {
      speech: correctedSpeech,
      turnCount: session.turnCount,
      sentiment: session.lastSentiment,
      history: session.history,
    });
    if (escalation?.shouldEscalate) {
      appendMessage(callSid, "assistant", escalation.message);
      await finalizeInboundCall(callSid, session);
      return sendTwiML(res, buildHangup(escalation.message, session.lang));
    }

    // Sentiment
    const sentiment = await runFeature("sentiment-analysis", {
      text: correctedSpeech,
    });
    updateSession(callSid, {
      lastSentiment: sentiment?.sentiment || "neutral",
    });

    // Goodbye — user said bye
    if (GOODBYE_PATTERN.test(correctedSpeech)) {
      const bye =
        session.lang === "hi"
          ? "Shukriya call karne ke liye! WhatsApp karein 98765 43210 kisi bhi kaam ke liye. Namaste!"
          : "Thanks for calling! WhatsApp us at 98765 43210 anytime. Have a great day, goodbye!";
      appendMessage(callSid, "assistant", bye);
      await finalizeInboundCall(callSid, session);
      return sendTwiML(res, buildHangup(bye, session.lang));
    }

    // Booking — check both Roman (corrected) and raw Devanagari
    const hasBookingIntent =
      BOOKING_PATTERN.test(correctedSpeech) ||
      DEVANAGARI_BOOKING_PATTERN.test(rawSpeech);

    if (session.mode === "booking" || hasBookingIntent) {
      if (session.mode !== "booking") {
        updateSession(callSid, { mode: "booking" });
        console.log(`📅 Booking mode [${callSid}]`);
      }
      // Pass rawSpeech — AI handles Devanagari better than our transliteration
      const result = await handleBookingConversation(
        callSid,
        session,
        rawSpeech,
      );
      aiReply = result.reply;
      shouldHangup = result.done;
    } else {
      // Normal RAG + AI — RAG gets Roman, AI gets original
      const { context, matched, matchedHeadings } = retrieve(correctedSpeech);
      updateSession(callSid, { lastRagMatched: matched });

      if (!matched) {
        updateSession(callSid, { ragMisses: (session.ragMisses || 0) + 1 });
      } else {
        updateSession(callSid, { ragMisses: 0 });
        if (matchedHeadings?.length)
          console.log(`[RAG] ${matchedHeadings.join(" | ")}`);
      }

      aiReply = await callAIConversational(session.history, {
        context,
        lang: session.lang,
        ragMatched: matched,
      });

      if ((session.ragMisses || 0) >= 3) {
        const offer =
          session.lang === "hi"
            ? " Yeh thoda specific hai — main team se confirm karke batati hoon."
            : " That's a bit specific — let me have someone from our team follow up with you on that.";
        if (!aiReply.includes("follow up") && !aiReply.includes("confirm"))
          aiReply += offer;
        updateSession(callSid, { mode: "fallback" });
      }
    }
  } catch (err) {
    console.error(`[Inbound] Error: ${err.message}`);
    aiReply =
      session.lang === "hi"
        ? "Technical issue aayi. WhatsApp karein 98765 43210."
        : "Technical issue. Please WhatsApp us at 98765 43210.";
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
    await finalizeInboundCall(callSid, session);
    return sendTwiML(res, buildHangup(aiReply, session.lang));
  }

  sendTwiML(
    res,
    buildGather(aiReply, {
      lang: session.lang,
      actionPath: "/inbound/respond",
      noInputPath: "/inbound/no-input",
    }),
  );
});

// ── POST /inbound/no-input ────────────────────────────────────────────────────

router.post("/no-input", (req, res) => {
  const callSid = req.body.CallSid;
  const session = getSession(callSid);
  session.silenceCount = (session.silenceCount || 0) + 1;
  updateSession(callSid, { silenceCount: session.silenceCount });

  if (session.silenceCount >= 3) {
    return sendTwiML(
      res,
      buildHangup(
        session.lang === "hi"
          ? "Lagta hai busy hain. WhatsApp karein 98765 43210. Shukriya!"
          : "Seems you've stepped away. WhatsApp us at 98765 43210 anytime. Goodbye!",
        session.lang,
      ),
    );
  }

  const nudges = {
    en: [
      "Still there? Happy to help with GST, tax filing, or booking an appointment.",
      "Take your time — what can I help you with?",
    ],
    hi: [
      "Hello? GST, ITR, ya appointment ke liye bol sakte hain.",
      "Koi baat nahi — jab ready ho, bolein.",
    ],
  };
  const list = nudges[session.lang] || nudges.en;
  const msg = list[Math.min(session.silenceCount - 1, list.length - 1)];

  sendTwiML(
    res,
    buildGather(msg, {
      lang: session.lang,
      actionPath: "/inbound/respond",
      noInputPath: "/inbound/no-input",
    }),
  );
});

// ── POST /inbound/status ──────────────────────────────────────────────────────

router.post("/status", async (req, res) => {
  const { CallSid, CallStatus } = req.body;
  if (TERMINAL_STATUSES.includes(CallStatus)) {
    const session = getSession(CallSid);
    if (session) {
      try {
        await finalizeInboundCall(CallSid, session);
      } catch {}
      deleteSession(CallSid);
    }
  }
  res.sendStatus(200);
});

// ── Booking handler ───────────────────────────────────────────────────────────

async function handleBookingConversation(callSid, session, speech) {
  const lang = session.lang;

  const slots = await extractBookingSlots(speech, session.booking, lang);
  updateBooking(callSid, slots);

  const { name, date, time, type, missingFields } = slots;

  if (missingFields && missingFields.length > 0) {
    const nextField = missingFields[0];
    const questions = {
      en: {
        name: "What name should I book the appointment under?",
        date: "What date works for you? We're open Monday to Saturday.",
        time: "And what time? We're available 10 AM to 7 PM.",
        type: "What's this for — GST, ITR filing, company registration, or something else?",
      },
      hi: {
        name: "Kis naam se appointment book karoon?",
        date: "Kaunsi date theek rahegi? Monday se Saturday available hain hum.",
        time: "Kaunsa time chahiye? 10 baje se 7 baje ke beech.",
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
          ? `Ho gaya! ${a.date} ko ${a.time} baje ${a.assignedTo} ke saath appointment confirm hai. Reference: ${a.id}. Aur kuch chahiye?`
          : `Done! Your appointment is confirmed for ${a.date} at ${a.time} with ${a.assignedTo}. Reference: ${a.id}. Anything else I can help with?`;

      updateSession(callSid, {
        mode: "normal",
        booking: { name: null, date: null, time: null, type: null },
      });
      return { reply, done: false };
    } else if (result?.nextSlots?.length) {
      const alts = result.nextSlots.join(", ");
      const reply =
        lang === "hi"
          ? `Wo slot available nahi hai. ${alts} ke time available hain — kaunsa lein?`
          : `That slot's taken. I have ${alts} free — which would work?`;
      updateBooking(callSid, { time: null });
      return { reply, done: false };
    } else {
      const reply =
        lang === "hi"
          ? "Sunday ko band hain hum. Koi aur din chalega?"
          : "We're closed on Sundays. Can we pick another day?";
      updateBooking(callSid, { date: null });
      return { reply, done: false };
    }
  } catch (err) {
    console.error("[Booking/Inbound] Error:", err.message);
    const reply =
      lang === "hi"
        ? "Booking mein issue aayi. WhatsApp karein 98765 43210."
        : "There was a booking issue. Please WhatsApp us at 98765 43210 to confirm.";
    updateSession(callSid, { mode: "normal" });
    return { reply, done: false };
  }
}

// ── Finalize ──────────────────────────────────────────────────────────────────

async function finalizeInboundCall(callSid, session) {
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
      direction: "inbound",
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
    const { saveLead } = require("../utils/storage");
    saveLead({
      phone: session.callerPhone,
      lang: session.lang,
      sentiment: sentimentResult?.sentiment || "neutral",
      topics: (session.history || [])
        .filter((h) => h.role === "user")
        .map((h) => toRomanScript(h.content))
        .slice(0, 3),
      source: "inbound",
    });
  }

  console.log(
    `✅ Inbound call done [${callSid}] — ${duration}s, ${session.turnCount} turns`,
  );
}

module.exports = router;
