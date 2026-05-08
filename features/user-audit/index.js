/**
 * features/user-audit/index.js
 * ─────────────────────────────────────────────────────────────────────────────
 * FEATURE: User Audit — Mini Audit Files Per User
 *
 * Creates and maintains a persistent mini-audit file per caller.
 * Identifies returning callers by phone number.
 * Tracks: call history, preferred language, issues raised, appointments, notes.
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const fs   = require("fs");
const path = require("path");

const USERS_DIR   = path.join(__dirname, "../../data/users");
const USERS_INDEX = path.join(__dirname, "../../data/users.json");

// ── Helpers ──────────────────────────────────────────────────────────────────

function ensureDir() {
  if (!fs.existsSync(USERS_DIR)) fs.mkdirSync(USERS_DIR, { recursive: true });
}

function sanitizePhone(phone) {
  return phone ? phone.replace(/\D/g, "").slice(-10) : null;
}

function readIndex() {
  try { return JSON.parse(fs.readFileSync(USERS_INDEX, "utf-8")); }
  catch { return {}; }
}

function writeIndex(index) {
  fs.writeFileSync(USERS_INDEX, JSON.stringify(index, null, 2), "utf-8");
}

function auditFilePath(userId) {
  return path.join(USERS_DIR, `${userId}.json`);
}

function readAudit(userId) {
  const fp = auditFilePath(userId);
  if (!fs.existsSync(fp)) return null;
  try { return JSON.parse(fs.readFileSync(fp, "utf-8")); }
  catch { return null; }
}

function writeAudit(userId, audit) {
  ensureDir();
  audit.updatedAt = new Date().toISOString();
  fs.writeFileSync(auditFilePath(userId), JSON.stringify(audit, null, 2), "utf-8");
}

function createAudit(userId, phone, name = null) {
  return {
    userId,
    phone:           phone || null,
    name:            name || null,
    createdAt:       new Date().toISOString(),
    updatedAt:       new Date().toISOString(),
    preferredLang:   "en",
    totalCalls:      0,
    totalTurns:      0,
    callHistory:     [],   // [{ callSid, date, duration, lang, summary }]
    issuesRaised:    [],   // [{ date, issue, resolved }]
    appointments:    [],   // [{ id, date, time, type, status }]
    notes:           [],   // [{ date, note, addedBy }]
    tags:            [],   // e.g. ["gst-client", "itr-pending"]
    satisfactionAvg: null,
  };
}

// ── Feature Export ────────────────────────────────────────────────────────────

module.exports = {
  id:          "user-audit",
  name:        "User Audit Files",
  version:     "1.0.0",
  description: "Creates and maintains per-user audit files to remember callers",
  enabled:     true,

  /**
   * ctx.action one of:
   *   "lookup"     — find user by phone, return audit or null
   *   "upsert"     — create or update audit
   *   "log-call"   — append a call entry to user's history
   *   "log-issue"  — append an issue
   *   "add-note"   — add a freeform note
   *   "add-tag"    — add a tag
   *   "set-lang"   — update preferredLang
   *   "get-audit"  — fetch full audit by userId
   */
  async handler(ctx = {}) {
    const { action, phone, userId, data = {} } = ctx;

    switch (action) {
      case "lookup": {
        const p = sanitizePhone(phone);
        if (!p) return { found: false };
        const index = readIndex();
        const uid = index[p];
        if (!uid) return { found: false };
        const audit = readAudit(uid);
        return { found: !!audit, userId: uid, audit };
      }

      case "upsert": {
        const p = sanitizePhone(phone);
        const index = readIndex();

        // Check if existing user
        let uid = (p && index[p]) || userId;
        let audit = uid ? readAudit(uid) : null;

        if (!audit) {
          // New user — generate id
          uid = uid || `usr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          audit = createAudit(uid, p, data.name);
          if (p) { index[p] = uid; writeIndex(index); }
        }

        // Merge updates
        if (data.name && !audit.name)         audit.name         = data.name;
        if (data.preferredLang)               audit.preferredLang = data.preferredLang;
        if (data.tags)                        audit.tags = [...new Set([...audit.tags, ...data.tags])];

        writeAudit(uid, audit);
        return { userId: uid, audit };
      }

      case "log-call": {
        const { uid } = resolveUser(ctx);
        if (!uid) return { ok: false };
        const audit = readAudit(uid) || createAudit(uid, phone);
        audit.totalCalls += 1;
        audit.totalTurns += (data.turns || 0);
        audit.callHistory.push({
          callSid:   data.callSid || "unknown",
          date:      new Date().toISOString(),
          duration:  data.duration || 0,
          turns:     data.turns    || 0,
          lang:      data.lang     || "en",
          summary:   data.summary  || "",
          sentiment: data.sentiment || "neutral",
        });
        // Keep last 50 calls
        if (audit.callHistory.length > 50) audit.callHistory = audit.callHistory.slice(-50);
        writeAudit(uid, audit);
        return { ok: true, userId: uid };
      }

      case "log-issue": {
        const { uid } = resolveUser(ctx);
        if (!uid) return { ok: false };
        const audit = readAudit(uid) || createAudit(uid, phone);
        audit.issuesRaised.push({
          date:     new Date().toISOString(),
          issue:    data.issue || "",
          resolved: false,
          callSid:  data.callSid || "",
        });
        writeAudit(uid, audit);
        return { ok: true };
      }

      case "add-note": {
        const { uid } = resolveUser(ctx);
        if (!uid) return { ok: false };
        const audit = readAudit(uid) || createAudit(uid, phone);
        audit.notes.push({
          date:    new Date().toISOString(),
          note:    data.note || "",
          addedBy: data.addedBy || "system",
        });
        writeAudit(uid, audit);
        return { ok: true };
      }

      case "add-tag": {
        const { uid } = resolveUser(ctx);
        if (!uid) return { ok: false };
        const audit = readAudit(uid) || createAudit(uid, phone);
        audit.tags = [...new Set([...audit.tags, ...(data.tags || [])])];
        writeAudit(uid, audit);
        return { ok: true };
      }

      case "set-lang": {
        const { uid } = resolveUser(ctx);
        if (!uid) return { ok: false };
        const audit = readAudit(uid) || createAudit(uid, phone);
        audit.preferredLang = data.lang || "en";
        writeAudit(uid, audit);
        return { ok: true };
      }

      case "get-audit": {
        const { uid } = resolveUser(ctx);
        if (!uid) return { found: false };
        const audit = readAudit(uid);
        return { found: !!audit, audit };
      }

      default:
        return { error: `Unknown action: ${action}` };
    }
  },

  // Expose direct helpers
  readAudit,
  writeAudit,
  sanitizePhone,
};

// ── Internal helper ───────────────────────────────────────────────────────────

function resolveUser({ userId, phone }) {
  if (userId) return { uid: userId };
  const p = sanitizePhone(phone);
  if (!p) return { uid: null };
  const index = readIndex();
  return { uid: index[p] || null };
}
