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
    "Give me AITAM CSD 2nd year 1st semester previous question papers",
    "Admission process ఎలా ఉంటుంది?",
    "Which courses are offered?",
    "Hostel facilities & fee details",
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
  .aw-fab:focus-visible,.aw-chip:focus-visible,.aw-send:focus-visible,.aw-close:focus-visible,.aw-input:focus-visible,.aw-msg a:focus-visible,.aw-photo-btn:focus-visible,.aw-p-btn:focus-visible{outline:3px solid var(--amber);outline-offset:2px}
  .aw-log:focus-visible{outline:3px solid var(--amber);outline-offset:-3px}
  .aw-fab svg{width:22px;height:22px;flex:none}
  .aw-panel{position:absolute;right:0;bottom:64px;width:420px;max-width:calc(100vw - 24px);height:610px;max-height:calc(100vh - 96px);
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
  .aw-msg{max-width:92%;padding:9px 12px;border-radius:12px;word-wrap:break-word;overflow-wrap:anywhere}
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
  .aw-form{display:flex;gap:6px;padding:10px;border-top:1px solid var(--line);background:var(--paper);flex:none;align-items:center}
  .aw-photo-btn{border:1px solid var(--line);background:var(--wash);color:var(--ink);border-radius:10px;padding:8px 10px;cursor:pointer;min-height:40px;min-width:40px;display:inline-flex;align-items:center;justify-content:center}
  .aw-photo-btn:hover{border-color:var(--teal);color:var(--teal-d)}
  .aw-input{flex:1;border:1px solid var(--line);border-radius:10px;padding:10px 12px;font:inherit;color:var(--ink);min-width:0}
  .aw-send{border:0;background:var(--teal);color:#fff;border-radius:10px;padding:0 14px;font:inherit;font-weight:600;cursor:pointer;min-height:40px}
  .aw-send:hover{background:var(--teal-d)}
  .aw-send:disabled{opacity:.5;cursor:default}
  .aw-user-img{display:block;max-width:180px;max-height:140px;border-radius:8px;margin-top:6px;border:1px solid rgba(255,255,255,.35)}
  .aw-papers-wrap{display:flex;flex-direction:column;gap:10px;margin-top:10px}
  .aw-paper-card{border:1px solid var(--line);border-radius:10px;padding:10px;background:#f9fbfd}
  .aw-paper-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:6px}
  .aw-paper-title{font-weight:700;font-size:14px;line-height:1.3;color:var(--ink);margin:0}
  .aw-badge{font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#e3f4f3;color:var(--teal-d);white-space:nowrap}
  .aw-badge-alt{background:#fff3d6;color:#7c4d00}
  .aw-meta{display:flex;flex-wrap:wrap;gap:4px;margin:0 0 8px;font-size:12px;color:var(--muted)}
  .aw-meta span{background:#fff;border:1px solid var(--line);padding:1px 7px;border-radius:6px}
  .aw-viewer{border:1px solid var(--line);border-radius:8px;background:#fff;overflow:hidden;margin-bottom:8px}
  .aw-viewer-img{display:block;width:100%;height:auto;max-height:320px;object-fit:contain;background:#f4f6f9;cursor:zoom-in}
  .aw-viewer-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-top:1px solid var(--line);background:#f8fafc;font-size:12px}
  .aw-thumbs{display:flex;gap:6px;overflow-x:auto;padding:6px 8px;border-top:1px solid var(--line);background:#fff}
  .aw-thumb-btn{border:2px solid transparent;padding:0;background:none;border-radius:4px;cursor:pointer;flex:none}
  .aw-thumb-btn[aria-current="true"]{border-color:var(--teal)}
  .aw-thumb-btn img{display:block;width:44px;height:58px;object-fit:cover;border-radius:2px}
  .aw-p-actions{display:flex;flex-wrap:wrap;gap:6px}
  .aw-p-btn{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--line);background:#fff;color:var(--ink);border-radius:7px;padding:5px 9px;font:inherit;font-size:12px;font-weight:600;cursor:pointer;text-decoration:none}
  .aw-p-btn:hover{border-color:var(--teal);color:var(--teal-d)}
  .aw-p-btn-primary{background:var(--teal);border-color:var(--teal);color:#fff !important;text-decoration:none !important}
  .aw-p-btn-primary:hover{background:var(--teal-d);color:#fff !important}
  dialog.aw-lightbox{border:0;border-radius:12px;padding:0;max-width:95vw;max-height:94vh;width:min(920px,95vw);background:#0d1b2a;color:#fff;box-shadow:0 24px 64px rgba(0,0,0,.55)}
  dialog.aw-lightbox:modal{overscroll-behavior:contain}
  dialog.aw-lightbox::backdrop{background:rgba(9,18,28,.82);overflow:hidden;overscroll-behavior:contain}
  .aw-lb-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-bottom:1px solid rgba(255,255,255,.14)}
  .aw-lb-head h2{margin:0;font-size:15px;font-weight:700;color:#fff}
  .aw-lb-body{padding:12px;display:flex;justify-content:center;align-items:center;max-height:76vh;overflow:auto;background:#08121c}
  .aw-lb-body img{max-width:100%;max-height:72vh;width:auto;height:auto;object-fit:contain}
  .aw-lb-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;border-top:1px solid rgba(255,255,255,.14)}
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

  // Native accessible modal lightbox for full-screen question paper pages
  var lb = document.createElement("dialog");
  lb.className = "aw-lightbox";
  lb.setAttribute("closedby", "any");
  lb.setAttribute("aria-labelledby", "aw-lb-title");
  lb.innerHTML =
    '<div class="aw-lb-head"><h2 id="aw-lb-title">Question Paper Preview</h2>' +
    '<form method="dialog"><button type="submit" class="aw-close" aria-label="Close full-screen preview">&times;</button></form></div>' +
    '<div class="aw-lb-body"><img id="aw-lb-img" alt=""></div>' +
    '<div class="aw-lb-foot">' +
    '<div style="display:flex;gap:8px;align-items:center">' +
    '<button type="button" class="aw-p-btn" id="aw-lb-prev">Prev Page</button>' +
    '<span id="aw-lb-count" style="font-size:13px"></span>' +
    '<button type="button" class="aw-p-btn" id="aw-lb-next">Next Page</button>' +
    '</div>' +
    '<div style="display:flex;gap:8px">' +
    '<a id="aw-lb-dl-page" class="aw-p-btn" href="#" target="_blank" rel="noopener noreferrer">Download Page</a>' +
    '<a id="aw-lb-dl-pdf" class="aw-p-btn aw-p-btn-primary" href="#" target="_blank" rel="noopener noreferrer">Download Original PDF</a>' +
    '</div></div>';
  document.body.appendChild(lb);

  if (!("closedBy" in HTMLDialogElement.prototype)) {
    lb.addEventListener("click", function (ev) {
      if (ev.target !== lb) return;
      var rect = lb.getBoundingClientRect();
      var inside = rect.top <= ev.clientY && ev.clientY <= rect.bottom && rect.left <= ev.clientX && ev.clientX <= rect.right;
      if (!inside) lb.close();
    });
  }

  var lbState = { paper: null, idx: 0 };
  function syncLightbox() {
    var p = lbState.paper;
    if (!p || !p.pages || !p.pages.length) return;
    var pg = p.pages[lbState.idx] || p.pages[0];
    var titleEl = lb.querySelector("#aw-lb-title");
    var imgEl = lb.querySelector("#aw-lb-img");
    var cntEl = lb.querySelector("#aw-lb-count");
    var prevB = lb.querySelector("#aw-lb-prev");
    var nextB = lb.querySelector("#aw-lb-next");
    var dlPage = lb.querySelector("#aw-lb-dl-page");
    var dlPdf = lb.querySelector("#aw-lb-dl-pdf");
    titleEl.textContent = (p.subjectName || "Question Paper") + (p.subjectCode ? " (" + p.subjectCode + ")" : "");
    imgEl.src = pg.imageUrl || pg.thumbUrl || "";
    imgEl.alt = (p.subjectName || "Question paper") + " page " + pg.pageNumber;
    cntEl.textContent = "Page " + pg.pageNumber + " of " + p.pages.length;
    prevB.disabled = lbState.idx <= 0;
    nextB.disabled = lbState.idx >= p.pages.length - 1;
    dlPage.style.display = pg.downloadUrl ? "inline-flex" : "none";
    if (pg.downloadUrl) dlPage.href = pg.downloadUrl;
    dlPdf.style.display = p.downloadUrl ? "inline-flex" : "none";
    if (p.downloadUrl) dlPdf.href = p.downloadUrl;
  }
  lb.querySelector("#aw-lb-prev").onclick = function () {
    if (lbState.idx > 0) { lbState.idx--; syncLightbox(); }
  };
  lb.querySelector("#aw-lb-next").onclick = function () {
    if (lbState.paper && lbState.idx < lbState.paper.pages.length - 1) { lbState.idx++; syncLightbox(); }
  };
  function openLightbox(paper, startIdx) {
    lbState.paper = paper;
    lbState.idx = Math.max(0, Math.min((paper.pages || []).length - 1, startIdx || 0));
    syncLightbox();
    lb.showModal();
  }

  function renderPaperCard(paper) {
    var card = document.createElement("article");
    card.className = "aw-paper-card";

    var head = document.createElement("div");
    head.className = "aw-paper-head";
    var h = document.createElement("h4");
    h.className = "aw-paper-title";
    h.textContent = (paper.subjectName || paper.title || "Question Paper") + (paper.subjectCode ? " (" + paper.subjectCode + ")" : "");
    head.appendChild(h);

    var badge = document.createElement("span");
    var mType = paper.matchType || "exact";
    badge.className = "aw-badge" + (mType === "alternative" ? " aw-badge-alt" : "");
    badge.textContent = mType === "alternative" ? "Related Paper" : (mType === "photo_match" ? "Photo Match" : "Original Paper");
    head.appendChild(badge);
    card.appendChild(head);

    var meta = document.createElement("div");
    meta.className = "aw-meta";
    [
      paper.programme && paper.programme !== "unknown" ? paper.programme : null,
      paper.branch && paper.branch !== "unknown" ? "Branch: " + paper.branch : null,
      paper.studentYear && paper.studentYear !== "unknown" ? "Year " + paper.studentYear : null,
      paper.semester && paper.semester !== "unknown" ? "Sem " + paper.semester : null,
      paper.academicYear && paper.academicYear !== "unknown" ? "AY " + paper.academicYear : null,
      paper.regulation && paper.regulation !== "unknown" ? paper.regulation : null,
      paper.examType && paper.examType !== "unknown" ? paper.examType : null,
      paper.examDate ? "Date: " + paper.examDate : null,
    ].filter(Boolean).forEach(function (txt) {
      var s = document.createElement("span");
      s.textContent = txt;
      meta.appendChild(s);
    });
    card.appendChild(meta);

    var pages = paper.pages || [];
    var activeIdx = 0;
    if (pages.length) {
      var viewer = document.createElement("div");
      viewer.className = "aw-viewer";
      var img = document.createElement("img");
      img.className = "aw-viewer-img";
      img.loading = "lazy";
      img.decoding = "async";
      viewer.appendChild(img);

      var bar = document.createElement("div");
      bar.className = "aw-viewer-bar";
      var prevBtn = document.createElement("button");
      prevBtn.type = "button";
      prevBtn.className = "aw-p-btn";
      prevBtn.textContent = "Prev";
      var pageLabel = document.createElement("span");
      var nextBtn = document.createElement("button");
      nextBtn.type = "button";
      nextBtn.className = "aw-p-btn";
      nextBtn.textContent = "Next";
      bar.appendChild(prevBtn);
      bar.appendChild(pageLabel);
      bar.appendChild(nextBtn);
      viewer.appendChild(bar);

      var thumbBtns = [];
      if (pages.length > 1) {
        var strip = document.createElement("div");
        strip.className = "aw-thumbs";
        pages.forEach(function (pg, i) {
          var tb = document.createElement("button");
          tb.type = "button";
          tb.className = "aw-thumb-btn";
          tb.setAttribute("aria-label", "Show page " + pg.pageNumber);
          var ti = document.createElement("img");
          ti.src = pg.thumbUrl || pg.imageUrl || "";
          ti.alt = "Page " + pg.pageNumber + " thumbnail";
          ti.loading = "lazy";
          ti.decoding = "async";
          tb.appendChild(ti);
          tb.onclick = function () { setPage(i); };
          thumbBtns.push(tb);
          strip.appendChild(tb);
        });
        viewer.appendChild(strip);
      }

      var dlPageBtn = document.createElement("a");
      dlPageBtn.className = "aw-p-btn";
      dlPageBtn.target = "_blank";
      dlPageBtn.rel = "noopener noreferrer";
      dlPageBtn.textContent = "Download Page";

      function setPage(i) {
        activeIdx = Math.max(0, Math.min(pages.length - 1, i));
        var cur = pages[activeIdx];
        img.src = cur.imageUrl || cur.thumbUrl || "";
        img.alt = (paper.subjectName || "Question paper") + " page " + cur.pageNumber;
        if (cur.width && cur.height) {
          img.width = cur.width;
          img.height = cur.height;
        }
        pageLabel.textContent = "Page " + cur.pageNumber + " / " + pages.length;
        prevBtn.disabled = activeIdx <= 0;
        nextBtn.disabled = activeIdx >= pages.length - 1;
        thumbBtns.forEach(function (b, idx) {
          b.setAttribute("aria-current", idx === activeIdx ? "true" : "false");
        });
        dlPageBtn.style.display = cur.downloadUrl ? "inline-flex" : "none";
        if (cur.downloadUrl) dlPageBtn.href = cur.downloadUrl;
      }
      prevBtn.onclick = function () { setPage(activeIdx - 1); };
      nextBtn.onclick = function () { setPage(activeIdx + 1); };
      img.onclick = function () { openLightbox(paper, activeIdx); };
      setPage(0);
      card.appendChild(viewer);

      var actions = document.createElement("div");
      actions.className = "aw-p-actions";
      var fullBtn = document.createElement("button");
      fullBtn.type = "button";
      fullBtn.className = "aw-p-btn";
      fullBtn.textContent = "View full paper";
      fullBtn.onclick = function () { openLightbox(paper, activeIdx); };
      actions.appendChild(fullBtn);
      actions.appendChild(dlPageBtn);
      if (paper.downloadUrl) {
        var dlPdf = document.createElement("a");
        dlPdf.className = "aw-p-btn aw-p-btn-primary";
        dlPdf.href = paper.downloadUrl;
        dlPdf.target = "_blank";
        dlPdf.rel = "noopener noreferrer";
        dlPdf.textContent = "Download PDF";
        actions.appendChild(dlPdf);
      }
      card.appendChild(actions);
    } else if (paper.downloadUrl || paper.sourceUrl) {
      var fallbackAct = document.createElement("div");
      fallbackAct.className = "aw-p-actions";
      var a = document.createElement("a");
      a.className = "aw-p-btn aw-p-btn-primary";
      a.href = paper.downloadUrl || paper.sourceUrl;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = "Open Original Paper";
      fallbackAct.appendChild(a);
      card.appendChild(fallbackAct);
    }
    return card;
  }

  var root = document.createElement("div");
  root.className = "aw-root";
  root.innerHTML =
    '<section id="aw-panel" class="aw-panel" role="dialog" aria-label="AITAM assistant" aria-hidden="true">' +
    '<div class="aw-head"><div><div class="aw-title">AITAM Assistant</div>' +
    '<div class="aw-sub">తెలుగు / English &bull; Question Papers + Photo Search</div></div>' +
    '<button type="button" class="aw-close" aria-label="Close chat">&times;</button></div>' +
    '<div class="aw-log" aria-live="polite" tabindex="0" aria-label="Chat messages"></div>' +
    '<form class="aw-form">' +
    '<input type="file" class="aw-photo-file" accept="image/*" hidden aria-label="Upload question paper photo">' +
    '<button type="button" class="aw-photo-btn" title="Upload question paper photo" aria-label="Upload question paper photo">' +
    '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg></button>' +
    '<input class="aw-input" type="text" maxlength="500" autocomplete="off" ' +
    'placeholder="Ask about papers, syllabus, fees..." aria-label="Your question">' +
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
  var photoBtn = root.querySelector(".aw-photo-btn");
  var photoInput = root.querySelector(".aw-photo-file");
  var history = [];
  var busy = false;

  function esc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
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

  function addMsg(role, text, extra) {
    var d = document.createElement("div");
    d.className = "aw-msg " + (role === "user" ? "aw-user" : "aw-bot");
    d.innerHTML = role === "user" ? esc(text) : render(text);
    if (extra && extra.previewDataUrl) {
      var uImg = document.createElement("img");
      uImg.className = "aw-user-img";
      uImg.src = extra.previewDataUrl;
      uImg.alt = "Uploaded question paper photo";
      d.appendChild(uImg);
    }
    if (extra && extra.papers && extra.papers.length) {
      var wrap = document.createElement("div");
      wrap.className = "aw-papers-wrap";
      extra.papers.forEach(function (p) { wrap.appendChild(renderPaperCard(p)); });
      d.appendChild(wrap);
    }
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

  function compressImageToBase64(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error("Could not read image")); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error("Invalid image file")); };
        img.onload = function () {
          var maxDim = 1400;
          var w = img.width, h = img.height;
          if (w > maxDim || h > maxDim) {
            var scale = Math.min(maxDim / w, maxDim / h);
            w = Math.max(1, Math.round(w * scale));
            h = Math.max(1, Math.round(h * scale));
          }
          var canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          canvas.getContext("2d").drawImage(img, 0, 0, w, h);
          var dataUrl = canvas.toDataURL("image/jpeg", 0.85);
          resolve({
            dataUrl: dataUrl,
            base64: dataUrl.split(",")[1],
            mimeType: "image/jpeg",
          });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function ask(q, photoOpts) {
    var text = String(q || "").trim();
    if (busy || (!text && !photoOpts)) return;
    if (!text && photoOpts) text = "Identify this question paper and show matching previous papers.";
    busy = true; sendBtn.disabled = true; photoBtn.disabled = true;
    var chips = log.querySelector(".aw-chips");
    if (chips) chips.remove();
    addMsg("user", text, photoOpts ? { previewDataUrl: photoOpts.dataUrl } : null);
    history.push({ role: "user", content: text });
    var typing = addMsg("bot", "");
    typing.innerHTML = '<span class="aw-typing"><i></i><i></i><i></i></span>';
    try {
      var payload = { messages: history };
      if (photoOpts) {
        payload.imageBase64 = photoOpts.base64;
        payload.imageMime = photoOpts.mimeType;
      }
      var res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      var data = await res.json();
      if (!res.ok) throw new Error(data.error || "Request failed");
      typing.innerHTML = render(data.reply);
      if (data.papers && data.papers.length) {
        var wrap = document.createElement("div");
        wrap.className = "aw-papers-wrap";
        data.papers.forEach(function (p) { wrap.appendChild(renderPaperCard(p)); });
        typing.appendChild(wrap);
      }
      history.push({ role: "assistant", content: data.reply });
    } catch (e) {
      typing.textContent =
        (e && e.message && e.message !== "Request failed"
          ? e.message
          : "Sorry, I couldn't answer that right now. Please try again in a moment.");
      history.pop();
    }
    log.scrollTop = log.scrollHeight;
    busy = false; sendBtn.disabled = false; photoBtn.disabled = false; input.focus();
  }

  function open() {
    root.classList.add("aw-open");
    panel.setAttribute("aria-hidden", "false");
    fab.setAttribute("aria-expanded", "true");
    if (!log.children.length) {
      addMsg("bot", "నమస్తే! 👋 I'm the AITAM assistant. Ask for previous question papers (with original page previews), upload a question paper photo (📷), or ask about admissions, syllabus, fees & placements.");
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

  photoBtn.onclick = function () { if (!busy) photoInput.click(); };
  photoInput.onchange = async function () {
    var file = photoInput.files && photoInput.files[0];
    photoInput.value = "";
    if (!file) return;
    try {
      var compressed = await compressImageToBase64(file);
      var promptText = input.value.trim();
      input.value = "";
      open();
      ask(promptText || "Which subject & code is this question paper, and show matching archived papers?", compressed);
    } catch (err) {
      addMsg("bot", err.message || "Could not process selected photo.");
    }
  };

  root.querySelector(".aw-fab").onclick = open;
  root.querySelector(".aw-close").onclick = close;
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !lb.open && root.classList.contains("aw-open")) close();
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
    renderPaperCard: renderPaperCard,
    openLightbox: openLightbox,
    compressImageToBase64: compressImageToBase64,
  };
})();
