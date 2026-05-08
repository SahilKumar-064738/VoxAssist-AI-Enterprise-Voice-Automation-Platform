/**
 * src/utils/validators.js
 */

"use strict";

function isValidPhone(str) {
  const digits = (str || "").replace(/\D/g, "");
  return digits.length >= 10;
}

function parseYesNo(text) {
  const t = (text || "").toLowerCase();
  const yes = ["yes", "yeah", "yep", "sure", "ok", "okay", "haan", "ha", "bilkul", "zaroor", "theek hai"];
  const no  = ["no", "nope", "nahi", "na", "mat", "nahin", "nein"];
  if (yes.some((w) => t.includes(w))) return "yes";
  if (no.some((w) => t.includes(w)))  return "no";
  return null;
}

function sanitizeForTTS(text) {
  return (text || "")
    .replace(/[₹]/g, " rupees ")
    .replace(/[*#_~`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

module.exports = { isValidPhone, parseYesNo, sanitizeForTTS };
