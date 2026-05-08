/**
 * features/knowledge-base/index.js
 * ─────────────────────────────────────────────────────────────────────────────
 * FEATURE: Knowledge Base
 *
 * Wraps the RAG engine. Provides a simple query interface.
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

module.exports = {
  id:          "knowledge-base",
  name:        "Knowledge Base (RAG)",
  version:     "1.0.0",
  description: "Context retrieval from the firm's knowledge base using keyword matching",
  enabled:     true,

  async handler(ctx = {}) {
    const { query } = ctx;
    if (!query) return { error: "query required" };

    // Lazy-load RAG engine to avoid circular deps
    const { retrieve } = require("../../src/rag/engine");
    const result = retrieve(query);
    return result;
  },
};
