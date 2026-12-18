#!/usr/bin/env node
/*
 * Database parity verification (CI + manual).
 *
 * Compares the datasets committed in this repository with what PostgreSQL
 * actually holds, using content hashes and row counts — a successful SQL
 * connection or a pushed commit is NOT proof of synchronization.
 *
 * Usage:
 *   node scripts/verify_sync.js            # both datasets
 *   node scripts/verify_sync.js --kb       # knowledge base only
 *   node scripts/verify_sync.js --qp       # question papers only
 *
 * Exit code 1 when anything is missing/stale/mismatched. Never prints
 * DATABASE_URL or any credential.
 */
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { validateKb } = require("./lib/kb_quality");

const ROOT = path.resolve(__dirname, "..");
const ARGS = process.argv.slice(2);
const CHECK_KB = !ARGS.includes("--qp");
const CHECK_QP = !ARGS.includes("--kb");

const SNAPSHOTS = [
  ["docs", "data/kb/docs.json"],
  ["index", "data/kb/index.json"],
  ["cards", "data/kb/cards.json"],
  ["entities", "data/kb/entities.json"],
  ["pages", "data/kb/pages.json"],
  ["pdf_catalog", "data/kb/pdf_catalog.json"],
  ["file_catalog", "data/kb/file_catalog.json"],
  ["manifest", "data/kb/MANIFEST.json"],
  ["sitemap", "data/kb/sitemap.txt"],
  ["source_manifest", "docs/source_manifest.json"],
  ["coverage_report", "docs/coverage_report.json"],
];

function loadEnv(name) {
  if (process.env[name] && process.env[name].trim()) return process.env[name].trim();
  const file = path.join(ROOT, ".env");
  try {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([^#=\s]+)\s*=\s*(.*)$/);
      if (m && m[1] === name) return m[2].trim().replace(/^["']|["']$/g, "");
    }
  } catch (_) {}
  return "";
}

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function readJson(rel, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8")); } catch (_) { return fallback; }
}

const problems = [];
const evidence = {};

(async () => {
  const url = loadEnv("DATABASE_URL");
  if (!url) {
    console.error("ERROR: DATABASE_URL is not configured for this environment.");
    process.exit(1);
  }
  const { Pool } = require(path.join(ROOT, "node_modules", "pg"));
  const pool = new Pool({
    connectionString: url,
    ssl: /localhost|127\.0\.0\.1/i.test(url) ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 30000,
    statement_timeout: 120000,
  });

  try {
    if (CHECK_KB) {
      const manifest = readJson("data/kb/MANIFEST.json", {});
      const docs = readJson("data/kb/docs.json", { documents: [], chunks: [] });
      const rows = (await pool.query("select name, sha256, bytes from public.kb_snapshots")).rows;
      const byName = new Map(rows.map((r) => [r.name, r]));
      const missing = [];
      const mismatched = [];
      for (const [name, rel] of SNAPSHOTS) {
        let text;
        try { text = fs.readFileSync(path.join(ROOT, rel), "utf8"); } catch (_) { continue; }
        const row = byName.get(name);
        if (!row) { missing.push(name); continue; }
        if (row.sha256 && row.sha256 !== sha256(text)) mismatched.push(name);
      }
      const counts = (await pool.query(`
        select
          (select count(*) from public.kb_documents)::int documents,
          (select count(*) from public.kb_chunks)::int chunks,
          (select count(*) from public.kb_pages)::int pages,
          (select count(*) from public.kb_cards)::int cards,
          (select count(*) from public.kb_faculty)::int faculty,
          (select count(*) from public.kb_entities)::int entities,
          (select count(*) from public.kb_snapshots)::int snapshots
      `)).rows[0];
      // Local quality gate first: never migrate/verify parity for a degraded
      // local dataset.
      const localValidation = validateKb({
        manifest,
        entities: readJson("data/kb/entities.json", {}),
        pages: readJson("data/kb/pages.json", []),
        cards: readJson("data/kb/cards.json", []),
      });
      if (!localValidation.ok) {
        for (const e of localValidation.errors) problems.push(`local KB quality gate: ${e}`);
      }
      evidence.kb = {
        sourceBuiltAt: manifest.builtAt || null,
        quality: localValidation.checks,
        local: {
          documents: (docs.documents || []).length,
          chunks: (docs.chunks || []).length,
          snapshots: SNAPSHOTS.length,
        },
        db: counts,
        missingSnapshots: missing,
        hashMismatches: mismatched,
      };
      if (missing.length) problems.push(`KB snapshots missing in DB: ${missing.join(", ")}`);
      if (mismatched.length) problems.push(`KB snapshot content differs: ${mismatched.join(", ")}`);
      if (Number(counts.documents) < (docs.documents || []).length) {
        problems.push(`kb_documents ${counts.documents} < local ${(docs.documents || []).length}`);
      }
      if (Number(counts.chunks) < (docs.chunks || []).length) {
        problems.push(`kb_chunks ${counts.chunks} < local ${(docs.chunks || []).length}`);
      }
      if (Number(counts.pages) < Number(manifest.pages || 0)) {
        problems.push(`kb_pages ${counts.pages} < manifest ${manifest.pages}`);
      }
      if (Number(counts.cards) < Number(manifest.cards || 0)) {
        problems.push(`kb_cards ${counts.cards} < manifest ${manifest.cards}`);
      }
      if (Number(counts.faculty) < Number(manifest.faculty || 0)) {
        problems.push(`kb_faculty ${counts.faculty} < manifest ${manifest.faculty}`);
      }
      const kbState = (await pool.query(
        "select dataset, version, status, synced_at, counts from public.dataset_sync_state where dataset = 'kb'",
      )).rows[0];
      evidence.kb.syncState = kbState || null;
      if (!kbState) {
        problems.push("dataset_sync_state has no kb row.");
      } else {
        if (kbState.status !== "ok") problems.push(`dataset_sync_state kb status=${kbState.status}`);
        if (manifest.builtAt && String(kbState.version) !== String(manifest.builtAt)) {
          problems.push(
            `dataset_sync_state kb version ${kbState.version} != manifest builtAt ${manifest.builtAt}`,
          );
        }
        const sc = kbState.counts || {};
        for (const key of ["cards", "pages", "faculty"]) {
          if (Number(sc[key]) !== Number(counts[key])) {
            problems.push(`dataset_sync_state kb counts.${key} ${sc[key]} != table count ${counts[key]}`);
          }
        }
      }
    }

    if (CHECK_QP) {
      const catalogue = readJson("data/catalogue.json", { papers: [], archives: [] });
      const papers = catalogue.papers || [];
      const archives = catalogue.archives || [];
      const pages = papers.reduce((n, p) => n + (Array.isArray(p.pages) ? p.pages.length : 0), 0);
      const counts = (await pool.query(`
        select
          (select count(*) from public.documents where is_deleted = false)::int documents,
          (select count(*) from public.documents where is_deleted = false and is_duplicate)::int duplicates,
          (select count(*) from public.archives)::int archives,
          (select count(*) from public.document_pages)::int pages,
          (select count(*) from public.documents where official_source_page_url is not null)::int official_pages,
          (select count(*) from public.documents where asset_pdf_url is not null)::int asset_pdfs
      `)).rows[0];
      evidence.qp = {
        sourceGeneratedAt: (catalogue.stats && catalogue.stats.generatedAt) || catalogue.generatedAt || null,
        local: { documents: papers.length, archives: archives.length, pages },
        db: counts,
      };
      if (Number(counts.documents) !== papers.length) {
        problems.push(`QP documents ${counts.documents} != catalogue ${papers.length}`);
      }
      if (Number(counts.archives) !== archives.length) {
        problems.push(`QP archives ${counts.archives} != catalogue ${archives.length}`);
      }
      if (Number(counts.pages) !== pages) {
        problems.push(`QP document_pages ${counts.pages} != catalogue ${pages}`);
      }
      if (Number(counts.asset_pdfs) !== papers.length) {
        problems.push(`asset URLs ${counts.asset_pdfs} != ${papers.length}`);
      }
    }

    const state = (await pool.query(
      "select dataset, version, status, synced_at, counts from public.dataset_sync_state order by dataset",
    )).rows;
    evidence.syncState = state;

    const out = { ok: problems.length === 0, problems, evidence };
    console.log(JSON.stringify(out, null, 1));
    if (problems.length) process.exitCode = 1;
  } catch (err) {
    console.error("VERIFY FAILED:", String((err && err.message) || err).slice(0, 300));
    process.exitCode = 1;
  } finally {
    await pool.end().catch(() => {});
  }
})();
