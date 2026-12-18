/*
  AITAM Assistant — dependency-free embeddable chat widget (Shadow DOM).

  <script src="/widget.js"
          data-api="/.netlify/functions/chat"
          data-title="AITAM Assistant"
          data-accent="#0b5cab"
          data-position="right" defer></script>

  Public API: window.AITAMChat = { open, close, toggle, send }
*/
(function () {
  "use strict";

  if (typeof window === "undefined" || window.AITAMChat) return;

  var script = document.currentScript;
  if (!script) {
    var scripts = document.querySelectorAll('script[src*="widget.js"], script[data-api]');
    script = scripts[scripts.length - 1] || null;
  }

  var DEFAULT_ACCENT = "#0b5cab";
  var API = ((script && script.getAttribute("data-api")) || "/.netlify/functions/chat").trim();
  var TITLE = ((script && script.getAttribute("data-title")) || "AITAM Assistant").trim().slice(0, 80);
  var POSITION = script && script.getAttribute("data-position") === "left" ? "left" : "right";
  var THEME = normalizeAccent(script && script.getAttribute("data-accent"));
  var FEEDBACK_URL = deriveFeedbackUrl(API);
  var MAX_HISTORY = 8;
  var STARTERS = [
    "What courses does AITAM offer?",
    "Hostel fees and facilities",
    "Previous question papers for CSE"
  ];

  var CSS = [
    ":host{--aitam-accent:" + DEFAULT_ACCENT + ";--aitam-on-accent:#ffffff;--aitam-focus:#f2b134}",
    "*,*::before,*::after{box-sizing:border-box}",
    "[hidden]{display:none!important}",
    '.root{font-family:"Hind Guntur","Noto Sans Telugu","Gautami",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;',
    "font-size:15px;line-height:1.5;color:#15273a;text-align:left;-webkit-text-size-adjust:100%}",
    ".sr-only{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}",
    ".launcher{position:fixed;bottom:calc(16px + env(safe-area-inset-bottom,0px));right:calc(16px + env(safe-area-inset-right,0px));",
    "display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:52px;min-width:52px;padding:0 18px;",
    "border:0;border-radius:999px;background:var(--aitam-accent);color:var(--aitam-on-accent);font:inherit;font-weight:700;font-size:15px;",
    "cursor:pointer;pointer-events:auto;box-shadow:0 10px 28px rgba(9,26,45,.3)}",
    ".launcher svg{width:22px;height:22px;flex:none}",
    ".root.pos-left .launcher{left:calc(16px + env(safe-area-inset-left,0px));right:auto}",
    ".panel{position:fixed;bottom:calc(84px + env(safe-area-inset-bottom,0px));right:calc(12px + env(safe-area-inset-right,0px));",
    "width:min(380px,100vw);height:min(640px,100vh);height:min(640px,100dvh);max-height:calc(100dvh - 100px);",
    "display:flex;flex-direction:column;background:#ffffff;border:1px solid #d9e2ec;border-radius:16px;overflow:hidden;",
    "box-shadow:0 24px 60px rgba(9,26,45,.3);pointer-events:auto;overscroll-behavior:contain}",
    ".root.pos-left .panel{left:calc(12px + env(safe-area-inset-left,0px));right:auto}",
    ".head{flex:0 0 auto;display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:12px 14px;",
    "background:var(--aitam-accent);color:var(--aitam-on-accent)}",
    ".head-text{min-width:0}",
    ".title{margin:0;font-size:16px;line-height:1.25;font-weight:700;overflow-wrap:anywhere}",
    ".subtitle{margin:2px 0 0;font-size:12px;line-height:1.35;opacity:.86;overflow-wrap:anywhere}",
    ".close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;margin:-4px -4px 0 0;",
    "border:0;border-radius:10px;background:transparent;color:inherit;cursor:pointer}",
    ".close svg{width:20px;height:20px}",
    ".log{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;padding:14px 12px;",
    "background:#eef3f8;display:flex;flex-direction:column;gap:10px}",
    ".log:focus-visible{outline:3px solid var(--aitam-focus);outline-offset:-3px}",
    ".msg{max-width:88%;padding:9px 12px;border-radius:14px;font-size:14px;line-height:1.55;overflow-wrap:anywhere}",
    ".msg.bot{align-self:flex-start;background:#ffffff;border:1px solid #d9e2ec;border-bottom-left-radius:5px;color:#15273a}",
    ".msg.user{align-self:flex-end;background:var(--aitam-accent);color:var(--aitam-on-accent);border-bottom-right-radius:5px}",
    ".body{min-width:0;overflow-wrap:anywhere}",
    ".ln{white-space:pre-wrap}",
    ".ln.blank{height:6px}",
    ".body ul{margin:6px 0 2px;padding-left:20px}",
    ".body li+li{margin-top:2px}",
    ".body a{color:var(--aitam-accent);text-decoration:underline}",
    ".msg.user .body a{color:inherit}",
    ".body strong{font-weight:700}",
    ".typing{display:inline-flex;align-items:center;gap:5px;padding:3px 0}",
    ".typing i{width:7px;height:7px;border-radius:50%;background:#7a8ca0;animation:aitam-bounce 1s infinite ease-in-out}",
    ".typing i:nth-child(2){animation-delay:.15s}",
    ".typing i:nth-child(3){animation-delay:.3s}",
    "@keyframes aitam-bounce{0%,80%,100%{opacity:.3;transform:translateY(0)}40%{opacity:1;transform:translateY(-2px)}}",
    ".sources{display:flex;flex-direction:column;gap:6px;margin-top:8px;padding-top:8px;border-top:1px solid #e6ecf2}",
    ".src{display:block;max-width:100%;padding:6px 9px;border:1px solid #dbe3ec;border-radius:9px;background:#f8fafc;",
    "color:var(--aitam-accent);text-decoration:none;font-size:12.5px;line-height:1.35;overflow-wrap:anywhere}",
    ".src-label{font-weight:700}",
    ".chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;max-width:100%}",
    ".chips.starters{margin-top:0;align-self:stretch}",
    ".chip{max-width:100%;border:1px solid var(--aitam-accent);border-radius:999px;background:#ffffff;color:var(--aitam-accent);",
    "padding:7px 11px;font:inherit;font-size:12.5px;line-height:1.35;text-align:left;cursor:pointer;overflow-wrap:anywhere}",
    ".clarify{margin-top:8px;padding-top:8px;border-top:1px solid #e6ecf2}",
    ".clarify-q{margin:0 0 6px;font-size:13px;font-weight:700;overflow-wrap:anywhere}",
    ".clarify-btns{display:flex;flex-wrap:wrap;gap:6px}",
    ".foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:7px;padding-top:5px;",
    "border-top:1px dashed #e2e9f1;flex-wrap:wrap}",
    ".msg.user .foot{border-top:0}",
    ".ts{font-size:11px;color:#66788c;white-space:nowrap}",
    ".msg.user .ts{color:inherit;opacity:.78}",
    ".fb{display:inline-flex;align-items:center;gap:2px;flex-wrap:wrap}",
    ".fb-btn{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border:1px solid transparent;",
    "border-radius:8px;background:transparent;color:#5c7085;font-size:15px;line-height:1;cursor:pointer}",
    ".fb-btn[aria-pressed='true']{background:#e6f0fa;border-color:#c9dcee}",
    ".fb-btn:disabled{opacity:.55;cursor:default}",
    ".fb-thanks{font-size:11.5px;font-weight:700;color:#2f7a4f;margin-left:2px}",
    ".err-text{color:#8a2c22;font-weight:600;overflow-wrap:anywhere}",
    ".retry-row{margin-top:8px}",
    ".retry{border:1px solid #c45240;border-radius:8px;background:#ffffff;color:#8a2c22;padding:7px 12px;",
    "font:inherit;font-size:13px;font-weight:700;cursor:pointer}",
    ".composer{flex:0 0 auto;display:flex;align-items:flex-end;gap:8px;padding:10px;border-top:1px solid #d9e2ec;background:#ffffff}",
    ".input{flex:1 1 auto;min-width:0;min-height:44px;max-height:120px;resize:none;border:1px solid #cbd6e2;border-radius:12px;",
    "padding:11px 12px;font:inherit;font-size:15px;line-height:1.4;color:#15273a;background:#fbfdff;overflow-y:auto}",
    ".input:focus{border-color:var(--aitam-accent);outline:3px solid var(--aitam-focus);outline-offset:1px}",
    ".send{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:48px;height:48px;border:0;",
    "border-radius:12px;background:var(--aitam-accent);color:var(--aitam-on-accent);cursor:pointer}",
    ".send svg{width:20px;height:20px}",
    ".send:disabled{opacity:.45;cursor:not-allowed}",
    ".launcher:focus-visible,.close:focus-visible,.chip:focus-visible,.send:focus-visible,.src:focus-visible,",
    ".retry:focus-visible,.fb-btn:focus-visible{outline:3px solid var(--aitam-focus);outline-offset:2px}",
    "@media (max-width:420px){",
    ".panel{inset:0;width:100%;height:100vh;height:100dvh;max-height:none;border:0;border-radius:0}",
    ".head{padding-top:calc(10px + env(safe-area-inset-top,0px));padding-left:calc(14px + env(safe-area-inset-left,0px));",
    "padding-right:calc(12px + env(safe-area-inset-right,0px))}",
    ".log{padding-left:calc(12px + env(safe-area-inset-left,0px));padding-right:calc(12px + env(safe-area-inset-right,0px))}",
    ".composer{padding-bottom:calc(10px + env(safe-area-inset-bottom,0px));padding-left:calc(10px + env(safe-area-inset-left,0px));",
    "padding-right:calc(10px + env(safe-area-inset-right,0px))}",
    ".input{font-size:16px}",
    "}",
    ".paper-list{display:flex;flex-direction:column;gap:8px;margin-top:8px}",
    ".paper-card{border:1px solid #dbe3ec;border-radius:12px;padding:9px;background:#f8fafc;max-width:100%}",
    ".paper-title{font-weight:700;font-size:13.5px;overflow-wrap:anywhere}",
    ".paper-badge{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:999px;background:#e6f4ea;color:#1e7d32;font-size:10.5px;font-weight:700;vertical-align:2px}",
    ".paper-badge.alt{background:#fef3c7;color:#92400e}",
    ".paper-meta{font-size:12px;color:#52606d;margin-top:2px;overflow-wrap:anywhere}",
    ".paper-thumb-btn{display:block;width:100%;margin-top:8px;padding:0;border:1px solid #dbe3ec;border-radius:10px;overflow:hidden;background:#fff;cursor:pointer}",
    ".paper-thumb{display:block;width:100%;height:auto;max-height:260px;object-fit:cover;object-position:top}",
    ".paper-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}",
    ".paper-source{margin-top:6px;font-size:11px;color:#64748b;word-break:break-word}",
    ".paper-source-link{color:var(--aitam-accent);text-decoration:underline}",
    ".paper-card-hidden{display:none}",
    ".paper-more-wrap{display:flex;justify-content:center;margin-top:8px}",
    ".paper-more{padding:8px 16px;border-radius:999px;border:1px solid var(--aitam-accent);background:#fff;color:var(--aitam-accent);font:inherit;font-size:13px;cursor:pointer}",
    ".paper-more:disabled{opacity:.6;cursor:default}",
    ".paper-btn{display:inline-flex;align-items:center;justify-content:center;padding:7px 12px;border-radius:999px;border:1px solid var(--aitam-accent);background:#fff;color:var(--aitam-accent);font:inherit;font-size:12.5px;font-weight:600;text-decoration:none;cursor:pointer}",
    ".paper-btn.primary{background:var(--aitam-accent);color:#fff}",
    ".paper-viewer{position:absolute;inset:0;z-index:30;background:rgba(9,26,45,.94);display:flex;flex-direction:column;color:#fff}",
    ".pv-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 14px}",
    ".pv-title{font-weight:700;font-size:14px;overflow-wrap:anywhere}",
    ".pv-close{flex:none;width:40px;height:40px;border-radius:50%;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;font-size:20px;cursor:pointer}",
    ".pv-imgwrap{flex:1 1 auto;min-height:0;overflow:auto;display:flex;justify-content:center;padding:0 10px}",
    ".pv-img{max-width:100%;height:auto;align-self:flex-start;border-radius:6px;background:#fff}",
    ".pv-nav{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 14px;flex-wrap:wrap}",
    ".pv-count{font-size:12.5px;white-space:nowrap}",
    ".pv-btn{padding:8px 14px;border-radius:999px;border:1px solid rgba(255,255,255,.5);background:transparent;color:#fff;font:inherit;font-size:13px;font-weight:600;cursor:pointer;text-decoration:none}",
    ".pv-btn:disabled{opacity:.4;cursor:default}",
    ".pv-btn.primary{background:var(--aitam-accent);border-color:var(--aitam-accent);color:#fff}",
    "@media (prefers-reduced-motion:reduce){.typing i{animation:none;opacity:.65}}"
  ].join("");

  var TEMPLATE = [
    '<button type="button" class="launcher" data-aitam-chat-launcher aria-label="Open AITAM Assistant" aria-expanded="false" aria-controls="aitam-chat-panel" aria-haspopup="dialog">',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">',
    '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.5A8 8 0 1 1 21 12z"/></svg>',
    '<span class="launcher-label">Ask AITAM</span>',
    "</button>",
    '<section id="aitam-chat-panel" class="panel" role="dialog" aria-modal="true" aria-labelledby="aitam-chat-title" hidden>',
    '<header class="head">',
    '<div class="head-text"><h2 class="title" id="aitam-chat-title"></h2>',
    '<p class="subtitle">Admissions, fees, courses &amp; question papers</p></div>',
    '<button type="button" class="close" aria-label="Close chat">',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">',
    '<path d="M6 6l12 12M18 6L6 18"/></svg></button>',
    "</header>",
    '<div class="log" role="log" aria-live="polite" aria-relevant="additions text" aria-label="Conversation" tabindex="0"></div>',
    '<div class="composer">',
    '<label class="sr-only" for="aitam-chat-input">Message</label>',
    '<textarea id="aitam-chat-input" class="input" rows="1" maxlength="1000" placeholder="Ask about AITAM…" enterkeyhint="send" autocomplete="off"></textarea>',
    '<button type="button" class="send" aria-label="Send message" title="Send" disabled>',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">',
    '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg></button>',
    "</div>",
    "</section>"
  ].join("");

  var pending = false;
  var history = [];
  var returnFocus = null;
  var scrollLocked = false;
  var previousOverflow = "";
  var host = null;
  var shadow = null;
  var root = null;
  var launcher = null;
  var panel = null;
  var log = null;
  var input = null;
  var sendBtn = null;
  var closeBtn = null;
  var titleEl = null;

  function el(tag, className) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function normalizeAccent(raw) {
    var value = String(raw || "").trim();
    if (/^#[0-9a-f]{3}$/i.test(value)) {
      value = "#" + value[1] + value[1] + value[2] + value[2] + value[3] + value[3];
    }
    if (/^#[0-9a-f]{6}$/i.test(value)) {
      var r = parseInt(value.slice(1, 3), 16);
      var g = parseInt(value.slice(3, 5), 16);
      var b = parseInt(value.slice(5, 7), 16);
      var luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      return { accent: value, ink: luminance > 0.62 ? "#10202f" : "#ffffff" };
    }
    return { accent: DEFAULT_ACCENT, ink: "#ffffff" };
  }

  function deriveFeedbackUrl(url) {
    var value = String(url || "");
    if (/\/chat\/?$/.test(value)) return value.replace(/\/chat\/?$/, "/feedback");
    if (/\/chat(?=\/)/.test(value)) return value.replace(/\/chat(?=\/)/, "/feedback");
    return value.replace(/\/+$/, "") + "/feedback";
  }

  function hostName(url) {
    try { return new URL(url, window.location.href).hostname.replace(/^www\./i, ""); }
    catch (err) { return "Link"; }
  }

  function resolveHttpUrl(value) {
    var raw = String(value || "").trim();
    if (!raw) return "";
    try {
      var url = new URL(raw, window.location.href);
      if (url.protocol !== "http:" && url.protocol !== "https:") return "";
      return url.href;
    } catch (err) {
      return "";
    }
  }

  function formatTime(date) {
    try { return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
    catch (err) { return ""; }
  }

  function scrollToEnd() {
    var run = function () {
      try {
        log.scrollTop = log.scrollHeight;
      } catch (err) {}
    };
    if (window.requestAnimationFrame) window.requestAnimationFrame(run);
    else setTimeout(run, 0);
  }

  function updateComposer() {
    if (!sendBtn || !input) return;
    sendBtn.disabled = pending || !input.value.trim();
  }

  /* ---------- safe formatting: DOM nodes only, no untrusted innerHTML ---------- */

  function appendLinks(parent, text) {
    var re = /https?:\/\/[^\s<>"']+/gi;
    var last = 0;
    var match;
    while ((match = re.exec(text)) !== null) {
      if (match.index > last) parent.appendChild(document.createTextNode(text.slice(last, match.index)));
      var raw = match[0];
      var url = raw.replace(/[.,;:!?]+$/, "");
      while (/\)$/.test(url) && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) {
        url = url.slice(0, -1);
      }
      var trailing = raw.slice(url.length);
      var link = document.createElement("a");
      link.href = url;
      link.textContent = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      parent.appendChild(link);
      if (trailing) parent.appendChild(document.createTextNode(trailing));
      last = match.index + raw.length;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  function appendInline(parent, text) {
    var parts = String(text || "").split(/(\*\*[^*\n]+\*\*)/g);
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (!part) continue;
      if (/^\*\*[^*\n]+\*\*$/.test(part)) {
        var strong = document.createElement("strong");
        strong.textContent = part.slice(2, -2);
        parent.appendChild(strong);
      } else {
        appendLinks(parent, part);
      }
    }
  }

  function renderRich(parent, text) {
    var lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    var list = null;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
      if (bullet) {
        if (!list) {
          list = document.createElement("ul");
          parent.appendChild(list);
        }
        var li = document.createElement("li");
        appendInline(li, bullet[1]);
        list.appendChild(li);
        continue;
      }
      list = null;
      if (!line.trim()) {
        var gap = el("div", "ln blank");
        gap.setAttribute("aria-hidden", "true");
        parent.appendChild(gap);
        continue;
      }
      var row = el("div", "ln");
      appendInline(row, line);
      parent.appendChild(row);
    }
  }

  /* ---------- response normalization ---------- */

  function pickReply(data) {
    if (!data || typeof data !== "object") return "";
    var keys = ["reply", "message", "answer"];
    for (var i = 0; i < keys.length; i++) {
      var value = data[keys[i]];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return "";
  }

  function normalizeSources(raw) {
    if (!raw) return [];
    var list = Array.isArray(raw) ? raw : [raw];
    var out = [];
    for (var i = 0; i < list.length && out.length < 6; i++) {
      var item = list[i];
      if (typeof item === "string") {
        var direct = resolveHttpUrl(item);
        if (direct) {
          out.push({ id: direct, title: hostName(direct), url: direct });
        }
        continue;
      }
      if (!item || typeof item !== "object") continue;
      var url = resolveHttpUrl(item.url || item.href || item.link || item.sourceUrl);
      if (!url) continue;
      var title = String(item.title || item.label || item.name || hostName(url)).trim().slice(0, 120);
      out.push({
        id: String(item.id || item.sourceId || item.docId || url),
        title: title || hostName(url),
        url: url
      });
    }
    return out;
  }

  // Structured suggestions:
  //   { label, value, kind, intentId, context, targetCategory }
  // kind is "clarification-answer" | "contextual-followup" | "new-topic".
  // Legacy plain strings remain supported (kind stays empty so the backend's
  // text heuristics decide whether they are follow-ups).
  var SUGGESTION_KINDS = { "clarification-answer": 1, "contextual-followup": 1, "new-topic": 1 };

  function cleanMetaText(v, max) {
    return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
  }

  function cleanMetaContext(v) {
    if (v == null || v === "") return null;
    if (typeof v === "string") return cleanMetaText(v, 400) || null;
    if (typeof v === "object") {
      try {
        return JSON.stringify(v).length <= 600 ? v : null;
      } catch (err) {
        return null;
      }
    }
    return null;
  }

  function normalizeSuggestionItem(item, defaults) {
    var d = defaults || {};
    var label = "";
    var value = "";
    var src = {};
    if (typeof item === "string") {
      label = value = item;
    } else if (item && typeof item === "object") {
      src = item;
      label = item.label || item.text || item.title || item.value || item.question || "";
      value = item.value || item.question || item.label || item.text || item.title || "";
    } else {
      return null;
    }
    label = cleanMetaText(label, 160);
    value = cleanMetaText(value, 400);
    if (!label && !value) return null;
    if (!label) label = value;
    if (!value) value = label;
    var kindRaw = src.kind || d.kind || "";
    var kind = "";
    if (SUGGESTION_KINDS[kindRaw]) kind = kindRaw;
    else if (d.kind && SUGGESTION_KINDS[d.kind]) kind = d.kind;
    else if (typeof item !== "string") kind = "new-topic";
    return {
      label: label,
      value: value,
      kind: kind,
      intentId: cleanMetaText(src.intentId || d.intentId || "", 80),
      context: cleanMetaContext(src.context != null ? src.context : d.context),
      targetCategory: cleanMetaText(src.targetCategory || d.targetCategory || "", 60)
    };
  }

  function selectionFor(item) {
    if (!item || !item.kind) return null;
    return {
      label: item.label || item.value || "",
      value: item.value || item.label || "",
      kind: item.kind,
      intentId: item.intentId || "",
      context: item.context == null ? null : item.context,
      targetCategory: item.targetCategory || ""
    };
  }

  function normalizeSuggestions(raw) {
    if (!raw) return [];
    var list = Array.isArray(raw) ? raw : [raw];
    var out = [];
    for (var i = 0; i < list.length && out.length < 4; i++) {
      var s = normalizeSuggestionItem(list[i], null);
      if (!s) continue;
      var dup = false;
      for (var j = 0; j < out.length; j++) {
        if (out[j].value.toLowerCase() === s.value.toLowerCase() && out[j].kind === s.kind) {
          dup = true;
          break;
        }
      }
      if (!dup) out.push(s);
    }
    return out;
  }

  function normalizeClarify(raw) {
    if (!raw) return null;
    if (typeof raw === "string") {
      var q = raw.trim();
      return q ? { question: q, buttons: [], kind: "clarification-answer", intentId: "", context: null, targetCategory: "" } : null;
    }
    if (typeof raw !== "object") return null;
    var question = typeof raw.question === "string" ? raw.question.trim() : "";
    var meta = {
      kind: "clarification-answer",
      intentId: cleanMetaText(raw.intentId || "", 80),
      context: cleanMetaContext(raw.context),
      targetCategory: cleanMetaText(raw.targetCategory || "", 60)
    };
    var buttons = [];
    if (Array.isArray(raw.buttons)) {
      for (var i = 0; i < raw.buttons.length && buttons.length < 8; i++) {
        var option = normalizeSuggestionItem(raw.buttons[i], meta);
        if (!option) continue;
        // Every option inside a clarification answers that clarification.
        option.kind = "clarification-answer";
        if (!option.intentId) option.intentId = meta.intentId;
        if (!option.context) option.context = meta.context;
        if (!option.targetCategory) option.targetCategory = meta.targetCategory;
        buttons.push(option);
      }
    }
    if (!question && !buttons.length) return null;
    return {
      question: question,
      buttons: buttons,
      kind: "clarification-answer",
      intentId: meta.intentId,
      context: meta.context,
      targetCategory: meta.targetCategory
    };
  }

  /* ---------- message rendering ---------- */

  function addTimestamp(parent) {
    var now = new Date();
    var time = document.createElement("time");
    time.className = "ts";
    time.dateTime = now.toISOString();
    var label = formatTime(now);
    time.textContent = label;
    time.setAttribute("aria-label", "Sent at " + label);
    parent.appendChild(time);
  }

  function appendUserMessage(text) {
    var bubble = el("div", "msg user");
    var body = el("div", "body");
    renderRich(body, text);
    bubble.appendChild(body);
    var foot = el("div", "foot");
    addTimestamp(foot);
    bubble.appendChild(foot);
    log.appendChild(bubble);
    scrollToEnd();
    return bubble;
  }

  function renderSources(bubble, sources) {
    if (!sources.length) return;
    var wrap = el("div", "sources");
    wrap.setAttribute("aria-label", "Sources");
    for (var i = 0; i < sources.length; i++) {
      var source = sources[i];
      var link = document.createElement("a");
      link.className = "src";
      link.href = source.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      var label = el("span", "src-label");
      label.textContent = "Source: ";
      var title = el("span", "src-title");
      title.textContent = source.title;
      link.appendChild(label);
      link.appendChild(title);
      wrap.appendChild(link);
    }
    bubble.appendChild(wrap);
  }

  function renderSuggestions(bubble, suggestions) {
    if (!suggestions.length) return;
    var wrap = el("div", "chips");
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", "Suggested follow-ups");
    for (var i = 0; i < suggestions.length; i++) {
      (function (item) {
        var button = el("button", "chip");
        button.type = "button";
        button.textContent = item.label || item.value;
        button.addEventListener("click", function () {
          if (pending || button.disabled) return;
          // Disable ONLY the used button; siblings stay available.
          button.disabled = true;
          var sent = sendMessage(item.value, selectionFor(item));
          if (!sent) button.disabled = false;
        });
        wrap.appendChild(button);
      })(suggestions[i]);
    }
    bubble.appendChild(wrap);
  }

  function renderClarify(bubble, clarify, reply) {
    if (!clarify) return;
    var wrap = el("div", "clarify");
    var question = clarify.question;
    if (question && String(reply).indexOf(question) === -1) {
      var text = el("p", "clarify-q");
      renderRich(text, question);
      wrap.appendChild(text);
    }
    if (clarify.buttons.length) {
      var buttons = el("div", "clarify-btns");
      buttons.setAttribute("role", "group");
      buttons.setAttribute("aria-label", "Clarifying options");
      for (var i = 0; i < clarify.buttons.length; i++) {
        (function (option) {
          var button = el("button", "chip");
          button.type = "button";
          button.textContent = option.label;
          button.addEventListener("click", function () {
            if (pending || button.disabled) return;
            // Disable ONLY the used option; siblings remain clickable.
            button.disabled = true;
            var selection = selectionFor(option) || {
              label: option.label,
              value: option.value,
              kind: "clarification-answer",
              intentId: clarify.intentId || "",
              context: clarify.context == null ? null : clarify.context,
              targetCategory: clarify.targetCategory || ""
            };
            if (!sendMessage(option.value, selection)) button.disabled = false;
          });
          buttons.appendChild(button);
        })(clarify.buttons[i]);
      }
      wrap.appendChild(buttons);
    }
    if (wrap.childNodes.length) bubble.appendChild(wrap);
  }

  function renderFeedback(bubble, context) {
    var foot = el("div", "foot");
    addTimestamp(foot);

    var group = el("div", "fb");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Was this answer helpful?");

    var up = el("button", "fb-btn");
    up.type = "button";
    up.setAttribute("aria-label", "Helpful");
    up.setAttribute("title", "Helpful");
    up.setAttribute("aria-pressed", "false");
    up.textContent = "\uD83D\uDC4D";

    var down = el("button", "fb-btn");
    down.type = "button";
    down.setAttribute("aria-label", "Not helpful");
    down.setAttribute("title", "Not helpful");
    down.setAttribute("aria-pressed", "false");
    down.textContent = "\uD83D\uDC4E";

    up.addEventListener("click", function () { vote(context, "up", group, up, down); });
    down.addEventListener("click", function () { vote(context, "down", group, down, up); });

    group.appendChild(up);
    group.appendChild(down);
    foot.appendChild(group);
    bubble.appendChild(foot);
  }

  function vote(context, value, group, chosen, other) {
    if (group.getAttribute("data-voted") === "1") return;
    group.setAttribute("data-voted", "1");
    chosen.setAttribute("aria-pressed", "true");
    other.setAttribute("aria-pressed", "false");
    chosen.disabled = true;
    other.disabled = true;

    var thanks = el("span", "fb-thanks");
    thanks.setAttribute("role", "status");
    thanks.textContent = "Thanks!";
    group.appendChild(thanks);

    var payload = {
      questionId: context.questionId || null,
      value: value,
      question: context.question || "",
      reply: context.reply || "",
      sourceIds: (context.sources || []).map(function (source) { return source.id; }).filter(Boolean)
    };

    try {
      fetch(FEEDBACK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        keepalive: true
      }).catch(function () {});
    } catch (err) {}
  }

  var lastPapers = [];
  var shownPapers = [];
  var viewerState = null;

  function normalizePapers(raw) {
    if (!Array.isArray(raw)) return [];
    // Keep every paper the API returned (backend caps broad listings at 60);
    // renderPapers reveals them six at a time behind "Show more papers".
    // Slicing to 6 here would silently hide the rest of a broad listing.
    return raw
      .filter(function (p) {
        return p && (p.assetPdfUrl || p.downloadUrl || p.sourceUrl) && (p.subjectName || p.title);
      })
      .slice(0, 60);
  }

  function renderPapers(bubble, papers) {
    var list = (papers || []).filter(function (p) {
      return p.matchType !== "catalog";
    });
    shownPapers = list;
    if (!list.length) return;
    var wrap = el("div", "paper-list");
    var initial = 6;
    var step = 6;
    var visible = Math.min(initial, list.length);
    var cards = [];
    list.forEach(function (p, idx) {
      var card = el("div", "paper-card");
      if (idx >= initial) card.classList.add("paper-card-hidden");
      cards.push(card);
      var title = el("div", "paper-title");
      title.textContent =
        (p.subjectName || p.title) + (p.subjectCode ? " (" + p.subjectCode + ")" : "");
      var badge = el("span", "paper-badge" + (p.matchType === "alternative" ? " alt" : ""));
      var scope = p.scope || (p.matchType === "alternative" ? "alternative" : "exact");
      badge.textContent =
        scope === "alternative"
          ? "Alternative"
          : scope === "common"
            ? "Common to all branches"
            : scope === "multi"
              ? "Shared: " + (p.branch || "")
              : "Exact branch";
      title.appendChild(badge);
      card.appendChild(title);
      var metaParts = [];
      if (p.branch) metaParts.push(p.branch === "ALL" ? "ALL branches" : p.branch);
      if (p.studentYear || p.semester)
        metaParts.push([p.studentYear, p.semester].filter(Boolean).join("-"));
      if (p.regulation) metaParts.push(p.regulation);
      if (p.academicYear) metaParts.push(p.academicYear);
      if (p.examDate) metaParts.push(p.examDate);
      if (p.examType) metaParts.push(p.examType);
      if (metaParts.length) {
        var meta = el("div", "paper-meta");
        meta.textContent = metaParts.join(" \u2022 ");
        card.appendChild(meta);
      }
      var pg0 = p.pages && p.pages[0];
      if (pg0 && (pg0.thumbUrl || pg0.imageUrl)) {
        var thumbBtn = el("button", "paper-thumb-btn");
        thumbBtn.type = "button";
        thumbBtn.setAttribute("aria-label", "Preview " + (p.subjectName || "question paper"));
        var img = el("img", "paper-thumb");
        img.loading = "lazy";
        img.src = pg0.thumbUrl || pg0.imageUrl;
        img.alt = (p.subjectName || "Question paper") + " first page";
        thumbBtn.appendChild(img);
        thumbBtn.addEventListener("click", function () {
          openPaperViewer(idx, 0);
        });
        card.appendChild(thumbBtn);
      }
      var actions = el("div", "paper-actions");
      if (p.pages && p.pages.length > 1) {
        var pv = el("button", "paper-btn");
        pv.type = "button";
        pv.textContent = "Preview pages (" + p.pages.length + ")";
        pv.addEventListener("click", function () {
          openPaperViewer(idx, 0);
        });
        actions.appendChild(pv);
      }
      var a = el("a", "paper-btn primary");
      a.href = p.assetPdfUrl || p.downloadUrl || p.sourceUrl;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = "Open PDF";
      actions.appendChild(a);
      card.appendChild(actions);
      // Official college/examination provenance, kept strictly separate from
      // the asset host used for the PDF download above.
      var official = p.officialSourcePageUrl || (/github\.io|githubusercontent\.com/i.test(p.sourcePageUrl || "") ? "" : p.sourcePageUrl);
      if (official) {
        var src = el("div", "paper-source");
        var srcLink = el("a", "paper-source-link");
        srcLink.href = official;
        srcLink.target = "_blank";
        srcLink.rel = "noopener noreferrer";
        srcLink.textContent = "AITAM source";
        src.appendChild(document.createTextNode("Official: "));
        src.appendChild(srcLink);
        card.appendChild(src);
      }
      wrap.appendChild(card);
    });
    bubble.appendChild(wrap);

    if (list.length > initial) {
      var moreWrap = el("div", "paper-more-wrap");
      var more = el("button", "paper-more");
      more.type = "button";
      var refreshLabel = function () {
        var remaining = list.length - visible;
        more.textContent = remaining > 0 ? "Show more papers (" + remaining + " more)" : "All papers shown";
        more.disabled = remaining <= 0;
      };
      more.addEventListener("click", function () {
        var next = Math.min(visible + step, list.length);
        for (var i = visible; i < next; i++) cards[i].classList.remove("paper-card-hidden");
        visible = next;
        refreshLabel();
      });
      refreshLabel();
      moreWrap.appendChild(more);
      bubble.appendChild(moreWrap);
    }
  }

  function closePaperViewer() {
    if (viewerState && viewerState.ov) viewerState.ov.remove();
    viewerState = null;
  }

  function openPaperViewer(paperIdx, pageIdx) {
    var p = shownPapers[paperIdx];
    if (!p) return;
    var pages = (p.pages || []).filter(function (x) {
      return x && (x.imageUrl || x.thumbUrl);
    });
    if (!pages.length) return;
    closePaperViewer();
    var host = log.parentNode || document.body;
    var ov = el("div", "paper-viewer");
    ov.setAttribute("role", "dialog");
    ov.setAttribute("aria-label", "Question paper preview");
    var head = el("div", "pv-head");
    var title = el("div", "pv-title");
    title.textContent =
      (p.subjectName || "Question paper") + (p.subjectCode ? " (" + p.subjectCode + ")" : "");
    head.appendChild(title);
    var closeBtn = el("button", "pv-close");
    closeBtn.type = "button";
    closeBtn.textContent = "\u00D7";
    closeBtn.setAttribute("aria-label", "Close preview");
    closeBtn.addEventListener("click", closePaperViewer);
    head.appendChild(closeBtn);
    var imgWrap = el("div", "pv-imgwrap");
    var img = el("img", "pv-img");
    img.alt = (p.subjectName || "Question paper") + " page image";
    imgWrap.appendChild(img);
    var nav = el("div", "pv-nav");
    var prev = el("button", "pv-btn");
    prev.type = "button";
    prev.textContent = "\u2190 Prev";
    var counter = el("div", "pv-count");
    var next = el("button", "pv-btn");
    next.type = "button";
    next.textContent = "Next \u2192";
    var pdf = el("a", "pv-btn primary");
    pdf.href = p.assetPdfUrl || p.downloadUrl || p.sourceUrl;
    pdf.target = "_blank";
    pdf.rel = "noopener noreferrer";
    pdf.textContent = "Open PDF";
    nav.appendChild(prev);
    nav.appendChild(counter);
    nav.appendChild(next);
    nav.appendChild(pdf);
    ov.appendChild(head);
    ov.appendChild(imgWrap);
    ov.appendChild(nav);
    ov.addEventListener("click", function (ev) {
      if (ev.target === ov) closePaperViewer();
    });
    host.appendChild(ov);
    viewerState = {
      ov: ov,
      pages: pages,
      idx: Math.max(0, Math.min(pageIdx || 0, pages.length - 1)),
      img: img,
      counter: counter,
      prev: prev,
      next: next,
    };
    prev.addEventListener("click", function () {
      showViewerPage(viewerState.idx - 1);
    });
    next.addEventListener("click", function () {
      showViewerPage(viewerState.idx + 1);
    });
    showViewerPage(viewerState.idx);
  }

  function showViewerPage(i) {
    if (!viewerState) return;
    var pages = viewerState.pages;
    viewerState.idx = Math.max(0, Math.min(i, pages.length - 1));
    var pg = pages[viewerState.idx];
    viewerState.img.src = pg.imageUrl || pg.thumbUrl;
    viewerState.counter.textContent = "Page " + (viewerState.idx + 1) + " / " + pages.length;
    viewerState.prev.disabled = viewerState.idx <= 0;
    viewerState.next.disabled = viewerState.idx >= pages.length - 1;
  }

  function appendBotNote(text) {
    var b = el("div", "msg bot");
    var bd = el("div", "body");
    bd.textContent = text;
    b.appendChild(bd);
    log.appendChild(b);
    scrollToEnd();
  }

  // "Page 2 open chey" / "PDF download ivvu" after papers were shown:
  // act on the last paper set locally instead of a fresh server search.
  function handleLocalPaperAction(text) {
    if (!shownPapers.length) return false;
    var first = shownPapers[0];
    var pages = (first.pages || []).filter(function (x) {
      return x && (x.imageUrl || x.thumbUrl);
    });
    // Natural phrasings anywhere in the message: "show page 2",
    // "inka 2nd page open chey", "2nd page chupinchu", "next page".
    var m =
      String(text).match(/\bpage\s*(\d+)\b/i) ||
      String(text).match(/\b(\d+)\s*(?:st|nd|rd|th)?\s*page\b/i);
    if (m && pages.length) {
      var n = parseInt(m[1], 10);
      var idx = Math.max(0, Math.min((isNaN(n) ? 1 : n) - 1, pages.length - 1));
      openPaperViewer(0, idx);
      appendBotNote(
        "Opening " +
          (first.subjectName || "paper") +
          " \u2014 page " +
          (idx + 1) +
          " of " +
          pages.length +
          ".",
      );
      return true;
    }
    if (/\bnext\s*page\b/i.test(String(text)) && pages.length) {
      var nextIdx = viewerState ? Math.min(viewerState.idx + 1, pages.length - 1) : Math.min(1, pages.length - 1);
      openPaperViewer(0, nextIdx);
      appendBotNote(
        "Opening " + (first.subjectName || "paper") + " \u2014 page " + (nextIdx + 1) + " of " + pages.length + ".",
      );
      return true;
    }
    if (
      /\b(pdf|download)\b/i.test(text) &&
      /\b(ivvu|download|open|kavali|chey|send)\b/i.test(text)
    ) {
      var url = first.downloadUrl || first.sourceUrl;
      if (url) {
        window.open(url, "_blank", "noopener");
        appendBotNote("Opened the PDF for " + (first.subjectName || "the paper") + ".");
        return true;
      }
    }
    return false;
  }

  function renderAssistant(bubble, data, userText, messages, selection) {
    var reply = pickReply(data);
    var clarify = normalizeClarify(data && data.clarify);
    var sources = normalizeSources(data && (data.sources || data.citations));
    var suggestions = normalizeSuggestions(data && data.suggestions);
    lastPapers = normalizePapers(data && data.papers);

    if (!reply && clarify && clarify.question) reply = clarify.question;
    if (!reply && sources.length) reply = "Here are some sources that may help:";

    if (!reply) {
      finishError(bubble, messages || [], userText, "I didn't get an answer that time. Please try again.", selection);
      return;
    }

    bubble.className = "msg bot";
    bubble.textContent = "";

    var body = el("div", "body");
    renderRich(body, reply);
    bubble.appendChild(body);
    renderSources(bubble, sources);
    renderPapers(bubble, lastPapers);
    renderClarify(bubble, clarify, reply);
    renderSuggestions(bubble, suggestions);

    var meta = data && data.meta && typeof data.meta === "object" ? data.meta : {};
    renderFeedback(bubble, {
      questionId: meta.questionId || (data && data.questionId) || null,
      question: userText,
      reply: reply,
      sources: sources
    });

    history.push({ role: "assistant", content: reply });
    pending = false;
    updateComposer();
    log.removeAttribute("aria-busy");
    scrollToEnd();
  }

  function typingIndicator() {
    var wrap = el("span", "typing");
    wrap.setAttribute("aria-hidden", "true");
    for (var i = 0; i < 3; i++) wrap.appendChild(document.createElement("i"));
    return wrap;
  }

  function finishError(bubble, messages, userText, message, selection) {
    pending = false;
    updateComposer();
    log.removeAttribute("aria-busy");

    bubble.className = "msg bot";
    bubble.textContent = "";

    var text = el("div", "err-text");
    text.setAttribute("role", "alert");
    text.textContent = message;
    bubble.appendChild(text);

    var row = el("div", "retry-row");
    var retry = el("button", "retry");
    retry.type = "button";
    retry.textContent = "Try again";
    retry.addEventListener("click", function () {
      if (pending) return;
      row.remove();
      performRequest(messages || [], userText, bubble, selection);
    });
    row.appendChild(retry);
    bubble.appendChild(row);
    scrollToEnd();
  }

  function friendlyError(status) {
    if (status === 429) return "Too many questions right now. Please wait a moment and try again.";
    if (status === 503) return "The assistant is busy. Please try again in a moment.";
    if (status >= 500) return "Something went wrong. Please try again.";
    if (status === 403) return "The assistant isn't available here right now.";
    return "I couldn't get an answer. Please try again.";
  }

  function parseResponse(response) {
    return response.text().then(function (text) {
      var data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch (err) {
        data = null;
      }
      return { ok: response.ok, status: response.status, data: data };
    });
  }

  function performRequest(messages, userText, bubble, selection) {
    if (!bubble) {
      bubble = el("div", "msg bot");
      log.appendChild(bubble);
    }

    pending = true;
    updateComposer();
    log.setAttribute("aria-busy", "true");
    bubble.className = "msg bot";
    bubble.textContent = "";

    var typing = typingIndicator();
    bubble.appendChild(typing);
    var sr = el("span", "sr-only");
    sr.textContent = "Assistant is typing";
    bubble.appendChild(sr);
    scrollToEnd();

    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = null;
    if (controller) {
      timer = setTimeout(function () {
        try { controller.abort(); } catch (err) {}
      }, 30000);
    }

    var selectionMeta = selection && selection.kind ? selection : null;
    var payload = { messages: messages };
    if (selectionMeta) payload.selection = selectionMeta;
    var options = {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload)
    };
    if (controller) options.signal = controller.signal;

    chatFetch(options)
      .then(parseResponse)
      .then(function (result) {
        if (timer) clearTimeout(timer);
        if (!result.ok) {
          var errorReply = result.data && typeof result.data.reply === "string" ? result.data.reply.trim() : "";
          if (errorReply) {
            renderAssistant(bubble, result.data, userText, messages, selectionMeta);
            return;
          }
          finishError(bubble, messages, userText, friendlyError(result.status), selectionMeta);
          return;
        }
        if (!result.data || typeof result.data !== "object") {
          finishError(bubble, messages, userText, "I couldn't read the answer. Please try again.", selectionMeta);
          return;
        }
        renderAssistant(bubble, result.data, userText, messages, selectionMeta);
      })
      .catch(function (err) {
        if (timer) clearTimeout(timer);
        var message = "I couldn't reach the assistant. Please try again.";
        if (err && err.name === "AbortError") {
          message = "That took too long. Please try again.";
        } else if (typeof navigator !== "undefined" && navigator.onLine === false) {
          message = "You appear to be offline. Check your connection and try again.";
        }
        finishError(bubble, messages, userText, message, selectionMeta);
      });
  }

  // Transient network failures (stale pooled connection reset by a proxy/
  // campus NAT, flaky mobile route) are retried once automatically: the
  // chat request is read-only, and a fresh connection almost always
  // succeeds where the reused one was reset before reaching the server.
  // Aborts (the 30s overall timeout) are never retried.
  function isRetryableNetworkError(err) {
    if (!err || err.name === "AbortError") return false;
    return err.name === "TypeError" || /failed to fetch|networkerror|load failed|network request failed/i.test(String(err.message || err));
  }

  // Works on both hosts: configured data-api first, then the Vercel route,
  // then the Netlify route (falls through only on 404).
  function chatFetch(options) {
    var candidates = [];
    [API, "/api/chat", "/.netlify/functions/chat"].forEach(function (u) {
      if (u && candidates.indexOf(u) === -1) candidates.push(u);
    });
    function attempt(i, retried) {
      return fetch(candidates[i], options)
        .then(function (res) {
          if (res.status === 404 && i < candidates.length - 1) return attempt(i + 1, false);
          return res;
        })
        .catch(function (err) {
          if (!retried && isRetryableNetworkError(err) && !(options.signal && options.signal.aborted)) {
            return new Promise(function (resolve) {
              setTimeout(resolve, 350);
            }).then(function () {
              return attempt(i, true);
            });
          }
          throw err;
        });
    }
    return attempt(0, false);
  }

  function clearRetries() {
    var rows = log.querySelectorAll(".retry-row");
    for (var i = 0; i < rows.length; i++) rows[i].remove();
  }

  function hideStarters() {
    var starters = log.querySelector(".chips.starters");
    if (starters) starters.remove();
  }

  function sendMessage(raw, selection) {
    var text = String(raw == null ? "" : raw).trim();
    if (!text || pending) return false;
    var selectionMeta = selection && selection.kind ? selection : null;

    open();
    hideStarters();
    clearRetries();
    appendUserMessage(text);
    history.push({ role: "user", content: text });
    if (history.length > MAX_HISTORY * 4) history = history.slice(-MAX_HISTORY * 4);

    input.value = "";
    updateComposer();

    if (handleLocalPaperAction(text)) {
      updateComposer();
      return true;
    }
    performRequest(history.slice(-MAX_HISTORY), text, null, selectionMeta);
    return true;
  }

  function buildWelcome() {
    var bubble = el("div", "msg bot");
    var body = el("div", "body");
    renderRich(
      body,
      "నమస్తే! 👋 I'm the **AITAM Assistant**. Ask me about admissions, fees, courses, hostels, placements or previous question papers."
    );
    bubble.appendChild(body);
    log.appendChild(bubble);

    var starters = el("div", "chips starters");
    starters.setAttribute("role", "group");
    starters.setAttribute("aria-label", "Suggested questions");
    for (var i = 0; i < STARTERS.length; i++) {
      (function (question) {
        var button = el("button", "chip");
        button.type = "button";
        button.textContent = question;
        button.addEventListener("click", function () {
          if (sendMessage(question)) starters.remove();
        });
        starters.appendChild(button);
      })(STARTERS[i]);
    }
    log.appendChild(starters);
  }

  /* ---------- panel + focus + scroll lock ---------- */

  function isOpen() {
    return Boolean(panel) && !panel.hidden;
  }

  function lockBodyScroll() {
    if (scrollLocked || !document.body) return;
    var mobile = window.matchMedia && window.matchMedia("(max-width: 420px)").matches;
    if (!mobile) return;
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    scrollLocked = true;
  }

  function unlockBodyScroll() {
    if (!scrollLocked) return;
    document.body.style.overflow = previousOverflow;
    scrollLocked = false;
  }

  function open() {
    if (!panel || isOpen()) return;
    var active = document.activeElement;
    returnFocus = active && active !== document.body ? active : null;

    panel.hidden = false;
    launcher.hidden = true;
    launcher.setAttribute("aria-expanded", "true");
    lockBodyScroll();
    if (!log.childNodes.length) buildWelcome();
    scrollToEnd();
    setTimeout(function () {
      if (!isOpen()) return;
      try {
        input.focus();
      } catch (err) {}
    }, 60);
  }

  function close() {
    if (!panel || !isOpen()) return;
    var focusWasInside = shadow.activeElement && panel.contains(shadow.activeElement);

    panel.hidden = true;
    launcher.hidden = false;
    launcher.setAttribute("aria-expanded", "false");
    unlockBodyScroll();

    if (focusWasInside) {
      if (returnFocus && !host.contains(returnFocus) && typeof returnFocus.focus === "function") {
        try { returnFocus.focus(); } catch (err) {}
      } else {
        try { launcher.focus(); } catch (err) {}
      }
    }
    returnFocus = null;
  }

  function toggle() {
    if (isOpen()) close();
    else open();
  }

  function focusableItems() {
    var selector = 'button:not([disabled]),a[href],textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    var found = panel.querySelectorAll(selector);
    var out = [];
    for (var i = 0; i < found.length; i++) {
      var node = found[i];
      if (node.hidden) continue;
      if (node.getClientRects().length) out.push(node);
    }
    return out;
  }

  function onPanelKeydown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== "Tab") return;
    var items = focusableItems();
    if (!items.length) return;
    var first = items[0];
    var last = items[items.length - 1];
    var active = shadow.activeElement;
    if (event.shiftKey) {
      if (active === first || !panel.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function build() {
    host = document.createElement("div");
    host.setAttribute("data-aitam-chat-root", "");
    host.style.position = "fixed";
    host.style.top = "0";
    host.style.left = "0";
    host.style.width = "0";
    host.style.height = "0";
    host.style.zIndex = "2147483000";
    host.style.pointerEvents = "none";
    host.style.setProperty("--aitam-accent", THEME.accent);
    host.style.setProperty("--aitam-on-accent", THEME.ink);

    shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = "<style>" + CSS + "</style><div class=\"root" + (POSITION === "left" ? " pos-left" : "") + "\">" + TEMPLATE + "</div>";

    document.body.appendChild(host);

    root = shadow.querySelector(".root");
    launcher = shadow.querySelector(".launcher");
    panel = shadow.querySelector(".panel");
    log = shadow.querySelector(".log");
    input = shadow.querySelector(".input");
    sendBtn = shadow.querySelector(".send");
    closeBtn = shadow.querySelector(".close");
    titleEl = shadow.querySelector(".title");

    titleEl.textContent = TITLE;
    launcher.setAttribute("aria-label", "Open " + TITLE);

    launcher.addEventListener("click", open);
    closeBtn.addEventListener("click", close);
    panel.addEventListener("keydown", onPanelKeydown);

    input.addEventListener("input", updateComposer);
    input.addEventListener("keydown", function (event) {
      if (event.key !== "Enter" || event.shiftKey) return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (!pending && input.value.trim()) sendMessage(input.value);
    });
    sendBtn.addEventListener("click", function () {
      if (!pending) sendMessage(input.value);
    });

    if (window.matchMedia) {
      var viewport = window.matchMedia("(max-width: 420px)");
      var onChange = function () {
        if (!isOpen()) return;
        if (viewport.matches) lockBodyScroll();
        else unlockBodyScroll();
      };
      if (viewport.addEventListener) viewport.addEventListener("change", onChange);
      else if (viewport.addListener) viewport.addListener(onChange);
    }

    updateComposer();
    window.AITAMChat = {
      open: open,
      close: close,
      toggle: toggle,
      send: function (text) { return sendMessage(text); }
    };
  }

  function init() {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", init, { once: true });
      return;
    }
    if (typeof Element === "undefined" || !Element.prototype.attachShadow) return;
    if (document.querySelector("[data-aitam-chat-root]")) return;
    build();
  }

  init();
})();
