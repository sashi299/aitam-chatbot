// Conversation state / turn analyzer shared by pipeline.js and chat.js.
//
// The API stays stateless (clients send the messages array), so the turn model
// is derived from the visible history plus the optional structured selection
// metadata sent by the widget:
//   selection = { label, value, kind, intentId, context, targetCategory }
//
// Rules:
//  - A standalone one-word/topic query ("R&D", "departments", "MBA",
//    "hostel", "fees", ...) ALWAYS replaces the active intent, even when the
//    previous turn was on another topic.
//  - Only genuine follow-ups ("Show more.", "Open page 2.", "Download that
//    PDF.", "What about this programme?", "Who is the HOD there?", "Show the
//    same branch.", "What are its fees?") inherit the previous user turn.
//  - Structured selections tell us exactly what the button meant:
//      clarification-answer -> answers the pending clarification (combine with
//                              the question that triggered it)
//      contextual-followup  -> refers to the previous turn
//      new-topic            -> standalone; previous context is discarded.
//  - Unknown/absent metadata falls back to the text heuristics (backward
//    compatible with plain string suggestions/buttons).

const crypto = require("crypto");
const S = require("./suggestions");

const KINDS = S.KINDS || new Set(["clarification-answer", "contextual-followup", "new-topic"]);

// One-word / short topic queries that must never inherit previous context.
const STANDALONE_RE =
  /^(?:r\s*&\s*d|r\s+and\s+d|rnd|research|research\s+and\s+development|departments?|dept|hods?|faculty|staff|placements?|hostel|fees?|fee\s+structure|transport|admissions?|library|syllabus|syllabi|timetable|time\s*table|mba|mca|bba|bca|b\.?\s*tech|m\.?\s*tech|diploma|programmes?|programs?|courses?|branches?|cse|ece|eee|mech|civil|it|csm|csd|csc|bsh|contact|contacts|leadership|principal|director|chairman|secretary|results?|exams?|scholarships?|canteen|cafeteria)\s*[.!?]*$/i;

// Phrases that genuinely refer back to the previous turn.
const FOLLOWUP_PATTERNS = [
  /^(?:show\s+more|more(?:\s+(?:details?|info|information|papers?|results?))?|tell\s+me\s+more|details?|explain(?:\s+more)?|why(?:\s+so)?|how(?:\s+so)?)\s*[.!?]*$/i,
  /^(?:(?:show|open|chupinchu|inka|next|previous|prev)\s+)?(?:page\s*\d+|\d+\s*(?:st|nd|rd|th)?\s*page)\s*[.!?]*$/i,
  /^(?:next|previous|prev)\s+page\s*[.!?]*$/i,
  /^(?:(?:show|open|download|send|get|chupinchu|ivvu)\s+)?(?:that|this|the|same)?\s*(?:pdf|document|file)\s*[.!?]*$/i,
  /^download(?:\s+(?:that|this|it))?(?:\s+pdf)?\s*[.!?]*$/i,
  /^(?:what\s+about|how\s+about)\s+(?:this|that)\s+(?:programme|program|course|branch|department)\s*[.!?]*$/i,
  /^(?:what\s+about|how\s+about)\s+(?:it|that|this|them)\s*[.!?]*$/i,
  /^(?:who\s+is|who's)\s+(?:the\s+)?(?:hod|head(?:\s+of\s+(?:the\s+)?department)?)(?:\s+(?:there|of\s+(?:it|that|this|that\s+department)))?\s*[.!?]*$/i,
  /^(?:show\s+)?(?:the\s+)?same\s+(?:branch|department|programme|program|course)(?:\s+(?:details?|faculty|hod|fees?))?\s*[.!?]*$/i,
  /^(?:what\s+(?:are|is)\s+)?(?:its|their|this\s+programme'?s?|that\s+programme'?s?)\s+(?:fees?|fee\s+structure|seats?|intake|duration|eligibility|syllabus|placements?|hostel|hod|faculty)\s*[.!?]*$/i,
  /^(?:list\s+)?(?:subjects?|areas?\s+of\s+interest)(?:\s+list)?\s*[.!?]*$/i,
  /^(?:question\s+)?papers?(?:\s+list)?\s*[.!?]*$/i,
  /^(?:what\s+(?:are|is)\s+)?(?:the\s+)?(?:fees?|seat\s+intake|intake|duration|eligibility|syllabus|placements?)\s+(?:of|for)\s+(?:it|that|this|that\s+programme|this\s+programme|the\s+same\s+programme)\s*[.!?]*$/i,
];

// Bare agreement words only count as follow-ups when the assistant just asked
// a question (typically a clarification).
const AFFIRM_RE = /^(?:yes|yeah|yep|no|nope|ok|okay|sure)\s*[.!?]*$/i;

// When the assistant just asked a question (a pending clarification), a short
// reply from the user answers it and inherits the previous user turn. This
// covers text-only clarification answers (no selection metadata), e.g.
// "Which branch?" → "CSE 3-2". Long or question-worded replies start a new
// topic instead.
function isAnsweringClarification(text, prevAssistant = "") {
  const pa = String(prevAssistant || "").trim();
  if (!pa || !/\?\s*$/.test(pa)) return false;
  const t = String(text || "").trim();
  if (!t) return false;
  if (t.length > 60) return false;
  if (/\b(what|who|where|when|why|how|tell me|show me|list|explain)\b/i.test(t)) return false;
  return true;
}

function isStandaloneQuery(text) {
  return STANDALONE_RE.test(String(text || "").replace(/\s+/g, " ").trim());
}

function isFollowUpText(text, prevAssistant = "") {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return false;
  if (AFFIRM_RE.test(t)) {
    const pa = String(prevAssistant || "").trim();
    return /\?\s*$/.test(pa) || /\b(which|what|do you|did you|would you|should i|want)\b/i.test(pa);
  }
  return FOLLOWUP_PATTERNS.some((re) => re.test(t));
}

function cleanSelection(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kindRaw = String(raw.kind || "");
  const kind = KINDS.has(kindRaw) ? kindRaw : "";
  const label = String(raw.label || raw.text || raw.title || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  const value = String(raw.value || raw.question || raw.label || raw.text || raw.title || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
  if (!label && !value) return null;
  let context = raw.context;
  if (context && typeof context === "object") {
    try {
      context = JSON.stringify(context).length <= 600 ? context : null;
    } catch (_) {
      context = null;
    }
  } else if (context != null) {
    context = String(context).replace(/\s+/g, " ").trim().slice(0, 400) || null;
  } else {
    context = null;
  }
  return {
    label: label || value,
    value: value || label,
    kind,
    intentId: String(raw.intentId || "").slice(0, 80),
    context,
    targetCategory: String(raw.targetCategory || "").slice(0, 60),
  };
}

/**
 * Derive the effective turn from visible history + optional selection.
 * Returns:
 *   text, prevUser, lastAssistant, turnKind, queryText, pendingIntent, context, selection
 * turnKind: "new-topic" | "followup" | "clarification-answer" | "contextual-followup"
 */
function analyzeTurn({ messages = [], selection = null } = {}) {
  const sel = cleanSelection(selection);
  const list = Array.isArray(messages) ? messages : [];
  const users = list
    .filter((m) => m && m.role === "user")
    .map((m) => String(m.content || "").trim())
    .filter(Boolean);
  const text = users.length ? users[users.length - 1] : "";
  const prevUser = users.length > 1 ? users[users.length - 2] : "";
  let lastAssistant = "";
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m && m.role === "assistant" && String(m.content || "").trim()) {
      lastAssistant = String(m.content || "").trim();
      break;
    }
  }

  let turnKind = "new-topic";
  let queryText = text;
  let pendingIntent = "";
  let context = null;

  const appendUnique = (parts, value) => {
    const v = String(value || "").trim();
    if (!v) return;
    const joined = parts.join(" ").toLowerCase();
    if (v.length >= 160) return; // never fold whole assistant paragraphs in
    if (joined.includes(v.toLowerCase())) return;
    parts.push(v);
  };

  if (sel) {
    pendingIntent = sel.intentId || "";
    context = sel.context;
    if (sel.kind === "clarification-answer") {
      turnKind = "clarification-answer";
      const parts = [text];
      if (prevUser && !isStandaloneQuery(prevUser)) appendUnique(parts, prevUser);
      if (typeof sel.context === "string" && sel.context) appendUnique(parts, sel.context);
      // A clarify button whose value is already self-contained (e.g. "CSE
      // 2-1 papers") still works when combined with the trigger question.
      queryText = parts.join(" ").replace(/\s+/g, " ").trim();
    } else if (sel.kind === "contextual-followup") {
      turnKind = "contextual-followup";
      const parts = [text];
      if (prevUser) appendUnique(parts, prevUser);
      queryText = parts.join(" ").replace(/\s+/g, " ").trim();
    } else if (sel.kind === "new-topic") {
      turnKind = "new-topic";
      queryText = text;
    } else {
      // Unknown kind: fall back to text heuristics.
      if (prevUser && !isStandaloneQuery(text) && isFollowUpText(text, lastAssistant)) {
        turnKind = "followup";
        queryText = `${text} ${prevUser}`.trim();
      }
    }
  } else if (prevUser) {
    if (isStandaloneQuery(text)) {
      turnKind = "new-topic";
      queryText = text;
    } else if (isFollowUpText(text, lastAssistant) || isAnsweringClarification(text, lastAssistant)) {
      turnKind = "followup";
      queryText = `${text} ${prevUser}`.trim();
    } else {
      turnKind = "new-topic";
      queryText = text;
    }
  }

  return {
    text,
    prevUser,
    lastAssistant,
    turnKind,
    queryText: queryText || text,
    pendingIntent,
    context,
    selection: sel,
  };
}

/**
 * Fingerprint of everything outside the current normalized query that can
 * change the answer: previous user turn, previous assistant message, the
 * structured selection and any extra context supplied by the caller.
 */
function contextFingerprint({ messages = [], selection = null, extraContext = "" } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const users = list.filter((m) => m && m.role === "user").map((m) => String(m.content || ""));
  const prevUser = users.length > 1 ? users[users.length - 2] : "";
  let lastAssistant = "";
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m && m.role === "assistant" && String(m.content || "").trim()) {
      lastAssistant = String(m.content || "").trim().slice(0, 240);
      break;
    }
  }
  const sel = cleanSelection(selection);
  const selKey = sel
    ? [sel.kind, sel.intentId, sel.value, typeof sel.context === "object" ? JSON.stringify(sel.context) : sel.context || ""].join("~")
    : "";
  const raw = [prevUser.slice(0, 500), lastAssistant, selKey, String(extraContext || "").slice(0, 2000)].join("|");
  return crypto.createHash("sha1").update(raw).digest("hex").slice(0, 16);
}

module.exports = {
  STANDALONE_RE,
  FOLLOWUP_PATTERNS,
  isStandaloneQuery,
  isFollowUpText,
  cleanSelection,
  analyzeTurn,
  contextFingerprint,
};
