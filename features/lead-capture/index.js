/**
 * features/lead-capture/index.js
 * ─────────────────────────────────────────────────────────────────────────────
 * FEATURE: Lead Capture
 *
 * Captures and stores potential leads during calls.
 * Detects lead intent from conversation.
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const fs   = require("fs");
const path = require("path");

const LEADS_FILE = path.join(__dirname, "../../data/leads.json");

const LEAD_INTENT_PHRASES = [
  "interested", "want to register", "want to file", "need help with",
  "want to start", "how much does it cost", "what is the price",
  "can you help me", "i need", "i want", "planning to",
  "chahiye", "karna hai", "register karna", "file karna", "madad chahiye",
  "kitna kharcha", "kitne mein", "price kya hai",
];

function readLeads() {
  try { return JSON.parse(fs.readFileSync(LEADS_FILE, "utf-8")); }
  catch { return []; }
}

function writeLeads(data) {
  fs.writeFileSync(LEADS_FILE, JSON.stringify(data, null, 2), "utf-8");
}

module.exports = {
  id:          "lead-capture",
  name:        "Lead Capture",
  version:     "1.0.0",
  description: "Captures leads from calls and stores them for follow-up",
  enabled:     true,

  /**
   * ctx.action:
   *   "detect-intent" — check if speech indicates lead intent
   *   "save"          — save a lead
   *   "list"          — list all leads
   *   "update-status" — mark lead as contacted/converted/lost
   */
  async handler(ctx = {}) {
    const { action, data = {} } = ctx;

    switch (action) {
      case "detect-intent": {
        const lower = (data.speech || "").toLowerCase();
        const matched = LEAD_INTENT_PHRASES.filter((p) => lower.includes(p));
        return {
          isLead:       matched.length > 0,
          confidence:   Math.min(matched.length / 3, 1),
          matchedPhrases: matched,
        };
      }

      case "save": {
        const leads = readLeads();
        // Dedup by phone
        const phone = (data.phone || "").replace(/\D/g, "").slice(-10);
        const exists = leads.find((l) => l.phone === phone && phone);
        if (exists) {
          // Update existing lead
          Object.assign(exists, { ...data, updatedAt: new Date().toISOString() });
          writeLeads(leads);
          return { ok: true, updated: true, lead: exists };
        }

        const lead = {
          id:         `lead_${Date.now()}`,
          userId:     data.userId   || null,
          name:       data.name     || "Unknown",
          phone,
          issue:      data.issue    || "",
          source:     data.source   || "voice-call",
          callSid:    data.callSid  || "",
          lang:       data.lang     || "en",
          status:     "new",
          createdAt:  new Date().toISOString(),
          updatedAt:  new Date().toISOString(),
          followUpAt: null,
          notes:      [],
        };

        leads.push(lead);
        writeLeads(leads);
        return { ok: true, updated: false, lead };
      }

      case "list": {
        const { status, limit = 50 } = data;
        let leads = readLeads();
        if (status) leads = leads.filter((l) => l.status === status);
        return { total: leads.length, leads: leads.slice(-limit) };
      }

      case "update-status": {
        const { id, status, note } = data;
        const leads = readLeads();
        const lead = leads.find((l) => l.id === id);
        if (!lead) return { ok: false, error: "Lead not found" };

        lead.status    = status;
        lead.updatedAt = new Date().toISOString();
        if (note) lead.notes.push({ date: new Date().toISOString(), note });

        writeLeads(leads);
        return { ok: true, lead };
      }

      default:
        return { error: `Unknown action: ${action}` };
    }
  },
};
