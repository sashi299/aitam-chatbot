"use strict";

// Lightweight traffic + failure logging for the AITAM chatbot.
// Zero external dependencies. Writes one JSON object per line (JSONL).
//
// Default location: <repo>/data/traffic/events.jsonl
// Override with TRAFFIC_DIR=/some/dir (the file is always events.jsonl).

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const EVENTS_FILENAME = "events.jsonl";
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SOURCE_IDS = 30;
const SECRET_KEY_RE = /(api[_-]?key|authorization|password|secret|token|access[_-]?key)/i;

function trafficDir() {
  const configured = (process.env.TRAFFIC_DIR || "").trim();
  return configured ? path.resolve(configured) : path.join(REPO_ROOT, "data", "traffic");
}

function trafficFile() {
  return path.join(trafficDir(), EVENTS_FILENAME);
}

function newQuestionId() {
  try {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  } catch (_) {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }
}

function isoNow() {
  return new Date().toISOString();
}

function toMs(ts) {
  const ms = Date.parse(String(ts || ""));
  return Number.isFinite(ms) ? ms : 0;
}

function toIso(ts) {
  const ms = toMs(ts);
  return ms ? new Date(ms).toISOString() : "";
}

function clip(value, max) {
  const s = String(value == null ? "" : value);
  return s.length > max ? s.slice(0, max) : s;
}

// Never let credentials/metadata sneak into the append-only log.
function withoutSecrets(obj) {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SECRET_KEY_RE.test(key)) continue;
    out[key] = value;
  }
  return out;
}

function logEvent(event) {
  let entry = null;
  try {
    const base = event && typeof event === "object" && !Array.isArray(event) ? event : { value: event };
    const clean = withoutSecrets(base);
    entry = {
      ...clean,
      ts: typeof clean.ts === "string" && clean.ts ? clean.ts : isoNow(),
    };
    if (!entry.kind) entry.kind = "chat";
    if (typeof entry.questionId !== "string" || !entry.questionId.trim()) {
      entry.questionId = newQuestionId();
    }
    if (entry.reply != null) entry.reply = clip(entry.reply, 8000);

    fs.mkdirSync(trafficDir(), { recursive: true });
    fs.appendFileSync(trafficFile(), `${JSON.stringify(entry)}\n`, "utf8");
    return entry;
  } catch (_) {
    // Traffic logging must never break a chat response.
    return entry;
  }
}

function readEvents(options = {}) {
  let raw = "";
  try {
    raw = fs.readFileSync(trafficFile(), "utf8");
  } catch (_) {
    return [];
  }

  const events = [];
  for (const line of raw.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        events.push(parsed);
      }
    } catch (_) {
      // Ignore a partially written / corrupt line.
    }
  }

  const sinceDays = options.sinceDays === undefined ? 7 : Number(options.sinceDays);
  const limit = options.limit === undefined ? 100000 : Math.max(0, Number(options.limit) || 0);
  const cutoff = Number.isFinite(sinceDays) && sinceDays > 0 ? Date.now() - sinceDays * DAY_MS : null;

  let filtered = events;
  if (cutoff !== null) {
    filtered = events.filter((event) => {
      const ms = toMs(event.ts);
      return !ms || ms >= cutoff; // keep legacy lines without a usable timestamp
    });
  }

  filtered.sort((a, b) => toMs(a.ts) - toMs(b.ts));
  return limit > 0 ? filtered.slice(-limit) : filtered;
}

function normalizeQuestion(question) {
  return String(question == null ? "" : question)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sourceIdsOf(event) {
  const ids = [];
  const seen = new Set();
  const add = (value) => {
    let raw = value;
    if (raw && typeof raw === "object") raw = raw.id != null ? raw.id : raw.sourceId;
    if (raw == null) return;
    const id = clip(raw, 300).trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  if (Array.isArray(event.sourceIds)) event.sourceIds.forEach(add);
  if (Array.isArray(event.sources)) event.sources.forEach(add);
  return ids;
}

function isQuestionEvent(event) {
  if (!event || event.kind === "feedback") return false;
  return typeof event.question === "string" || typeof event.reply === "string";
}

function summarizeFailures(events) {
  const list = Array.isArray(events) ? events.filter((e) => e && typeof e === "object") : [];

  // First pass: remember the freshest question metadata for feedback correlation.
  const metaById = new Map();
  for (const event of list) {
    if (!isQuestionEvent(event)) continue;
    const id = typeof event.questionId === "string" ? event.questionId : "";
    if (!id) continue;
    const prev = metaById.get(id);
    if (!prev || toMs(event.ts) >= toMs(prev.ts)) metaById.set(id, event);
  }

  const groups = new Map();
  const groupFor = (rawQuestion) => {
    const normalized = normalizeQuestion(rawQuestion);
    const key = normalized || "(unknown question)";
    let group = groups.get(key);
    if (!group) {
      group = {
        question: clip(String(rawQuestion || "").trim(), 600) || "(unknown question)",
        normalizedQuestion: normalized,
        count: 0,
        downvotes: 0,
        lowConfidence: 0,
        noSource: 0,
        lastSeen: "",
        lastMs: 0,
        sampleReply: "",
        sourceIds: [],
        _sourceSeen: new Set(),
      };
      groups.set(key, group);
    }
    return group;
  };

  const touch = (group, ts) => {
    const ms = toMs(ts);
    if (ms && ms >= group.lastMs) {
      group.lastMs = ms;
      group.lastSeen = toIso(ts);
    }
  };

  for (const event of list) {
    const isFeedback = event.kind === "feedback";
    const linked =
      event.questionId && metaById.has(event.questionId) ? metaById.get(event.questionId) : null;
    const rawQuestion =
      (typeof event.question === "string" && event.question.trim()) ||
      (linked && typeof linked.question === "string" && linked.question) ||
      "";

    if (isFeedback) {
      if (String(event.value || "").toLowerCase() !== "down") continue;
      const group = groupFor(rawQuestion);
      group.downvotes += 1;
      touch(group, event.ts);
      if (!group.sampleReply && linked && linked.reply) group.sampleReply = clip(linked.reply, 2000);
      const ids = sourceIdsOf(event).concat(linked ? sourceIdsOf(linked) : []);
      for (const id of ids) {
        if (group._sourceSeen.size >= MAX_SOURCE_IDS) break;
        if (!group._sourceSeen.has(id)) {
          group._sourceSeen.add(id);
          group.sourceIds.push(id);
        }
      }
      continue;
    }

    if (!isQuestionEvent(event)) continue;

    const group = groupFor(rawQuestion);
    group.count += 1;
    touch(group, event.ts);

    const low = event.lowConfidence === true;
    const ids = sourceIdsOf(event);
    const noSource = ids.length === 0;
    if (low) group.lowConfidence += 1;
    if (noSource) group.noSource += 1;
    if (low || noSource) {
      const ms = toMs(event.ts);
      if (!group.sampleReply || ms >= group._replyMs || group._replyMs === undefined) {
        group.sampleReply = clip(event.reply || "", 2000);
        group._replyMs = ms;
        if (rawQuestion) group.question = clip(rawQuestion.trim(), 600);
      }
    }
    for (const id of ids) {
      if (group._sourceSeen.size >= MAX_SOURCE_IDS) break;
      if (!group._sourceSeen.has(id)) {
        group._sourceSeen.add(id);
        group.sourceIds.push(id);
      }
    }
  }

  const result = [];
  for (const group of groups.values()) {
    if (group.downvotes + group.lowConfidence + group.noSource === 0) continue;
    if (group.count === 0) group.count = group.downvotes; // feedback-only group
    const failureScore = group.downvotes * 3 + group.lowConfidence + group.noSource;
    result.push({
      question: group.question,
      normalizedQuestion: group.normalizedQuestion,
      count: group.count,
      downvotes: group.downvotes,
      lowConfidence: group.lowConfidence,
      noSource: group.noSource,
      failures: failureScore,
      lastSeen: group.lastSeen || "",
      sampleReply: group.sampleReply || "",
      sourceIds: group.sourceIds.slice(0, MAX_SOURCE_IDS),
    });
  }

  result.sort(
    (a, b) =>
      b.failures - a.failures ||
      b.count - a.count ||
      toMs(b.lastSeen) - toMs(a.lastSeen) ||
      a.question.localeCompare(b.question)
  );
  return result;
}

function recordFeedback(feedback = {}) {
  const value = String(feedback.value || "").trim().toLowerCase();
  if (value !== "up" && value !== "down") return null;

  const event = {
    kind: "feedback",
    value,
    questionId: clip(feedback.questionId || newQuestionId(), 200),
  };
  if (feedback.question != null) event.question = clip(feedback.question, 2000);
  if (feedback.reply != null) event.reply = clip(feedback.reply, 8000);
  if (Array.isArray(feedback.sourceIds)) {
    event.sourceIds = feedback.sourceIds
      .filter((id) => typeof id === "string" && id.trim())
      .slice(0, MAX_SOURCE_IDS)
      .map((id) => clip(id, 300));
  }
  return logEvent(event);
}

module.exports = {
  logEvent,
  readEvents,
  summarizeFailures,
  recordFeedback,
  normalizeQuestion,
  trafficDir,
  trafficFile,
};
