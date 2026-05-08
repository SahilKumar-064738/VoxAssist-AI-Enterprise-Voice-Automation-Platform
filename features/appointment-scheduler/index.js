/**
 * features/appointment-scheduler/index.js
 * ─────────────────────────────────────────────────────────────────────────────
 * FEATURE: Appointment Scheduler
 *
 * Manages appointment booking, rescheduling, cancellation.
 * Data stored in /data/schedules.json (swap for Supabase later).
 * Prevents double-booking with slot conflict detection.
 *
 * Fix in this version:
 *  - "book" action now checks if an appointment already exists for this
 *    callSid (stored in session via appointmentId). If it does, it calls
 *    reschedule internally instead of creating a duplicate booking.
 *    This fixes the bug where user says "change time to 3 PM" and the AI
 *    confirms the change but schedules.json still has the old time.
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const fs = require("fs");
const path = require("path");
const { v4: uuidv4 } = require("uuid");

const SCHEDULES_FILE = path.join(__dirname, "../../data/schedules.json");

// ── Business Hours Config ────────────────────────────────────────────────────

const SLOT_DURATION_MINS = 30;

const BUSINESS_HOURS = {
  0: null, // Sunday — closed
  1: { open: "10:00", close: "19:00" },
  2: { open: "10:00", close: "19:00" },
  3: { open: "10:00", close: "19:00" },
  4: { open: "10:00", close: "19:00" },
  5: { open: "10:00", close: "19:00" },
  6: { open: "10:00", close: "17:00" }, // Saturday half-day
};

const APPOINTMENT_TYPES = [
  "gst-consultation",
  "itr-filing",
  "company-registration",
  "audit-review",
  "general-consultation",
  "loan-assistance",
  "payroll-setup",
];

// ── File Helpers ──────────────────────────────────────────────────────────────

function readSchedules() {
  try {
    return JSON.parse(fs.readFileSync(SCHEDULES_FILE, "utf-8"));
  } catch {
    return [];
  }
}

function writeSchedules(data) {
  fs.writeFileSync(SCHEDULES_FILE, JSON.stringify(data, null, 2), "utf-8");
}

// ── Slot Logic ────────────────────────────────────────────────────────────────

function parseTime(t) {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function formatTime(mins) {
  const h = Math.floor(mins / 60)
    .toString()
    .padStart(2, "0");
  const m = (mins % 60).toString().padStart(2, "0");
  return `${h}:${m}`;
}

function getAvailableSlots(dateStr) {
  const date = new Date(dateStr);
  const dayOfWeek = date.getDay();
  const hours = BUSINESS_HOURS[dayOfWeek];
  if (!hours) return [];

  const booked = readSchedules()
    .filter((s) => s.date === dateStr && s.status !== "cancelled")
    .map((s) => s.time);

  const slots = [];
  let current = parseTime(hours.open);
  const closeTime = parseTime(hours.close);

  while (current + SLOT_DURATION_MINS <= closeTime) {
    const slotStr = formatTime(current);
    if (!booked.includes(slotStr)) slots.push(slotStr);
    current += SLOT_DURATION_MINS;
  }

  return slots;
}

/**
 * Check if a slot is available.
 * excludeId — when rescheduling, the appointment's current slot must not
 * count as taken against itself, so pass the appointment ID to exclude it.
 */
function isSlotAvailable(dateStr, timeStr, excludeId = null) {
  const date = new Date(dateStr);
  const dayOfWeek = date.getDay();
  const hours = BUSINESS_HOURS[dayOfWeek];
  if (!hours) return false;

  const openMins = parseTime(hours.open);
  const closeMins = parseTime(hours.close);
  const slotMins = parseTime(timeStr);

  // Must be within business hours
  if (slotMins < openMins || slotMins + SLOT_DURATION_MINS > closeMins)
    return false;

  // Must be on a valid 30-min boundary
  if ((slotMins - openMins) % SLOT_DURATION_MINS !== 0) return false;

  const booked = readSchedules()
    .filter(
      (s) =>
        s.date === dateStr && s.status !== "cancelled" && s.id !== excludeId,
    )
    .map((s) => s.time);

  return !booked.includes(timeStr);
}

// ── Feature Export ────────────────────────────────────────────────────────────

module.exports = {
  id: "appointment-scheduler",
  name: "Appointment Scheduler",
  version: "1.0.0",
  description:
    "Book, reschedule, cancel and query appointments with real team members",
  enabled: true,

  /**
   * ctx.action one of:
   *   "book"        — book a new appointment (or update if existingId passed)
   *   "reschedule"  — reschedule existing by id
   *   "cancel"      — cancel by id
   *   "get-slots"   — get available slots for a date
   *   "list"        — list appointments for a userId or phone
   *   "get"         — get appointment by id
   *   "types"       — return appointment types
   */
  async handler(ctx = {}) {
    const { action, data = {}, userId, phone } = ctx;

    switch (action) {
      case "book": {
        const { date, time, type, name, contactPhone, notes, existingId } =
          data;

        if (!date || !time)
          return { ok: false, error: "Date and time required" };

        // ── KEY FIX ──────────────────────────────────────────────────────────
        // If the caller already has a confirmed appointment this session
        // (existingId is passed by the route after the first booking), treat
        // this as an update/reschedule rather than creating a new record.
        // This is what makes "actually change my time to 3 PM" work correctly —
        // instead of writing a second row, it patches the existing one.
        if (existingId) {
          const schedules = readSchedules();
          const idx = schedules.findIndex((s) => s.id === existingId);

          if (idx !== -1) {
            // Check the new slot is free (excluding this appointment's current slot)
            if (!isSlotAvailable(date, time, existingId)) {
              const nextSlots = getAvailableSlots(date).slice(0, 3);
              return {
                ok: false,
                error: "Slot not available",
                nextSlots,
                message: nextSlots.length
                  ? `That slot is taken. Next available: ${nextSlots.join(", ")}`
                  : "No slots available that day.",
              };
            }

            schedules[idx].date = date;
            schedules[idx].time = time;
            schedules[idx].type = type || schedules[idx].type;
            schedules[idx].status = "confirmed";
            schedules[idx].updatedAt = new Date().toISOString();
            writeSchedules(schedules);

            return {
              ok: true,
              appointment: schedules[idx],
              message: `Appointment updated to ${date} at ${time} with ${schedules[idx].assignedTo}. Reference: ${schedules[idx].id}`,
            };
          }
          // existingId not found — fall through and create a fresh booking
        }

        // Normal new booking path
        if (!isSlotAvailable(date, time)) {
          const nextSlots = getAvailableSlots(date).slice(0, 3);
          return {
            ok: false,
            error: "Slot not available",
            nextSlots,
            message: nextSlots.length
              ? `That slot is taken. Next available: ${nextSlots.join(", ")}`
              : "No slots available that day.",
          };
        }

        const appt = {
          id: uuidv4().slice(0, 8).toUpperCase(),
          userId: userId || null,
          phone: (contactPhone || phone || "").replace(/\D/g, "").slice(-10),
          name: name || "Unknown",
          date,
          time,
          type: type || "general-consultation",
          status: "confirmed",
          notes: notes || "",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          assignedTo: assignStaff(type),
        };

        const schedules = readSchedules();
        schedules.push(appt);
        writeSchedules(schedules);

        return {
          ok: true,
          appointment: appt,
          message: `Appointment confirmed for ${date} at ${time} with ${appt.assignedTo}. Reference: ${appt.id}`,
        };
      }

      case "reschedule": {
        const { id, newDate, newTime } = data;
        if (!id) return { ok: false, error: "Appointment ID required" };

        const schedules = readSchedules();
        const idx = schedules.findIndex((s) => s.id === id);
        if (idx === -1) return { ok: false, error: "Appointment not found" };

        if (!isSlotAvailable(newDate, newTime, id)) {
          return {
            ok: false,
            error: "New slot not available",
            nextSlots: getAvailableSlots(newDate).slice(0, 3),
          };
        }

        schedules[idx].date = newDate;
        schedules[idx].time = newTime;
        schedules[idx].status = "confirmed";
        schedules[idx].updatedAt = new Date().toISOString();
        writeSchedules(schedules);

        return {
          ok: true,
          appointment: schedules[idx],
          message: `Rescheduled to ${newDate} at ${newTime}`,
        };
      }

      case "cancel": {
        const { id } = data;
        const schedules = readSchedules();
        const idx = schedules.findIndex((s) => s.id === id);
        if (idx === -1) return { ok: false, error: "Appointment not found" };

        schedules[idx].status = "cancelled";
        schedules[idx].updatedAt = new Date().toISOString();
        writeSchedules(schedules);

        return { ok: true, message: `Appointment ${id} cancelled` };
      }

      case "get-slots": {
        const { date } = data;
        if (!date) return { error: "Date required" };
        const slots = getAvailableSlots(date);
        return {
          date,
          available: slots.length > 0,
          slots,
          businessDay: BUSINESS_HOURS[new Date(date).getDay()] !== null,
        };
      }

      case "list": {
        const schedules = readSchedules();
        const filter = userId
          ? (s) => s.userId === userId
          : phone
            ? (s) => s.phone === (phone || "").replace(/\D/g, "").slice(-10)
            : () => true;

        return {
          appointments: schedules
            .filter(filter)
            .sort((a, b) => (a.date > b.date ? 1 : -1)),
        };
      }

      case "get": {
        const schedules = readSchedules();
        const appt = schedules.find((s) => s.id === data.id);
        return appt ? { found: true, appointment: appt } : { found: false };
      }

      case "types":
        return { types: APPOINTMENT_TYPES };

      default:
        return { error: `Unknown action: ${action}` };
    }
  },

  // Expose helpers for inline use
  getAvailableSlots,
  isSlotAvailable,
  APPOINTMENT_TYPES,
};

// ── Staff Assignment ──────────────────────────────────────────────────────────

function assignStaff(type) {
  const map = {
    "gst-consultation": "CA Rahul Sharma",
    "itr-filing": "CA Neha Gupta",
    "company-registration": "CA Amit Verma",
    "audit-review": "CA Neha Gupta",
    "loan-assistance": "CA Rahul Sharma",
    "payroll-setup": "CA Amit Verma",
  };
  return map[type] || "CA Rahul Sharma";
}
