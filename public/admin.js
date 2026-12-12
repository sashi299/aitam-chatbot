(function () {
  var TOKEN_KEY = "aitam_admin_token";
  var loginCard = document.getElementById("login-card");
  var adminApp = document.getElementById("admin-app");
  var loginForm = document.getElementById("login-form");
  var loginErr = document.getElementById("login-err");
  var logoutBtn = document.getElementById("logout-btn");
  var editDlg = document.getElementById("edit-dialog");
  var revDlg = document.getElementById("rev-dialog");

  function getToken() { return sessionStorage.getItem(TOKEN_KEY) || ""; }
  function esc(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  async function api(path, opts) {
    opts = opts || {};
    var headers = Object.assign({ "Content-Type": "application/json", Authorization: "Bearer " + getToken() }, opts.headers || {});
    var r = await fetch("/.netlify/functions/admin-docs" + path, Object.assign({}, opts, { headers: headers }));
    var data = await r.json();
    if (!r.ok) throw new Error(data.error || "HTTP " + r.status);
    return data;
  }

  async function loadOverview() {
    var data = await api("?view=overview");
    var c = data.counts || {};
    document.getElementById("last-sync-label").textContent = data.lastSync
      ? "Last sync (" + data.lastSync.status + "): " + (data.lastSync.completed_at || data.lastSync.started_at)
      : "Last sync: no runs recorded yet";
    var grid = document.getElementById("stats-grid");
    grid.innerHTML = "";
    [
      ["Indexed Docs", c.total_docs || 0],
      ["Question Papers", c.total_qps || 0],
      ["Classified", c.classified_docs || 0],
      ["Needs Review / Unclassified", c.review_queue || 0],
      ["Duplicates Detected", c.duplicate_docs || 0],
    ].forEach(function (pair) {
      var d = document.createElement("div");
      d.className = "stat";
      d.innerHTML = "<small>" + pair[0] + "</small><strong>" + pair[1] + "</strong>";
      grid.appendChild(d);
    });

    var archTb = document.getElementById("archives-tbody");
    archTb.innerHTML = "";
    (data.archives || []).forEach(function (a) {
      var tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" + esc(a.original_filename) + "</td>" +
        "<td>" + esc(a.download_status) + " / " + esc(a.extraction_status) + "</td>" +
        "<td>" + Number(a.files_found || 0) + " / " + Number(a.pdfs_found || 0) + " / " + Number(a.images_found || 0) + " / " + Number(a.duplicates_found || 0) + " / " + Number(a.unclassified_count || 0) + "</td>" +
        "<td>" + esc(a.error_message || "—") + "</td>";
      archTb.appendChild(tr);
    });

    var aud = document.getElementById("audit-list");
    aud.innerHTML = "";
    (data.auditLogs || []).forEach(function (l) {
      var li = document.createElement("li");
      li.textContent = "[" + l.created_at + "] " + l.action + " (" + l.entity_type + " #" + (l.entity_id || "-") + ")";
      aud.appendChild(li);
    });
  }

  async function loadDocuments() {
    var q = encodeURIComponent(document.getElementById("doc-q").value.trim());
    var st = encodeURIComponent(document.getElementById("doc-status").value);
    var data = await api("?view=documents&q=" + q + "&status=" + st);
    var isStatic = data.mode === "static";
    var tb = document.getElementById("docs-tbody");
    tb.innerHTML = "";
    (data.documents || []).forEach(function (d) {
      var tr = document.createElement("tr");
      var actTd = document.createElement("td");
      actTd.className = "row";
      if (isStatic) {
        actTd.textContent = "read-only";
      } else {

      var editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "sec";
      editBtn.textContent = "Edit";
      editBtn.onclick = function () { openEdit(d); };

      var repBtn = document.createElement("button");
      repBtn.type = "button";
      repBtn.className = "sec";
      repBtn.textContent = "Reprocess";
      repBtn.onclick = async function () { await api("", { method: "POST", body: JSON.stringify({ action: "reprocess_document", documentId: d.id }) }); alert("Reprocess job queued"); };

      var revBtn = document.createElement("button");
      revBtn.type = "button";
      revBtn.className = "sec";
      revBtn.textContent = "History";
      revBtn.onclick = async function () {
        var r = await api("?view=revisions&documentId=" + d.id);
        document.getElementById("rev-body").textContent = JSON.stringify(r.revisions, null, 2);
        revDlg.showModal();
      };

      var delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "danger";
      delBtn.textContent = "Delete";
      delBtn.onclick = async function () {
        if (!confirm("Soft-delete document #" + d.id + "? Original file in R2 remains preserved.")) return;
        await api("", { method: "POST", body: JSON.stringify({ action: "delete_document", documentId: d.id }) });
        loadDocuments();
        loadOverview();
      };

      actTd.append(editBtn, repBtn, revBtn, delBtn);
      }
      tr.innerHTML =
        "<td>#" + Number(d.id) + "<br><small>v" + Number(d.version || 1) + "</small></td>" +
        "<td><strong>" + esc(d.subject_name || d.original_filename) + "</strong><br><small>" + esc(d.subject_code || "") + " • " + esc(d.original_filename) + "</small></td>" +
        "<td>" + esc(d.programme) + " / " + esc(d.branch) + " / " + esc(d.student_year) + "-" + esc(d.semester) + " / " + esc(d.regulation) + " / " + esc(d.academic_year) + "</td>" +
        "<td>" + esc(d.classification_status) + (d.conflict_notes ? "<br><small style='color:#b91c1c'>" + esc(d.conflict_notes) + "</small>" : "") + "</td>";
      tr.appendChild(actTd);
      tb.appendChild(tr);
    });
  }

  function openEdit(d) {
    document.getElementById("e-id").value = d.id;
    document.getElementById("e-prog").value = d.programme || "";
    document.getElementById("e-branch").value = d.branch || "";
    document.getElementById("e-ay").value = d.academic_year || "";
    document.getElementById("e-reg").value = d.regulation || "";
    document.getElementById("e-yr").value = d.student_year || "";
    document.getElementById("e-sem").value = d.semester || "";
    document.getElementById("e-exam").value = d.exam_type || "";
    document.getElementById("e-code").value = d.subject_code || "";
    document.getElementById("e-subj").value = d.subject_name || "";
    document.getElementById("e-status").value = d.classification_status || "classified";
    editDlg.showModal();
  }

  document.getElementById("edit-cancel").onclick = function () { editDlg.close(); };
  document.getElementById("edit-form").onsubmit = async function (e) {
    e.preventDefault();
    var id = Number(document.getElementById("e-id").value);
    await api("", {
      method: "POST",
      body: JSON.stringify({
        action: "update_metadata",
        documentId: id,
        fields: {
          programme: document.getElementById("e-prog").value,
          branch: document.getElementById("e-branch").value,
          academic_year: document.getElementById("e-ay").value,
          regulation: document.getElementById("e-reg").value,
          student_year: document.getElementById("e-yr").value,
          semester: document.getElementById("e-sem").value,
          exam_type: document.getElementById("e-exam").value,
          subject_code: document.getElementById("e-code").value,
          subject_name: document.getElementById("e-subj").value,
          classification_status: document.getElementById("e-status").value,
        },
      }),
    });
    editDlg.close();
    loadDocuments();
    loadOverview();
  };

  async function enterApp() {
    await loadOverview();
    await loadDocuments();
    loginCard.classList.add("hidden");
    adminApp.classList.remove("hidden");
    logoutBtn.classList.remove("hidden");
  }

  loginForm.onsubmit = async function (e) {
    e.preventDefault();
    loginErr.textContent = "";
    sessionStorage.setItem(TOKEN_KEY, document.getElementById("admin-token").value.trim());
    try { await enterApp(); } catch (err) { sessionStorage.removeItem(TOKEN_KEY); loginErr.textContent = err.message; }
  };

  logoutBtn.onclick = function () {
    sessionStorage.removeItem(TOKEN_KEY);
    adminApp.classList.add("hidden");
    logoutBtn.classList.add("hidden");
    loginCard.classList.remove("hidden");
  };

  document.getElementById("refresh-btn").onclick = function () { loadOverview(); loadDocuments(); };
  document.getElementById("sync-btn").onclick = async function () {
    try {
      await api("", { method: "POST", body: JSON.stringify({ action: "trigger_discovery" }) });
      alert("Full discovery sync job queued");
      loadOverview();
    } catch (err) {
      alert(err.message || "Sync is unavailable in this mode.");
    }
  };
  document.getElementById("doc-search-form").onsubmit = function (e) { e.preventDefault(); loadDocuments(); };

  document.getElementById("upload-form").onsubmit = async function (e) {
    e.preventDefault();
    var file = document.getElementById("upload-file").files[0];
    var hint = document.getElementById("upload-hint").value;
    var st = document.getElementById("upload-status");
    if (!file) return;
    st.textContent = "Requesting signed R2 upload URL...";
    try {
      var pre = await api("", { method: "POST", body: JSON.stringify({ action: "presign_upload", filename: file.name, contentType: file.type || "application/octet-stream" }) });
      st.textContent = "Uploading directly to Cloudflare R2...";
      var putRes = await fetch(pre.uploadUrl, { method: "PUT", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
      if (!putRes.ok) throw new Error("R2 upload failed: HTTP " + putRes.status);
      await api("", { method: "POST", body: JSON.stringify({ action: "complete_upload", r2Key: pre.r2Key, filename: pre.filename, hint: hint }) });
      st.textContent = "Uploaded to R2 (" + pre.r2Key + ") and queued for worker processing.";
      loadOverview();
    } catch (err) {
      st.textContent = err.message;
    }
  };

  if (getToken()) enterApp().catch(function () { sessionStorage.removeItem(TOKEN_KEY); });
})();
