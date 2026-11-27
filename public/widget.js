/*
  AITAM chat widget: one <script> tag, no dependencies.
  Embed on any page:
    <script src="https://YOUR-SITE.netlify.app/widget.js"
            data-api="https://YOUR-SITE.netlify.app/.netlify/functions/chat" defer></script>
  (data-api is optional when the widget is served from the same Netlify site.)
*/
(function () {
  var script = document.currentScript;
  var API = (script && script.dataset.api) || "/.netlify/functions/chat";

  var SUGGESTIONS = [
    "Admission process ఎలా ఉంటుంది?",
    "Which courses are offered?",
    "Placements ఎలా ఉన్నాయి?",
    "Hostel facilities?",
    "Contact details",
  ];

  var css = `
  .aw-root{--ink:#12263a;--teal:#0b7a75;--teal-d:#085f5b;--amber:#f2b134;--paper:#ffffff;--wash:#eef2f6;--line:#d8e0e8;--muted:#5b6b7b;
    font-family:"Hind Guntur","Noto Sans Telugu",system-ui,-apple-system,"Segoe UI",sans-serif;font-size:15px;line-height:1.55;color:var(--ink);
    position:fixed;right:20px;bottom:20px;z-index:99999}
  .aw-root *{box-sizing:border-box}
  .aw-fab{display:flex;align-items:center;gap:10px;border:0;cursor:pointer;background:var(--ink);color:#fff;padding:12px 18px 12px 14px;
    border-radius:999px;font:inherit;font-weight:600;box-shadow:0 6px 24px rgba(18,38,58,.35)}
  .aw-fab:hover{background:#0c1b2b}
  .aw-fab:focus-visible,.aw-chip:focus-visible,.aw-send:focus-visible,.aw-close:focus-visible,.aw-input:focus-visible,.aw-msg a:focus-visible{outline:3px solid var(--amber);outline-offset:2px}
  .aw-log:focus-visible{outline:3px solid var(--amber);outline-offset:-3px}
  .aw-fab svg{width:22px;height:22px;flex:none}
  .aw-panel{position:absolute;right:0;bottom:64px;width:380px;max-width:calc(100vw - 24px);height:560px;max-height:calc(100vh - 100px);
    display:none;flex-direction:column;background:var(--paper);border:1px solid var(--line);border-radius:14px;overflow:hidden;
    box-shadow:0 18px 50px rgba(18,38,58,.28)}
  .aw-root.aw-open .aw-panel{display:flex;animation:aw-in .18s ease-out}
  @keyframes aw-in{from{transform:translateY(8px);opacity:0}to{transform:none;opacity:1}}
  .aw-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;background:var(--ink);color:#fff;border-bottom:4px solid var(--amber);flex:none}
  .aw-title{font-weight:700;font-size:16px;line-height:1.2}
  .aw-sub{font-size:12px;opacity:.75}
  .aw-close{background:transparent;border:0;color:#fff;font-size:24px;line-height:1;cursor:pointer;padding:4px 8px;border-radius:6px;min-width:32px;min-height:32px}
  .aw-close:hover{background:rgba(255,255,255,.12)}
  .aw-log{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:14px;background:var(--wash);display:flex;flex-direction:column;gap:10px}
  .aw-msg{max-width:86%;padding:9px 12px;border-radius:12px;word-wrap:break-word;overflow-wrap:anywhere}
  .aw-bot{align-self:flex-start;background:var(--paper);border:1px solid var(--line);border-bottom-left-radius:4px}
  .aw-user{align-self:flex-end;background:var(--teal);color:#fff;border-bottom-right-radius:4px}
  .aw-msg a{color:var(--teal-d);text-decoration:underline;border-radius:3px}
  .aw-user a{color:#fff}
  .aw-msg ul{margin:6px 0 2px;padding-left:20px}
  .aw-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
  .aw-chip{border:1px solid var(--teal);background:var(--paper);color:var(--teal-d);border-radius:999px;padding:6px 12px;font:inherit;font-size:13px;cursor:pointer}
  .aw-chip:hover{background:var(--teal);color:#fff}
  .aw-typing{display:inline-flex;gap:4px;padding:4px 0}
  .aw-typing i{width:6px;height:6px;border-radius:50%;background:var(--muted);animation:aw-b 1s infinite ease-in-out}
  .aw-typing i:nth-child(2){animation-delay:.15s}.aw-typing i:nth-child(3){animation-delay:.3s}
  @keyframes aw-b{0%,80%,100%{opacity:.25}40%{opacity:1}}
  .aw-form{display:flex;gap:8px;padding:10px;border-top:1px solid var(--line);background:var(--paper);flex:none}
  .aw-input{flex:1;border:1px solid var(--line);border-radius:10px;padding:10px 12px;font:inherit;color:var(--ink);min-width:0}
  .aw-send{border:0;background:var(--teal);color:#fff;border-radius:10px;padding:0 16px;font:inherit;font-weight:600;cursor:pointer;min-height:40px}
  .aw-send:hover{background:var(--teal-d)}
  .aw-send:disabled{opacity:.5;cursor:default}
  @media (max-width:520px){
    .aw-root{right:12px;bottom:12px}
    .aw-root.aw-open .aw-panel{position:fixed;inset:0;width:100vw;max-width:none;height:100dvh;max-height:none;border-radius:0;border:0}
    .aw-root.aw-open .aw-fab{display:none}
    .aw-input{font-size:16px}
  }
  @media (prefers-reduced-motion:reduce){.aw-root.aw-open .aw-panel{animation:none}.aw-typing i{animation:none;opacity:.6}}
  `;

  var font = document.createElement("link");
  font.rel = "stylesheet";
  font.href = "https://fonts.googleapis.com/css2?family=Hind+Guntur:wght@400;600;700&family=Noto+Sans+Telugu:wght@400;600;700&display=swap";
  document.head.appendChild(font);

  var style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  var root = document.createElement("div");
  root.className = "aw-root";
  root.innerHTML =
    '<section id="aw-panel" class="aw-panel" role="dialog" aria-label="AITAM assistant" aria-hidden="true">' +
    '<div class="aw-head"><div><div class="aw-title">AITAM Assistant</div>' +
    '<div class="aw-sub">తెలుగు / English లో అడగండి</div></div>' +
    '<button type="button" class="aw-close" aria-label="Close chat">&times;</button></div>' +
    '<div class="aw-log" aria-live="polite" tabindex="0" aria-label="Chat messages"></div>' +
    '<form class="aw-form"><input class="aw-input" type="text" maxlength="500" autocomplete="off" ' +
    'placeholder="Ask about admissions, courses, fees..." aria-label="Your question">' +
    '<button class="aw-send" type="submit">Send</button></form></section>' +
    '<button type="button" class="aw-fab" aria-label="Open chat" aria-expanded="false" aria-controls="aw-panel">' +
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M21 12a8 8 0 0 1-11.5 7.2L4 20l1-4.4A8 8 0 1 1 21 12z"/></svg>Ask AITAM</button>';
  document.body.appendChild(root);

  var panel = root.querySelector(".aw-panel");
  var fab = root.querySelector(".aw-fab");
  var log = root.querySelector(".aw-log");
  var form = root.querySelector(".aw-form");
  var input = root.querySelector(".aw-input");
  var sendBtn = root.querySelector(".aw-send");
  var history = [];
  var busy = false;

  function esc(s) {
    return s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
  // tiny markdown: bold, bullets, links, line breaks
  function render(text) {
    var lines = esc(text).split(/\n/), out = "", inList = false;
    lines.forEach(function (ln) {
      var m = ln.match(/^\s*[-*•]\s+(.*)/);
      if (m) {
        if (!inList) { out += "<ul>"; inList = true; }
        out += "<li>" + inline(m[1]) + "</li>";
      } else {
        if (inList) { out += "</ul>"; inList = false; }
        out += (ln.trim() ? inline(ln) : "") + "<br>";
      }
    });
    if (inList) out += "</ul>";
    return out.replace(/(<br>)+$/, "");
  }
  function inline(s) {
    return s
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(https?:\/\/[^\s<)"']+)/g, function (url) {
        var clean = url.replace(/[.,;:!?]+$/, "");
        var trail = url.slice(clean.length);
        return '<a href="' + clean + '" target="_blank" rel="noopener noreferrer">' + clean + "</a>" + trail;
      });
  }

  function addMsg(role, text) {
    var d = document.createElement("div");
    d.className = "aw-msg " + (role === "user" ? "aw-user" : "aw-bot");
    d.innerHTML = role === "user" ? esc(text) : render(text);
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
    return d;
  }

  function showChips() {
    var wrap = document.createElement("div");
    wrap.className = "aw-chips";
    SUGGESTIONS.forEach(function (q) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "aw-chip";
      b.textContent = q;
      b.onclick = function () { wrap.remove(); ask(q); };
      wrap.appendChild(b);
    });
    log.appendChild(wrap);
  }

  async function ask(q) {
    if (busy || !q.trim()) return;
    busy = true; sendBtn.disabled = true;
    var chips = log.querySelector(".aw-chips");
    if (chips) chips.remove();
    addMsg("user", q);
    history.push({ role: "user", content: q });
    var typing = addMsg("bot", "");
    typing.innerHTML = '<span class="aw-typing"><i></i><i></i><i></i></span>';
    try {
      var res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history }),
      });
      var data = await res.json();
      if (!res.ok) throw new Error(data.error || "Request failed");
      typing.innerHTML = render(data.reply);
      history.push({ role: "assistant", content: data.reply });
    } catch (e) {
      typing.textContent =
        (e && e.message && e.message !== "Request failed"
          ? e.message
          : "Sorry, I couldn't answer that right now. Please try again in a moment.");
      history.pop();
    }
    log.scrollTop = log.scrollHeight;
    busy = false; sendBtn.disabled = false; input.focus();
  }

  function open() {
    root.classList.add("aw-open");
    panel.setAttribute("aria-hidden", "false");
    fab.setAttribute("aria-expanded", "true");
    if (!log.children.length) {
      addMsg("bot", "నమస్తే! 👋 I'm the AITAM assistant. Admissions, courses, placements, hostel గురించి అడగండి.");
      showChips();
    }
    setTimeout(function () { input.focus(); }, 50);
  }
  function close() {
    root.classList.remove("aw-open");
    panel.setAttribute("aria-hidden", "true");
    fab.setAttribute("aria-expanded", "false");
    fab.focus();
  }

  root.querySelector(".aw-fab").onclick = open;
  root.querySelector(".aw-close").onclick = close;
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && root.classList.contains("aw-open")) close();
  });
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var q = input.value;
    input.value = "";
    ask(q);
  });
  window.AITAMChat = {
    open: open,
    close: close,
    ask: function (q) {
      open();
      if (q && String(q).trim()) ask(String(q).trim());
    },
  };
})();
