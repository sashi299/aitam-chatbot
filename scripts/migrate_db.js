#!/usr/bin/env node
/*
 * One-shot migration: static QP catalogue (data/catalogue.json) -> PostgreSQL.
 *
 * Default mode is DRY-RUN (no DB contact): validates the catalogue->schema
 * mapping and prints counts. Pass --apply (and a DATABASE_URL) to execute:
 * applies supabase/migrations/0001_aitam_qp_schema.sql, truncates the
 * catalogue tables, then bulk-inserts archives, documents and pages.
 *
 * DATABASE_URL is read from the environment, else from a local .env file
 * in the repository root. The value is never printed.
 *
 * Assets stay on GitHub Pages (aitam-qp-data): documents.source_url is the
 * per-paper PDF downloadUrl, document_pages.r2_*_key columns hold the public
 * image/thumb URLs. No R2 bucket is required for this path.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const APPLY = process.argv.includes("--apply");

function loadEnvValue(name) {
  if (process.env[name] && process.env[name].trim()) return process.env[name].trim();
  const candidates = [path.join(ROOT, ".env")];
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, "utf8");
      for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^\s*([^#=\s]+)\s*=\s*(.*)$/);
        if (m && m[1] === name) {
          const v = m[2].trim().replace(/^["']|["']$/g, "");
          if (v) return v;
        }
      }
    } catch (_) {}
  }
  return "";
}

function str(v, fallback = "unknown") {
  const s = v === null || v === undefined ? "" : String(v).trim();
  return s || fallback;
}
function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function countOf(v) {
  if (Array.isArray(v)) return v.length;
  return num(v, 0);
}
function branchOf(p) {
  if (Array.isArray(p.branches) && p.branches.length) return p.branches.join("/");
  return str(p.branch);
}
function classificationOf(p) {
  const allowed = ["classified", "needs_review", "conflicting", "unclassified"];
  return allowed.includes(p.classificationStatus) ? p.classificationStatus : "unclassified";
}
function paperSetOf(p) {
  const raw = String(p.set == null ? "" : p.set).trim().toUpperCase().replace(/^SET[\s\-_]*/, "");
  if (!raw || raw === "UNKNOWN") return null;
  return { I: "1", II: "2", III: "3", IV: "4", V: "5" }[raw] || raw;
}

const catalogue = JSON.parse(fs.readFileSync(path.join(ROOT, "data/catalogue.json"), "utf8"));
const papers = Array.isArray(catalogue.papers) ? catalogue.papers : [];
const archives = Array.isArray(catalogue.archives) ? catalogue.archives : [];
const totalPages = papers.reduce((n, p) => n + (Array.isArray(p.pages) ? p.pages.length : 0), 0);

console.log("catalogue keys:", Object.keys(catalogue).join(", "));
console.log(`archives: ${archives.length}  papers: ${papers.length}  pages: ${totalPages}`);
console.log("sample archive:", JSON.stringify(archives[0] || {}).slice(0, 400));
console.log("sample paper branch/status:", branchOf(papers[0] || {}), "/", (papers[0] || {}).classificationStatus);

if (!APPLY) {
  console.log("\nDRY-RUN only. Re-run with --apply and DATABASE_URL set to migrate.");
  process.exit(0);
}

const databaseUrl = loadEnvValue("DATABASE_URL");
if (!databaseUrl) {
  console.error("ERROR: DATABASE_URL not found. Paste it into the local .env (never in chat), then re-run with --apply.");
  process.exit(1);
}

const { Pool } = require("pg");
const needsSsl = !/localhost|127\.0\.0\.1/i.test(databaseUrl);
const pool = new Pool({
  connectionString: databaseUrl,
  ssl: needsSsl ? { rejectUnauthorized: false } : false,
  connectionTimeoutMillis: 30000,
});

async function insertMany(client, sqlPrefix, rows, chunk = 200) {
  let done = 0;
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    const params = [];
    const tuples = slice.map((row) => {
      const ph = row.map((v) => {
        params.push(v);
        return `$${params.length}`;
      });
      return `(${ph.join(",")})`;
    });
    await client.query(`${sqlPrefix} ${tuples.join(",")}`, params);
    done += slice.length;
  }
  return done;
}

(async () => {
  const client = await pool.connect();
  try {
    console.log("connected. applying schema...");
    const schemaSql = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/0001_aitam_qp_schema.sql"),
      "utf8",
    );
    await client.query(schemaSql);

    // Provenance columns (idempotent): keep the official college/examination
    // URLs separate from the asset host that actually serves the PDF.
    await client.query(`
      alter table public.documents add column if not exists official_source_page_url text;
      alter table public.documents add column if not exists official_source_pdf_url text;
      alter table public.documents add column if not exists official_archive_url text;
      alter table public.documents add column if not exists asset_pdf_url text;
      alter table public.documents add column if not exists source_pdf_path text;
      alter table public.documents add column if not exists paper_set text;
      alter table public.documents add column if not exists source_page_start integer;
      alter table public.documents add column if not exists source_page_end integer;
      alter table public.archives add column if not exists official_source_page_url text;
      create index if not exists documents_branch_slot_idx
        on public.documents (upper(branch), upper(student_year), upper(semester));
      create index if not exists documents_subject_code_idx on public.documents (upper(subject_code));
    `);

    await client.query("BEGIN");
    await client.query(
      "truncate public.document_pages, public.document_revisions, public.processing_jobs, public.documents, public.archives, public.quick_links restart identity cascade",
    );

    // archives
    const archiveRows = archives.map((a) => [
      str(a.url, ""),
      str(a.filename, "archive.zip"),
      a.sourcePageUrl || null,
      str(a.branch),
      str(a.regulation),
      a.exam ? String(a.exam) : null,
      "zip",
      a.sha256 || null,
      num(a.bytes, null),
      "downloaded",
      a.extractStatus === "successful" ? "successful" : "partial",
      countOf(a.pdfs) + countOf(a.images),
      countOf(a.pdfs),
      countOf(a.images),
      countOf(a.dups),
      0,
      a.errors && String(a.errors).length ? String(a.errors).slice(0, 500) : null,
    ]);
    const insA = await insertMany(
      client,
      `insert into public.archives
         (source_url, original_filename, source_page_url, branch, regulation, exam_label,
          file_type, sha256, byte_size, download_status, extraction_status,
          files_found, pdfs_found, images_found, duplicates_found, unclassified_count, error_message)
       values`,
      archiveRows,
    );
    console.log("archives inserted:", insA);

    const idRes = await client.query("select id, source_url, original_filename from public.archives");
    const archiveIdByUrl = new Map(idRes.rows.map((r) => [r.source_url, r.id]));
    const archiveIdByFile = new Map(idRes.rows.map((r) => [r.original_filename, r.id]));

    // documents
    const docRows = papers.map((p) => {
      const notes =
        p.reviewNotes && String(p.reviewNotes).trim()
          ? String(p.reviewNotes).slice(0, 500)
          : null;
      const assetPdfUrl = p.downloadUrl || (/github\.io|githubusercontent\.com/i.test(str(p.sourceUrl, "")) ? p.sourceUrl : "");
      const officialPage = p.sourcePageUrl || null;
      const officialArchive =
        p.sourceUrl && /adityatekkali\.edu\.in/i.test(p.sourceUrl) ? p.sourceUrl : null;
      return [
        archiveIdByUrl.get(p.sourceUrl) || archiveIdByFile.get(p.archiveFilename) || null,
        "question_paper",
        str(p.originalFilename, "paper.pdf"),
        p.sourcePdf || null,
        officialPage,
        str(assetPdfUrl || p.sourceUrl, ""),
        null,
        str(p.programme),
        branchOf(p),
        str(p.academicYear),
        str(p.regulation),
        str(p.studentYear),
        str(p.semester),
        str(p.examType),
        p.subjectName || null,
        p.subjectCode || null,
        p.examDate || null,
        p.title || null,
        num(p.pageCount, Array.isArray(p.pages) ? p.pages.length : 0),
        "",
        0,
        num(p.classificationConfidence, 0),
        classificationOf(p),
        notes,
        "auto",
        officialPage,
        p.sourcePdfUrl || null,
        officialArchive,
        assetPdfUrl || null,
        p.sourcePdf || null,
        paperSetOf(p),
        num(p.sourcePageNumberStart, null),
        num(p.sourcePageNumberEnd, null),
      ];
    });
    const insD = await insertMany(
      client,
      `insert into public.documents
         (archive_id, doc_kind, original_filename, archive_member_path, source_page_url,
          source_url, r2_original_key, programme, branch, academic_year, regulation,
          student_year, semester, exam_type, subject_name, subject_code, exam_date, title,
          page_count, ocr_text, ocr_confidence, classification_confidence,
          classification_status, conflict_notes, metadata_source,
          official_source_page_url, official_source_pdf_url, official_archive_url,
          asset_pdf_url, source_pdf_path, paper_set, source_page_start, source_page_end)
       values`,
      docRows,
    );
    console.log("documents inserted:", insD);

    // document_pages (URLs stored in r2_*_key columns; assets on GitHub Pages)
    const pageRes = await client.query(
      "select id, source_url from public.documents order by id",
    );
    const docIdByUrl = new Map(pageRes.rows.map((r) => [r.source_url, r.id]));
    const pageRows = [];
    for (const p of papers) {
      const docId = docIdByUrl.get(str(p.downloadUrl || p.sourceUrl, ""));
      if (!docId || !Array.isArray(p.pages)) continue;
      for (const pg of p.pages) {
        if (!pg.imageUrl) continue;
        pageRows.push([
          docId,
          num(pg.pageNumber, pageRows.length + 1),
          pg.imageUrl,
          pg.thumbUrl || pg.imageUrl,
          num(pg.width, null),
          num(pg.height, null),
        ]);
      }
    }
    const insP = await insertMany(
      client,
      `insert into public.document_pages
         (document_id, page_number, r2_image_key, r2_thumb_key, width, height)
       values`,
      pageRows,
    );
    console.log("document_pages inserted:", insP);

    // Dataset version bookkeeping shared by both sync jobs.
    await client.query(`
      create table if not exists public.dataset_sync_state (
        dataset text primary key,
        version text,
        counts jsonb not null default '{}'::jsonb,
        status text not null default 'ok',
        synced_at timestamptz not null default now()
      );
    `);

    // Duplicate classification (idempotent): one document per exam session +
    // paper SET. The same SET-1 paper archived as a compact question paper
    // and as a longer solution-annotated copy (different page counts) is one
    // document — the compact classified rendering is the keeper. Different
    // sessions, slots or sets stay separate. Page count / source filename are
    // deliberately not part of the identity.
    await client.query(
      "update public.documents set is_duplicate = false, duplicate_of_id = null where is_duplicate or duplicate_of_id is not null",
    );
    const dupRes = await client.query(`
      with ranked as (
        select id,
               first_value(id) over w as keeper,
               row_number() over w as rn
        from public.documents
        where is_deleted = false
        window w as (
          partition by upper(coalesce(programme,'')),
                       upper(coalesce(nullif(subject_code,''), coalesce(subject_name,''))),
                       upper(coalesce(branch,'')), upper(coalesce(academic_year,'')),
                       upper(coalesce(regulation,'')), upper(coalesce(student_year,'')),
                       upper(coalesce(semester,'')), upper(coalesce(exam_type,'')),
                       upper(coalesce(exam_date,'')), coalesce(paper_set,'')
          order by case classification_status
                     when 'classified' then 0 when 'needs_review' then 1
                     when 'conflicting' then 2 when 'unclassified' then 3 else 4 end,
                   case when coalesce(page_count,0) > 0 then page_count else 1000000000 end,
                   coalesce(classification_confidence,0) desc, id
        )
      )
      update public.documents d
         set is_duplicate = true, duplicate_of_id = r.keeper
        from ranked r
       where d.id = r.id and r.rn > 1
      returning d.id
    `);
    console.log("duplicate documents marked:", dupRes.rowCount);

    // Parity assertions: a truncated or partially loaded dataset must abort
    // the transaction instead of becoming the live one.
    const verify = await client.query(`
      select count(*)::int as total,
             count(*) filter (where is_duplicate)::int as duplicates,
             count(*) filter (where official_source_page_url is not null)::int as official_pages,
             count(*) filter (where asset_pdf_url is not null)::int as asset_pdfs,
             count(distinct branch)::int as branches
      from public.documents
    `);
    const v = verify.rows[0] || {};
    console.log("verification:", JSON.stringify(v));
    if (Number(v.total) !== papers.length) {
      throw new Error(`document count mismatch: db=${v.total} catalogue=${papers.length}`);
    }
    if (Number(v.asset_pdfs) !== papers.length) {
      throw new Error(`asset URL coverage mismatch: db=${v.asset_pdfs} papers=${papers.length}`);
    }

    const version = (catalogue.stats && catalogue.stats.generatedAt) || catalogue.generatedAt || new Date().toISOString();
    await client.query(
      `insert into public.dataset_sync_state (dataset, version, counts, status, synced_at)
       values ('qp', $1, $2::jsonb, 'ok', now())
       on conflict (dataset) do update
         set version = excluded.version, counts = excluded.counts,
             status = 'ok', synced_at = now()`,
      [version, JSON.stringify(v)],
    );

    await client.query(
      `insert into public.sync_runs
         (trigger_source, status, archives_discovered, archives_downloaded, archives_extracted,
          pdfs_extracted, papers_indexed, completed_at)
       values ('catalogue-migration', 'completed', $1, $2, $2, $3, $4, now())`,
      [archives.length, archives.length, insD, insD],
    );

    await client.query("COMMIT");
    console.log("MIGRATION COMPLETE");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("MIGRATION FAILED:", String(err && err.message || err).slice(0, 400));
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end().catch(() => {});
  }
})();
