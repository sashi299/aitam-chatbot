// Structured suggestions + clarification options shared by the backend
// (knowledge.js, pipeline.js, chat.js) and mirrored by public/widget.js.
//
// Shape (required by the widget contract):
//   { label, value, kind, intentId, context, targetCategory }
//
// kind is one of:
//   "clarification-answer"  -> answers the pending clarification; combine
//                              with intentId/context instead of starting over
//   "contextual-followup"   -> genuinely refers back to prior turn/context
//   "new-topic"             -> standalone query; replaces active intent
//
// Backward compatibility: plain strings are accepted everywhere and become
// new-topic suggestions (or clarification-answer buttons inside clarify).

const KINDS = new Set(["clarification-answer", "contextual-followup", "new-topic"]);

function cleanText(v, max = 240) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanContext(v) {
  if (v == null || v === "") return null;
  if (typeof v === "string") return cleanText(v, 400) || null;
  if (typeof v === "object") {
    try {
      const s = JSON.stringify(v);
      return s.length <= 600 ? v : null;
    } catch (_) {
      return null;
    }
  }
  return null;
}

function suggestion(item, defaults = {}) {
  const d = defaults || {};
  let label = "";
  let value = "";
  let src = {};
  if (typeof item === "string") {
    label = value = item;
  } else if (item && typeof item === "object") {
    src = item;
    label = item.label || item.text || item.title || item.value || item.question || "";
    value = item.value || item.question || item.label || item.text || item.title || "";
  }
  label = cleanText(label, 160);
  value = cleanText(value, 400);
  if (!label && !value) return null;
  if (!label) label = value;
  if (!value) value = label;
  const kindRaw = src.kind || d.kind || "new-topic";
  const kind = KINDS.has(kindRaw) ? kindRaw : d.kind && KINDS.has(d.kind) ? d.kind : "new-topic";
  const intentId = cleanText(src.intentId || d.intentId || "", 80);
  const context = cleanContext(src.context != null ? src.context : d.context != null ? d.context : null);
  const targetCategory = cleanText(src.targetCategory || d.targetCategory || "", 60);
  return { label, value, kind, intentId, context, targetCategory };
}

function list(items, defaults = {}, limit = 4) {
  if (!items) return [];
  const arr = Array.isArray(items) ? items : [items];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const s = suggestion(item, defaults);
    if (!s) continue;
    const key = `${s.value.toLowerCase()}|${s.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

function clarify(raw, defaults = {}) {
  if (!raw) return null;
  const d = defaults || {};
  let question = "";
  let buttonsRaw = [];
  let extra = {};
  if (typeof raw === "string") {
    question = cleanText(raw, 400);
  } else if (typeof raw === "object") {
    question = cleanText(raw.question || raw.text || "", 400);
    buttonsRaw = Array.isArray(raw.buttons) ? raw.buttons : Array.isArray(raw.options) ? raw.options : [];
    extra = raw;
  }
  const defaultKind = "clarification-answer";
  const buttons = list(buttonsRaw, {
    kind: defaultKind,
    intentId: extra.intentId || d.intentId || "",
    context: extra.context != null ? extra.context : d.context != null ? d.context : null,
    targetCategory: extra.targetCategory || d.targetCategory || "",
  }, 8);
  // Inside a clarification every option answers the clarification even if a
  // caller supplied a plain string.
  for (const b of buttons) {
    if (!b.kind || b.kind === "new-topic") b.kind = defaultKind;
  }
  if (!question && !buttons.length) return null;
  const out = {
    question,
    buttons,
    kind: "clarification-answer",
    intentId: cleanText(extra.intentId || d.intentId || "", 80),
    context: cleanContext(extra.context != null ? extra.context : d.context != null ? d.context : null),
    targetCategory: cleanText(extra.targetCategory || d.targetCategory || "", 60),
  };
  return out;
}

module.exports = { suggestion, list, clarify, KINDS };
