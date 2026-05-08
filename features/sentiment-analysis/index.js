/**
 * features/sentiment-analysis/index.js
 * ─────────────────────────────────────────────────────────────────────────────
 * FEATURE: Sentiment Analysis
 *
 * Lightweight keyword-based sentiment for call transcripts.
 * (Replace with LLM-based analysis when needed.)
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const POSITIVE = ["thank", "thanks", "great", "excellent", "helpful", "perfect",
  "good", "wonderful", "appreciate", "clear", "understood", "happy", "satisfied",
  "shukriya", "bahut acha", "theek hai", "samajh gaya", "achha", "bilkul"];

const NEGATIVE = ["problem", "issue", "wrong", "error", "bad", "terrible",
  "unhappy", "angry", "frustrated", "stupid", "useless", "not working",
  "repeat", "again", "didn't understand", "confused", "pareshaan", "galat",
  "samajh nahi", "problem hai", "dikkat"];

const URGENT    = ["urgent", "immediately", "asap", "emergency", "right now",
  "jaldi", "abhi", "turant", "foran"];

module.exports = {
  id:          "sentiment-analysis",
  name:        "Sentiment Analysis",
  version:     "1.0.0",
  description: "Keyword-based sentiment scoring for conversations",
  enabled:     true,

  /**
   * ctx: {
   *   text?:       string   — single message to score
   *   transcript?: Array    — full call transcript [{role, content}]
   * }
   * Returns: { sentiment: "positive"|"neutral"|"negative", score, urgent, flags }
   */
  async handler(ctx = {}) {
    const { text, transcript } = ctx;

    const allText = text
      ? text
      : (transcript || []).map((t) => t.content || t.message || "").join(" ");

    const lower  = allText.toLowerCase();
    const tokens = lower.split(/\s+/);

    let posScore = 0;
    let negScore = 0;
    let urgentFlag = false;

    for (const word of POSITIVE) {
      if (lower.includes(word)) posScore += 1;
    }
    for (const word of NEGATIVE) {
      if (lower.includes(word)) negScore += 1;
    }
    for (const word of URGENT) {
      if (lower.includes(word)) { urgentFlag = true; break; }
    }

    const total = posScore + negScore || 1;
    const score = Math.round(((posScore - negScore) / total) * 100);

    let sentiment;
    if (score > 20)       sentiment = "positive";
    else if (score < -10) sentiment = "negative";
    else                  sentiment = "neutral";

    return {
      sentiment,
      score,
      urgent:    urgentFlag,
      posScore,
      negScore,
      flags: {
        frustrated: negScore >= 3,
        satisfied:  posScore >= 3,
        urgent:     urgentFlag,
      },
    };
  },
};
