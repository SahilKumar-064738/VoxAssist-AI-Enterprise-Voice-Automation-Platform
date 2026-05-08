/**
 * src/index.js
 * ─────────────────────────────────────────────────────────────────────────────
 * AI Voice Agent — Express server entry point
 *
 * Boot sequence:
 *   1. Load all features from /features/ via registry
 *   2. Mount routes (inbound + outbound + admin + dashboard)
 *   3. Start server
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

require("dotenv").config();

const express = require("express");
const path    = require("path");
const app     = express();

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

// ── Boot: Load Feature Registry ───────────────────────────────────────────────
const { loadFeatures, getFeatureSummary } = require("./features/registry");
loadFeatures();

// ── Routes ────────────────────────────────────────────────────────────────────
const outboundRouter = require("./routes/outbound");
const inboundRouter  = require("./routes/inbound");
const adminRouter    = require("./routes/admin");

app.use("/outbound",   outboundRouter);
app.use("/inbound",    inboundRouter);
app.use("/admin",      adminRouter);

// ── Dashboard UI ──────────────────────────────────────────────────────────────
app.use("/dashboard", express.static(path.join(__dirname, "../dashboard")));
app.get("/", (req, res) => res.redirect("/dashboard"));

// ── Health check ──────────────────────────────────────────────────────────────
app.get("/health", (req, res) => {
  const features = getFeatureSummary();
  res.json({
    status:    "ok",
    firm:      process.env.FIRM_NAME   || "Sharma CA Services",
    agent:     process.env.AGENT_NAME  || "Priya",
    env:       process.env.NODE_ENV    || "development",
    baseUrl:   process.env.BASE_URL    || "NOT SET ⚠️",
    features: {
      total:   features.total,
      enabled: features.enabled,
    },
    timestamp: new Date().toISOString(),
  });
});

// ── Quick test trigger (dev only) ─────────────────────────────────────────────
app.get("/test-call", async (req, res) => {
  const phone = req.query.phone || process.env.TEST_PHONE_NUMBER;
  if (!phone) return res.status(400).json({ error: "Provide ?phone=+91xxxxxxxxxx" });
  try {
    const { makeCall } = require("../call");
    const call = await makeCall(phone);
    res.json({ message: `Calling ${phone}`, sid: call.sid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 404 ───────────────────────────────────────────────────────────────────────
app.use((req, res) => {
  console.warn(`[404] ${req.method} ${req.path}`);
  res.status(404).json({ error: "Route not found." });
});

// ── Global error handler ──────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error("[App] Unhandled error:", err.message);
  res.status(500).json({ error: "Internal server error." });
});

// ── Start server ──────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  const summary = getFeatureSummary();
  console.log("════════════════════════════════════════════");
  console.log(`🚀  Server running on port ${PORT}`);
  console.log(`🌐  Base URL   : ${process.env.BASE_URL || "NOT SET ⚠️"}`);
  console.log(`📞  Twilio #   : ${process.env.TWILIO_PHONE_NUMBER || "NOT SET ⚠️"}`);
  console.log(`🤖  Agent      : ${process.env.AGENT_NAME || "Priya"}`);
  console.log(`🏢  Firm       : ${process.env.FIRM_NAME  || "Sharma CA Services"}`);
  console.log("────────────────────────────────────────────");
  console.log(`🧩  Features   : ${summary.enabled}/${summary.total} enabled`);
  summary.features.forEach((f) => {
    console.log(`    ${f.enabled ? "✅" : "❌"} ${f.id} v${f.version}`);
  });
  console.log("────────────────────────────────────────────");
  console.log("Routes:");
  console.log("  GET  /                           → Dashboard UI");
  console.log("  GET  /health");
  console.log("  GET  /test-call?phone=+91xxxxxxxxxx");
  console.log("  ALL  /inbound/start              [Twilio inbound webhook]");
  console.log("  POST /inbound/respond            [Twilio speech]");
  console.log("  POST /inbound/no-input           [Twilio silence]");
  console.log("  POST /inbound/status             [Twilio status]");
  console.log("  POST /outbound/call-user         { phone }");
  console.log("  ALL  /outbound/start             [Twilio outbound webhook]");
  console.log("  POST /outbound/ai-response       [Twilio speech]");
  console.log("  POST /outbound/no-input          [Twilio silence]");
  console.log("  POST /outbound/status            [Twilio status]");
  console.log("  GET  /admin/features");
  console.log("  GET  /admin/reports/daily");
  console.log("  GET  /admin/leads");
  console.log("  GET  /admin/schedules");
  console.log("  GET  /admin/slots?date=YYYY-MM-DD");
  console.log("  GET  /admin/user/:phone");
  console.log("════════════════════════════════════════════");
});

module.exports = app;
