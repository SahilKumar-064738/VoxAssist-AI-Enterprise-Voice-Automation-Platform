/**
 * features/call-tracker/index.js
 * ─────────────────────────────────────────────────────────────────────────────
 * FEATURE: Call Tracker & Report Generator
 *
 * Saves every completed call as a structured report.
 * Generates daily/weekly/user-level summaries.
 *
 * Fix in this version:
 *  - toRomanScript() applied to transcript content when saving reports,
 *    so report files never contain raw Devanagari even if somehow passed in.
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const fs = require("fs");
const path = require("path");

const REPORTS_DIR = path.join(__dirname, "../../data/reports");
const LOGS_FILE = path.join(__dirname, "../../data/logs.json");

// toRomanScript lives in storage.js — import it here so report files
// are always stored in Roman script regardless of what the routes pass in.
const { toRomanScript } = require("../../src/utils/storage");

function ensureDir() {
  if (!fs.existsSync(REPORTS_DIR))
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
}

function readLogs() {
  try {
    return JSON.parse(fs.readFileSync(LOGS_FILE, "utf-8"));
  } catch {
    return [];
  }
}

function writeLogs(data) {
  fs.writeFileSync(LOGS_FILE, JSON.stringify(data, null, 2), "utf-8");
}

module.exports = {
  id: "call-tracker",
  name: "Call Tracker & Reports",
  version: "1.0.0",
  description:
    "Logs and reports on all calls — per user, daily, and weekly summaries",
  enabled: true,

  /**
   * ctx.action one of:
   *   "log"          — append a call log entry
   *   "report-call"  — save full call report to /data/reports/
   *   "daily"        — return today's call stats
   *   "user-history" — return call history for a userId
   *   "recent"       — last N calls
   */
  async handler(ctx = {}) {
    const { action, data = {} } = ctx;
    ensureDir();

    switch (action) {
      case "log": {
        const logs = readLogs();
        logs.push({
          callSid: data.callSid || "unknown",
          userId: data.userId || null,
          phone: data.phone || null,
          role: data.role || "user",
          // Store in Roman script — keeps log file readable in any text editor
          message: toRomanScript(data.message || ""),
          lang: data.lang || "en",
          timestamp: new Date().toISOString(),
        });
        // Rolling cap — keep last 5000 log lines
        if (logs.length > 5000) logs.splice(0, logs.length - 5000);
        writeLogs(logs);
        return { ok: true };
      }

      case "report-call": {
        // Convert transcript messages to Roman script before saving the report file.
        // The routes already do this, but this is a safety net in case anything
        // slipped through (e.g. direct calls from tests or other routes).
        const rawTranscript = data.transcript || [];
        const romanTranscript = rawTranscript.map((msg) => {
          if (typeof msg === "string") return toRomanScript(msg);
          // History objects have { role, content, timestamp }
          return { ...msg, content: toRomanScript(msg.content || "") };
        });

        const report = {
          callSid: data.callSid || "unknown",
          userId: data.userId || null,
          phone: data.phone || null,
          name: data.name || "Unknown",
          date: new Date().toISOString().split("T")[0],
          startTime: data.startTime || new Date().toISOString(),
          endTime: new Date().toISOString(),
          duration: data.duration || 0,
          turns: data.turns || 0,
          lang: data.lang || "en",
          direction: data.direction || "outbound",
          sentiment: data.sentiment || "neutral",
          topics: data.topics || [],
          outcome: data.outcome || "completed",
          transcript: romanTranscript,
          ragMatches: data.ragMatches || [],
          notes: data.notes || "",
        };

        const filename = `${report.date}_${report.callSid}.json`;
        const filepath = path.join(REPORTS_DIR, filename);
        fs.writeFileSync(filepath, JSON.stringify(report, null, 2), "utf-8");

        return { ok: true, filename, path: filepath };
      }

      case "daily": {
        const today = new Date().toISOString().split("T")[0];
        const files = fs
          .readdirSync(REPORTS_DIR)
          .filter((f) => f.startsWith(today));
        const reports = files
          .map((f) => {
            try {
              return JSON.parse(
                fs.readFileSync(path.join(REPORTS_DIR, f), "utf-8"),
              );
            } catch {
              return null;
            }
          })
          .filter(Boolean);

        return {
          date: today,
          total: reports.length,
          avgDuration: avg(reports.map((r) => r.duration)),
          avgTurns: avg(reports.map((r) => r.turns)),
          languages: countBy(reports, "lang"),
          outcomes: countBy(reports, "outcome"),
          sentiments: countBy(reports, "sentiment"),
          reports,
        };
      }

      case "user-history": {
        const { userId, phone } = ctx;
        const files = fs.readdirSync(REPORTS_DIR);
        const reports = files
          .map((f) => {
            try {
              return JSON.parse(
                fs.readFileSync(path.join(REPORTS_DIR, f), "utf-8"),
              );
            } catch {
              return null;
            }
          })
          .filter((r) => r && (r.userId === userId || r.phone === phone));

        return {
          total: reports.length,
          reports: reports.sort((a, b) => (b.startTime > a.startTime ? 1 : -1)),
        };
      }

      case "recent": {
        const limit = data.limit || 10;
        const files = fs
          .readdirSync(REPORTS_DIR)
          .sort()
          .reverse()
          .slice(0, limit * 2);
        const reports = files
          .map((f) => {
            try {
              return JSON.parse(
                fs.readFileSync(path.join(REPORTS_DIR, f), "utf-8"),
              );
            } catch {
              return null;
            }
          })
          .filter(Boolean)
          .slice(0, limit);

        return { reports };
      }

      default:
        return { error: `Unknown action: ${action}` };
    }
  },
};

function avg(arr) {
  if (!arr.length) return 0;
  return Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
}

function countBy(arr, key) {
  return arr.reduce((acc, item) => {
    const v = item[key] || "unknown";
    acc[v] = (acc[v] || 0) + 1;
    return acc;
  }, {});
}
