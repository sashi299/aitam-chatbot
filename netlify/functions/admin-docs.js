const crypto = require("crypto");
const { hasDatabase, query, withTx } = require("./lib/db");
const { hasR2, presignGet, presignPut, sanitizeFilename } = require("./lib/r2");
const {
  hasStaticCatalogue,
  staticStatusOverview,
  staticDocuments,
} = require("./lib/static-catalogue");

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function checkAdmin(event) {
  const secret = (process.env.ADMIN_SECRET || "").trim();
  if (!secret) return { ok: false, code: 503, error: "ADMIN_SECRET is not configured on server" };
  const auth = (event.headers && (event.headers.authorization || event.headers.Authorization)) || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  if (!safeEqual(token, secret)) return { ok: false, code: 401, error: "Unauthorized" };
  return { ok: true };
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
    body: JSON.stringify(body),
  };
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: { "Access-Control-Allow-Methods": "GET, POST, OPTIONS" }, body: "" };
  const auth = checkAdmin(event);
  if (!auth.ok) return json(auth.code, { error: auth.error });

  // The static catalogue is the free production path: read-only monitoring is
  // still fully available without PostgreSQL/R2.
  if (!hasDatabase()) {
    if (!hasStaticCatalogue()) return json(503, { error: "No catalogue is available yet (static build missing and DATABASE_URL is not configured)" });
    if (event.httpMethod === "GET") {
      const qs = event.queryStringParameters || {};
      const view = qs.view || "overview";
      if (view === "overview") return json(200, staticStatusOverview());
      if (view === "documents") return json(200, staticDocuments(qs.q || "", qs.status || ""));
      if (view === "revisions") return json(200, { revisions: [], mode: "static" });
      return json(400, { error: "Unknown view" });
    }
    if (event.httpMethod === "POST") {
      return json(503, {
        error: "Static catalogue mode is read-only. Re-run the scheduled ingestion workflow to rebuild the catalogue.",
        mode: "static",
      });
    }
    return json(405, { error: "Method not allowed" });
  }

  try {
    if (event.httpMethod === "GET") {
      const qs = event.queryStringParameters || {};
      const view = qs.view || "overview";

      if (view === "overview") {
        const [counts, lastSync, archives, failedJobs, reviewDocs, dupDocs, audits] = await Promise.all([
          query(`
            select
              count(*) filter (where is_deleted = false) as total_docs,
              count(*) filter (where is_deleted = false and doc_kind = 'question_paper') as total_qps,
              count(*) filter (where is_deleted = false and classification_status = 'classified') as classified_docs,
              count(*) filter (where is_deleted = false and classification_status in ('unclassified','needs_review','conflicting')) as review_queue,
              count(*) filter (where is_deleted = false and is_duplicate = true) as duplicate_docs
            from public.documents
          `),
          query(`select * from public.sync_runs order by started_at desc limit 1`),
          query(`select * from public.archives order by id desc limit 100`),
          query(`select * from public.processing_jobs where status in ('failed','dead_letter','running','pending') order by id desc limit 50`),
          query(`
            select id, original_filename, title, doc_kind, programme, branch, academic_year, regulation,
                   student_year, semester, exam_type, subject_name, subject_code,
                   classification_status, conflict_notes, ocr_confidence, page_count
            from public.documents
            where is_deleted = false and classification_status in ('unclassified','needs_review','conflicting')
            order by id desc limit 80
          `),
          query(`
            select id, original_filename, source_url, archive_member_path, sha256, duplicate_of_id
            from public.documents
            where is_deleted = false and is_duplicate = true
            order by id desc limit 80
          `),
          query(`select * from public.admin_audit_logs order by id desc limit 40`),
        ]);
        return json(200, {
          mode: "database",
          counts: counts.rows[0],
          lastSync: lastSync.rows[0] || null,
          archives: archives.rows,
          jobs: failedJobs.rows,
          reviewQueue: reviewDocs.rows,
          duplicates: dupDocs.rows,
          auditLogs: audits.rows,
        });
      }

      if (view === "documents") {
        const q = (qs.q || "").trim();
        const status = (qs.status || "").trim();
        const params = [];
        const where = ["is_deleted = false"];
        if (status) {
          params.push(status);
          where.push(`classification_status = $${params.length}`);
        }
        if (q) {
          params.push(`%${q}%`);
          where.push(`(original_filename ilike $${params.length} or coalesce(subject_name,'') ilike $${params.length} or coalesce(subject_code,'') ilike $${params.length})`);
        }
        const docsRes = await query(
          `select id, archive_id, doc_kind, original_filename, title, source_url, r2_original_key,
                  programme, branch, academic_year, regulation, student_year, semester, exam_type,
                  subject_name, subject_code, exam_date, page_count, ocr_confidence,
                  classification_status, conflict_notes, is_duplicate, version, updated_at
           from public.documents
           where ${where.join(" and ")}
           order by updated_at desc limit 100`,
          params
        );
        const rows = await Promise.all(
          docsRes.rows.map(async (d) => ({
            ...d,
            previewUrl: hasR2() && d.r2_original_key ? await presignGet(d.r2_original_key) : null,
          }))
        );
        return json(200, { mode: "database", documents: rows });
      }

      if (view === "revisions" && qs.documentId) {
        const revs = await query(
          `select * from public.document_revisions where document_id = $1 order by version desc`,
          [Number(qs.documentId)]
        );
        return json(200, { revisions: revs.rows });
      }

      return json(400, { error: "Unknown view" });
    }

    if (event.httpMethod === "POST") {
      const body = JSON.parse(event.body || "{}");
      const action = body.action;

      if (action === "update_metadata") {
        const docId = Number(body.documentId);
        if (!docId) return json(400, { error: "documentId required" });
        const allowedFields = [
          "doc_kind", "programme", "branch", "academic_year", "regulation",
          "student_year", "semester", "exam_type", "subject_name", "subject_code",
          "exam_date", "title", "classification_status", "is_outdated", "conflict_notes",
        ];
        const updated = await withTx(async (client) => {
          const curRes = await client.query(`select * from public.documents where id = $1`, [docId]);
          const current = curRes.rows[0];
          if (!current) throw new Error("Document not found");

          await client.query(
            `insert into public.document_revisions (document_id, version, changed_by, change_reason, snapshot)
             values ($1, $2, 'admin', $3, $4::jsonb)`,
            [docId, current.version, body.reason || "Admin metadata update", JSON.stringify(current)]
          );

          const sets = ["metadata_source = 'admin'", "version = version + 1"];
          const params = [];
          for (const f of allowedFields) {
            if (Object.prototype.hasOwnProperty.call(body.fields || {}, f)) {
              params.push(body.fields[f]);
              sets.push(`${f} = $${params.length}`);
            }
          }
          params.push(docId);
          const upRes = await client.query(
            `update public.documents set ${sets.join(", ")} where id = $${params.length} returning *`,
            params
          );
          await client.query(
            `insert into public.admin_audit_logs (actor, action, entity_type, entity_id, details)
             values ('admin', 'edit_metadata', 'document', $1, $2::jsonb)`,
            [docId, JSON.stringify({ fields: body.fields || {}, reason: body.reason || "" })]
          );
          return upRes.rows[0];
        });
        return json(200, { document: updated });
      }

      if (action === "delete_document" || action === "restore_document") {
        const docId = Number(body.documentId);
        const del = action === "delete_document";
        await withTx(async (client) => {
          await client.query(
            `update public.documents set is_deleted = $1, deleted_at = ${del ? "now()" : "null"}, deleted_by = ${del ? "'admin'" : "null"} where id = $2`,
            [del, docId]
          );
          await client.query(
            `insert into public.admin_audit_logs (actor, action, entity_type, entity_id, details)
             values ('admin', $1, 'document', $2, $3::jsonb)`,
            [action, docId, JSON.stringify({ reason: body.reason || "" })]
          );
        });
        return json(200, { ok: true });
      }

      if (action === "reprocess_document") {
        const docId = Number(body.documentId);
        await withTx(async (client) => {
          await client.query(
            `insert into public.processing_jobs (job_type, document_id, priority) values ('reprocess_document', $1, 10)`,
            [docId]
          );
          await client.query(
            `insert into public.admin_audit_logs (actor, action, entity_type, entity_id) values ('admin', 'reprocess', 'document', $1)`,
            [docId]
          );
        });
        return json(200, { queued: true });
      }

      if (action === "trigger_discovery") {
        await withTx(async (client) => {
          await client.query(
            `insert into public.processing_jobs (job_type, priority) values ('discover_site', 5)`
          );
          await client.query(
            `insert into public.admin_audit_logs (actor, action, entity_type) values ('admin', 'trigger_sync', 'site')`
          );
        });
        return json(200, { queued: true });
      }

      if (action === "presign_upload") {
        if (!hasR2()) return json(503, { error: "Cloudflare R2 credentials not configured" });
        const safe = sanitizeFilename(body.filename || "upload.pdf", "upload.pdf");
        const r2Key = `uploads/admin/${Date.now()}-${crypto.randomUUID().slice(0, 8)}/${safe}`;
        const uploadUrl = await presignPut(r2Key, body.contentType || "application/octet-stream");
        return json(200, { r2Key, uploadUrl, filename: safe });
      }

      if (action === "complete_upload") {
        const r2Key = String(body.r2Key || "");
        const filename = sanitizeFilename(body.filename || "upload.pdf");
        if (!r2Key.startsWith("uploads/admin/")) return json(400, { error: "Invalid r2Key" });
        await withTx(async (client) => {
          await client.query(
            `insert into public.processing_jobs (job_type, payload, priority) values ('process_upload', $1::jsonb, 10)`,
            [JSON.stringify({ r2Key, filename, hint: body.hint || "" })]
          );
          await client.query(
            `insert into public.admin_audit_logs (actor, action, entity_type, details) values ('admin', 'upload', 'upload', $1::jsonb)`,
            [JSON.stringify({ r2Key, filename })]
          );
        });
        return json(200, { queued: true });
      }

      return json(400, { error: "Unsupported action" });
    }

    return json(405, { error: "Method not allowed" });
  } catch (err) {
    console.error("admin-docs error:", err.message);
    return json(500, { error: err.message || "Admin request failed" });
  }
};
