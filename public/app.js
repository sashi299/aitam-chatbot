document.addEventListener("DOMContentLoaded", function () {
  var openBtn = document.getElementById("open-assistant-btn");
  if (openBtn) {
    openBtn.addEventListener("click", function () {
      if (window.AITAMChat) window.AITAMChat.open();
    });
  }
  document.querySelectorAll("#quick-questions .q-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var q = btn.getAttribute("data-q");
      if (window.AITAMChat && q) window.AITAMChat.ask(q);
    });
  });

  var form = document.getElementById("qp-filter-form");
  var statusEl = document.getElementById("qp-status");
  var resultsEl = document.getElementById("qp-results");
  var clearBtn = document.getElementById("qp-clear-btn");
  var photoBtn = document.getElementById("qp-photo-btn");
  var photoInput = document.getElementById("qp-photo-input");

  function renderResults(papers, label) {
    resultsEl.innerHTML = "";
    statusEl.textContent = label;
    if (!papers || !papers.length) return;
    papers.forEach(function (p) {
      if (window.AITAMChat && window.AITAMChat.renderPaperCard) {
        resultsEl.appendChild(window.AITAMChat.renderPaperCard(p));
      }
    });
  }

  if (form) {
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      statusEl.textContent = "Searching indexed AITAM question papers...";
      resultsEl.innerHTML = "";
      var qs = new URLSearchParams();
      new FormData(form).forEach(function (v, k) {
        var t = String(v || "").trim();
        if (t) qs.set(k, t);
      });
      try {
        var r = await fetch("/.netlify/functions/qp-search?" + qs.toString());
        var data = await r.json();
        if (!r.ok) throw new Error(data.error || "Search failed");
        if (!data.configured) {
          renderResults([], "PostgreSQL/R2 index is awaiting cloud configuration. Once enabled, original question paper images and PDFs will appear here.");
          return;
        }
        var papers = data.papers || [];
        if (!papers.length) {
          renderResults([], "No matching original question paper found for those exact filters.");
          return;
        }
        var prefix = data.exactCount > 0 ? "Found " + data.exactCount + " matching original paper(s):" : "No exact match found; showing " + papers.length + " related alternative paper(s):";
        renderResults(papers, prefix);
      } catch (err) {
        statusEl.textContent = err.message || "Error searching question papers.";
      }
    });
  }

  if (clearBtn && form) {
    clearBtn.addEventListener("click", function () {
      form.reset();
      resultsEl.innerHTML = "";
      statusEl.textContent = "";
    });
  }

  if (photoBtn && photoInput) {
    photoBtn.addEventListener("click", function () { photoInput.click(); });
    photoInput.addEventListener("change", async function () {
      var file = photoInput.files && photoInput.files[0];
      photoInput.value = "";
      if (!file || !window.AITAMChat || !window.AITAMChat.compressImageToBase64) return;
      statusEl.textContent = "Reading uploaded question paper photograph...";
      resultsEl.innerHTML = "";
      try {
        var img = await window.AITAMChat.compressImageToBase64(file);
        var r = await fetch("/.netlify/functions/qp-search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imageBase64: img.base64, mimeType: img.mimeType, filename: file.name }),
        });
        var data = await r.json();
        if (!r.ok) throw new Error(data.error || "Photo search failed");
        var ext = data.extracted || {};
        var ident = [
          ext.subjectName ? "Subject: " + ext.subjectName : null,
          ext.subjectCode ? "Code: " + ext.subjectCode : null,
          ext.branch ? "Branch: " + ext.branch : null,
          ext.confidence !== undefined ? "OCR Confidence: " + Math.round(ext.confidence * 100) + "%" : null,
        ].filter(Boolean).join(" | ");
        renderResults(data.papers || [], ident + (data.papers && data.papers.length ? " — Matching archived papers:" : " — " + (data.note || "No matching archived papers found.")));
      } catch (err) {
        statusEl.textContent = err.message || "Failed to analyze photo.";
      }
    });
  }

  // Hydrate Quick Links dynamically from PostgreSQL when available
  fetch("/.netlify/functions/qp-search?mode=quicklinks")
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (data) {
      if (!data || !data.configured || !data.quickLinks || !data.quickLinks.length) return;
      var grid = document.getElementById("quick-links-grid");
      if (!grid) return;
      grid.innerHTML = "";
      data.quickLinks.slice(0, 24).forEach(function (ql) {
        var a = document.createElement("a");
        a.className = "ql-item";
        a.href = ql.destination_url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        var st = document.createElement("strong");
        st.textContent = ql.label;
        var sm = document.createElement("small");
        sm.textContent = (ql.category || "link") + (ql.requires_auth ? " • login required" : "") + (ql.is_outdated ? " • outdated" : "");
        a.appendChild(st);
        a.appendChild(sm);
        grid.appendChild(a);
      });
    })
    .catch(function () {});
});
