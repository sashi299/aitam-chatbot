"use strict";

// Netlify Function: POST /.netlify/functions/feedback
// Body: { questionId, value: "up" | "down", question?, reply?, sourceIds? }
// Returns: { ok: true }
//
// Mirrors the CORS/validation style used by chat.js. Feedback is appended to
// the local traffic log (data/traffic/events.jsonl) for the weekly review.

const { recordFeedback } = require("./lib/traffic");

const MAX_BODY_BYTES = 16384;
const MAX_QUESTION_ID_CHARS = 200;
const MAX_QUESTION_CHARS = 2000;
const MAX_REPLY_CHARS = 8000;
const MAX_SOURCE_IDS = 30;

const DEFAULT_ALLOWED_ORIGINS = [
  "https://aitam-chatbot-tekkali.netlify.app",
  "https://aitam-chatbot.vercel.app",
  "https://adityatekkali.edu.in",
  "https://www.adityatekkali.edu.in",
  "https://exams.adityatekkali.edu.in",
];
const VERCEL_PREVIEW_ORIGIN_RE = /^https:\/\/aitam-chatbot(?:-[a-z0-9-]+)?\.vercel\.app$/i;
const EXTRA_ORIGINS = (process.env.ALLOWED_ORIGIN || "")
  .split(",")
  .map((s) => s.trim())
  .filter((s) => s && s !== "*");

function getAllowedCorsHeaders(event) {
  const headers = event.headers || {};
  const origin = headers.origin || headers.Origin || "";
  if (!origin) {
    return {
      allowed: true,
      headers: {
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        Vary: "Origin",
      },
    };
  }
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  const isAllowed =
    isLocal ||
    DEFAULT_ALLOWED_ORIGINS.includes(origin) ||
    EXTRA_ORIGINS.includes(origin) ||
    VERCEL_PREVIEW_ORIGIN_RE.test(origin);
  if (!isAllowed) {
    return { allowed: false, headers: { Vary: "Origin" } };
  }
  return {
    allowed: true,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      Vary: "Origin",
    },
  };
}

const json = (statusCode, obj, corsHeaders = {}) => ({
  statusCode,
  headers: {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...corsHeaders,
  },
  body: JSON.stringify(obj),
});

function cleanString(value, maxChars) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxChars);
}

exports.handler = async (event) => {
  const cors = getAllowedCorsHeaders(event);
  if (!cors.allowed) {
    return json(403, { error: "Origin not allowed" }, cors.headers);
  }
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: cors.headers, body: "" };
  }
  if (event.httpMethod !== "POST") {
    return json(405, { error: "Use POST" }, cors.headers);
  }

  const contentType =
    (event.headers && (event.headers["content-type"] || event.headers["Content-Type"])) || "";
  if (contentType && !contentType.toLowerCase().includes("application/json")) {
    return json(415, { error: "Content-Type must be application/json" }, cors.headers);
  }

  const rawBody = typeof event.body === "string" ? event.body : "";
  if (rawBody.length > MAX_BODY_BYTES) {
    return json(413, { error: "Request body too large" }, cors.headers);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody || "{}");
  } catch (_) {
    return json(400, { error: "Invalid JSON body" }, cors.headers);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return json(400, { error: "Body must be a JSON object" }, cors.headers);
  }

  const questionId = cleanString(payload.questionId, MAX_QUESTION_ID_CHARS);
  if (!questionId) {
    return json(400, { error: "questionId is required" }, cors.headers);
  }

  const value = typeof payload.value === "string" ? payload.value.trim().toLowerCase() : "";
  if (value !== "up" && value !== "down") {
    return json(400, { error: 'value must be "up" or "down"' }, cors.headers);
  }

  if (payload.sourceIds !== undefined && !Array.isArray(payload.sourceIds)) {
    return json(400, { error: "sourceIds must be an array" }, cors.headers);
  }
  const sourceIds = Array.isArray(payload.sourceIds)
    ? payload.sourceIds
        .filter((id) => typeof id === "string" && id.trim())
        .slice(0, MAX_SOURCE_IDS)
        .map((id) => id.trim().slice(0, 300))
    : [];

  try {
    const feedback = { questionId, value };
    const question = cleanString(payload.question, MAX_QUESTION_CHARS);
    const reply = cleanString(payload.reply, MAX_REPLY_CHARS);
    if (question) feedback.question = question;
    if (reply) feedback.reply = reply;
    if (sourceIds.length) feedback.sourceIds = sourceIds;

    const logged = recordFeedback(feedback);
    if (!logged) {
      return json(500, { error: "Could not record feedback" }, cors.headers);
    }
    return json(200, { ok: true }, cors.headers);
  } catch (_) {
    // Do not echo request contents or secrets into logs.
    return json(500, { error: "Could not record feedback" }, cors.headers);
  }
};
