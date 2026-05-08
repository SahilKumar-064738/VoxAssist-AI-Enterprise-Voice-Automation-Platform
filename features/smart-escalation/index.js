/**
 * features/smart-escalation/index.js
 * ─────────────────────────────────────────────────────────────────────────────
 * FEATURE: Smart Escalation
 *
 * Decides WHEN and HOW to escalate to a human agent.
 * Triggered by: sentiment, turn count, explicit request, topic type.
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const ESCALATION_TRIGGERS = {
  explicitRequest: [
    "speak to someone", "talk to a person", "human agent", "real person",
    "manager", "supervisor", "call back", "connect me",
    "kisi se baat", "insaan se baat", "manager se baat", "senior se baat",
  ],
  highValueTopics: [
    "legal notice", "court", "raid", "penalty", "notice", "demand",
    "lawsuit", "fraud", "income tax notice",
  ],
  frustration: [
    "this is useless", "you don't understand", "wasted my time",
    "worst service", "pathetic", "idiotic",
  ],
};

module.exports = {
  id:          "smart-escalation",
  name:        "Smart Escalation",
  version:     "1.0.0",
  description: "Intelligently decides when to escalate calls to human agents",
  enabled:     true,

  /**
   * ctx: {
   *   speech:      string    — latest user speech
   *   turnCount:   number
   *   sentiment:   "positive"|"neutral"|"negative"
   *   ragMatched:  boolean   — was context found?
   *   history:     Array     — conversation so far
   * }
   * Returns: {
   *   shouldEscalate: boolean
   *   reason:         string
   *   priority:       "low"|"medium"|"high"
   *   message:        string   — what to say to user
   * }
   */
  async handler(ctx = {}) {
    const { speech = "", turnCount = 0, sentiment, ragMatched, history = [] } = ctx;
    const lower = speech.toLowerCase();

    // 1. Explicit request
    for (const phrase of ESCALATION_TRIGGERS.explicitRequest) {
      if (lower.includes(phrase)) {
        return escalate("Caller explicitly requested a human agent", "medium",
          "Of course! Let me connect you with our team. Please hold for a moment.");
      }
    }

    // 2. High-value / sensitive topic
    for (const phrase of ESCALATION_TRIGGERS.highValueTopics) {
      if (lower.includes(phrase)) {
        return escalate("Sensitive legal/compliance topic detected", "high",
          "This sounds like an important matter. Let me connect you with a senior CA right away.");
      }
    }

    // 3. Frustration language
    for (const phrase of ESCALATION_TRIGGERS.frustration) {
      if (lower.includes(phrase)) {
        return escalate("Caller frustration detected", "high",
          "I'm sorry for the trouble. Let me get a team member to assist you personally.");
      }
    }

    // 4. Negative sentiment + long call
    if (sentiment === "negative" && turnCount >= 5) {
      return escalate("Sustained negative sentiment after multiple turns", "medium",
        "I want to make sure you get the best help. Let me connect you with our team.");
    }

    // 5. RAG miss after 3 turns
    const ragMisses = history.filter((h) => h.ragMatched === false).length;
    if (ragMisses >= 3) {
      return escalate("3 consecutive RAG misses — beyond AI scope", "low",
        "This requires more detailed expertise. Shall I connect you with one of our CAs?");
      }

    // 6. Very long call
    if (turnCount >= 15) {
      return escalate("Call duration limit reached", "low",
        "It's been a long call. Would you like to speak directly with our team?");
    }

    return { shouldEscalate: false, reason: null, priority: null, message: null };
  },
};

function escalate(reason, priority, message) {
  return { shouldEscalate: true, reason, priority, message };
}
