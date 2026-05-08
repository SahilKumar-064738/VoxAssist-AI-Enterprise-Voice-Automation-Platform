/**
 * call.js
 * Twilio outbound call initiator.
 */

"use strict";

require("dotenv").config();

const twilio = require("twilio");

const client = twilio(
  process.env.TWILIO_ACCOUNT_SID,
  process.env.TWILIO_AUTH_TOKEN
);

async function makeCall(toPhone) {
  return client.calls.create({
    to:           toPhone,
    from:         process.env.TWILIO_PHONE_NUMBER,
    url:          `${process.env.BASE_URL}/outbound/start`,
    statusCallback: `${process.env.BASE_URL}/outbound/status`,
    statusCallbackMethod: "POST",
    statusCallbackEvent:  ["completed", "failed", "busy", "no-answer"],
  });
}

module.exports = { makeCall };
