"use strict";

/**
 * rag/engine.js
 * ─────────────────────────────────────────────────────────────────────────────
 * TXT-based RAG engine — reads context.txt, chunks it into sections, and
 * retrieves the most relevant chunks for any incoming voice/text query.
 *
 * Design principles:
 *   - Reads a plain .txt file — no JSON, no database
 *   - Splits on section headers (===...=== blocks) for logical chunking
 *   - FAQ block gets special treatment: each Q&A is its own chunk
 *   - Scores by keyword overlap + partial word matching
 *   - Falls back gracefully — always returns something or nothing (never crashes)
 *   - Strict scope: ONLY answers from the loaded text. Never fabricates.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const fs = require("fs");
const path = require("path");

// ─── Config ──────────────────────────────────────────────────────────────────

const KB_PATH = path.join(__dirname, "../../data/context.txt");
const THRESHOLD = 1; // Minimum relevance score to include a chunk
const TOP_K = 3; // Max chunks returned per query

// ─── Load & Parse ─────────────────────────────────────────────────────────────

/**
 * Read context.txt and split it into logical chunks.
 * Each chunk has: { id, heading, body, tokens }
 */
function loadAndChunk(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf-8");
  } catch (err) {
    console.error("[RAG] ❌ Cannot read context.txt:", err.message);
    return [];
  }

  const chunks = [];
  let chunkId = 0;

  // Split on section dividers: lines of 40+ = signs
  const sections = raw
    .split(/={40,}/g)
    .map((s) => s.trim())
    .filter(Boolean);

  let pendingFAQHeader = false; // tracks when we saw "FREQUENTLY ASKED QUESTIONS"

  for (let i = 0; i < sections.length; i++) {
    const section = sections[i];
    if (!section) continue;

    const lines = section
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    const heading = lines[0];
    const headingUp = heading.toUpperCase();
    const body = lines.slice(1).join("\n").trim();

    // Skip terminal marker
    if (headingUp.includes("END OF KNOWLEDGE BASE")) continue;

    // This section is JUST the FAQ label — next section contains the Q&As
    if (headingUp.includes("FREQUENTLY ASKED") || headingUp.includes("FAQ")) {
      if (!body) {
        // The actual Q&A content is in the NEXT section
        pendingFAQHeader = true;
        continue;
      }
      // Body is here in same section
      const faqChunks = parseFAQs(body, chunkId);
      chunks.push(...faqChunks);
      chunkId += faqChunks.length;
      pendingFAQHeader = false;
      continue;
    }

    // Previous section was the FAQ header — this section contains Q&As
    if (pendingFAQHeader) {
      const faqBody = lines.join("\n"); // all lines are Q&A content
      const faqChunks = parseFAQs(faqBody, chunkId);
      chunks.push(...faqChunks);
      chunkId += faqChunks.length;
      pendingFAQHeader = false;
      continue;
    }

    // Regular section
    chunks.push(makeChunk(chunkId++, heading, body));
  }

  console.log(`[RAG] ✅ Loaded ${chunks.length} chunks from context.txt`);
  return chunks;
}

/**
 * Parse a FAQ block into individual Q&A chunks.
 */
function parseFAQs(body, startId, parentHeading) {
  const chunks = [];
  // Match Q: ... A: ... blocks
  const faqPattern = /Q:\s*(.+?)\nA:\s*([\s\S]+?)(?=\nQ:|\s*$)/g;
  let match;
  let id = startId;

  while ((match = faqPattern.exec(body)) !== null) {
    const question = match[1].trim();
    const answer = match[2].trim();
    chunks.push(
      makeChunk(
        id++,
        `FAQ: ${question}`,
        `Question: ${question}\nAnswer: ${answer}`,
      ),
    );
  }

  return chunks;
}

/**
 * Create a chunk object with pre-computed tokens for scoring.
 */
function makeChunk(id, heading, body) {
  const fullText = `${heading}\n${body}`;
  return {
    id,
    heading,
    body,
    tokens: tokenize(fullText),
  };
}

// ─── Tokenizer ────────────────────────────────────────────────────────────────

/**
 * Lowercase, strip punctuation (except ₹), split on whitespace.
 */
function tokenize(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9₹\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1); // drop single chars
}

// ─── Synonyms ─────────────────────────────────────────────────────────────────

/**
 * Expand query tokens with domain synonyms so voice queries map naturally.
 * e.g. "register my company" → also matches "incorporation", "pvt ltd", etc.
 */
const SYNONYMS = {
  gst: ["tax", "goods", "services", "indirect"],
  itr: ["income", "return", "filing", "salaried", "tax"],
  register: ["registration", "incorporate", "incorporation", "setup", "start"],
  company: ["pvt", "ltd", "private", "limited", "opc", "llp", "startup"],
  price: ["cost", "fee", "charge", "pricing", "rate", "how much"],
  pay: ["payment", "upi", "transfer", "bank", "accept"],
  document: ["docs", "documents", "papers", "proof", "required", "need"],
  contact: ["phone", "email", "whatsapp", "call", "reach", "number"],
  time: ["days", "turnaround", "how long", "duration", "deadline"],
  audit: ["statutory", "internal", "audit"],
  refund: ["policy", "cancel", "money back"],
  consult: ["consultation", "free", "advice", "talk", "meeting"],
  founder: ["who", "rahul", "sharma", "partner", "team", "ca"],
  hours: ["open", "working", "timing", "available", "sunday", "weekday"],
};

function expandTokens(tokens) {
  const expanded = new Set(tokens);
  for (const token of tokens) {
    for (const [key, synonymList] of Object.entries(SYNONYMS)) {
      if (token === key || synonymList.includes(token)) {
        expanded.add(key);
        synonymList.forEach((s) => expanded.add(s));
      }
    }
  }
  return [...expanded];
}

// ─── Scoring ──────────────────────────────────────────────────────────────────

/**
 * Score a chunk against expanded query tokens.
 *
 * +4  FAQ heading contains query token (very direct match)
 * +3  chunk heading contains query token
 * +2  chunk body contains query token (exact word)
 * +1  partial substring match inside body
 */
function scoreChunk(chunk, expandedQueryTokens) {
  let score = 0;
  const headingLower = chunk.heading.toLowerCase();
  const bodyLower = chunk.body.toLowerCase();
  const isFAQ = chunk.heading.startsWith("FAQ:");

  for (const token of expandedQueryTokens) {
    if (token.length < 2) continue;

    // Heading match
    if (headingLower.includes(token)) {
      score += isFAQ ? 4 : 3;
    }

    // Body exact word match
    if (chunk.tokens.includes(token)) {
      score += 2;
    } else if (bodyLower.includes(token)) {
      // Partial / substring match
      score += 1;
    }
  }

  return score;
}

// ─── Retrieve ─────────────────────────────────────────────────────────────────

/**
 * Main retrieve function.
 *
 * @param {string} query     - User's spoken or typed query
 * @param {number} threshold - Min score to include (default: THRESHOLD)
 * @param {number} topK      - Max results (default: TOP_K)
 * @returns {{ context: string|null, matched: boolean, matchedHeadings: string[] }}
 */
function retrieve(query, threshold = THRESHOLD, topK = TOP_K) {
  // Guard — if KB failed to load
  if (!Array.isArray(knowledgeBase) || knowledgeBase.length === 0) {
    console.error("[RAG] ❌ Knowledge base not loaded.");
    return { context: null, matched: false, matchedHeadings: [] };
  }

  const rawTokens = tokenize(query);
  const expandedTokens = expandTokens(rawTokens);

  const scored = knowledgeBase
    .map((chunk) => ({ chunk, score: scoreChunk(chunk, expandedTokens) }))
    .filter((item) => item.score >= threshold)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  if (scored.length === 0) {
    console.log(`[RAG] ⚠️  No match for: "${query}"`);
    return { context: null, matched: false, matchedHeadings: [] };
  }

  const matchedHeadings = scored.map((item) => item.chunk.heading);
  console.log(
    `[RAG] ✅ Matched: [${matchedHeadings.join(" | ")}] for: "${query}"`,
  );

  // Build context block to pass into the LLM prompt
  const context = scored
    .map((item) => `### ${item.chunk.heading}\n${item.chunk.body}`)
    .join("\n\n---\n\n");

  return { context, matched: true, matchedHeadings };
}

// ─── Init ─────────────────────────────────────────────────────────────────────

const knowledgeBase = loadAndChunk(KB_PATH);

module.exports = { retrieve, tokenize };
