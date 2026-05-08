/**
 * src/routes/admin.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Admin / Features API
 *
 * GET  /admin/features             → list all features + count
 * GET  /admin/features/:id         → get one feature detail
 * GET  /admin/reports/daily        → today's call report
 * GET  /admin/reports/recent       → last N calls
 * GET  /admin/leads                → all leads (with optional status filter)
 * GET  /admin/schedules            → all appointments
 * GET  /admin/user/:phone          → user audit file by phone
 * GET  /admin/slots?date=YYYY-MM-DD → available slots for a date
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const express = require("express");
const router  = express.Router();

const { getFeatureSummary } = require("../features/registry");
const { runFeature }        = require("../features/registry");

// Simple API key guard for admin routes
function apiKeyGuard(req, res, next) {
  const key = req.headers["x-api-key"] || req.query.key;
  if (process.env.ADMIN_API_KEY && key !== process.env.ADMIN_API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

router.use(apiKeyGuard);

// ── Features ──────────────────────────────────────────────────────────────────

router.get("/features", (req, res) => {
  res.json(getFeatureSummary());
});

// ── Reports ───────────────────────────────────────────────────────────────────

router.get("/reports/daily", async (req, res) => {
  const result = await runFeature("call-tracker", { action: "daily" });
  res.json(result || { error: "Call tracker not available" });
});

router.get("/reports/recent", async (req, res) => {
  const limit  = parseInt(req.query.limit || "10", 10);
  const result = await runFeature("call-tracker", { action: "recent", data: { limit } });
  res.json(result || []);
});

// ── Leads ─────────────────────────────────────────────────────────────────────

router.get("/leads", async (req, res) => {
  const result = await runFeature("lead-capture", {
    action: "list",
    data:   { status: req.query.status, limit: parseInt(req.query.limit || "50", 10) },
  });
  res.json(result || []);
});

router.patch("/leads/:id/status", async (req, res) => {
  const result = await runFeature("lead-capture", {
    action: "update-status",
    data:   { id: req.params.id, status: req.body.status, note: req.body.note },
  });
  res.json(result || { error: "Failed" });
});

// ── Schedules / Appointments ──────────────────────────────────────────────────

router.get("/schedules", async (req, res) => {
  const result = await runFeature("appointment-scheduler", {
    action: "list",
    userId: req.query.userId,
    phone:  req.query.phone,
  });
  res.json(result || []);
});

router.get("/slots", async (req, res) => {
  const { date } = req.query;
  if (!date) return res.status(400).json({ error: "?date=YYYY-MM-DD required" });
  const result = await runFeature("appointment-scheduler", {
    action: "get-slots",
    data:   { date },
  });
  res.json(result || { slots: [] });
});

router.post("/schedules/cancel", async (req, res) => {
  const result = await runFeature("appointment-scheduler", {
    action: "cancel",
    data:   { id: req.body.id },
  });
  res.json(result || { error: "Failed" });
});

// ── User Audit ────────────────────────────────────────────────────────────────

router.get("/user/:phone", async (req, res) => {
  const result = await runFeature("user-audit", {
    action: "lookup",
    phone:  req.params.phone,
  });
  if (!result?.found) return res.status(404).json({ error: "User not found" });
  res.json(result.audit);
});

module.exports = router;
