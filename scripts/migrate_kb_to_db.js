#!/usr/bin/env node
/*
 * Migrate the full website knowledge base (data/kb/* + docs manifests) into
 * Neon Postgres: normalized tables for documents/chunks/pages/faculty/cards/
 * entity groups, plus `kb_snapshots` holding each built dataset verbatim so
 * the runtime can load identical structures from the DB (file fallback kept).
 *
 * Usage: node scripts/migrate_kb_to_db.js   (DATABASE_URL from env or .env)
 * Idempotent: truncates kb_* tables and reloads from the current KB build.
 * The connection string value is never printed.
 */
"use strict";

// Operator machine's local DNS resolver times out for *.neon.tech; resolve
// those hosts via public resolvers (hostname/SNI unchanged).
const dns = require("dns");
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const origLookup = dns.lookup;
dns.lookup = (hostname, options, cb) => {
  if (typeof options === "function") { cb = options; options = {}; }
  if (String(hostname).includes("neon.tech")) {
    dns.resolve4(hostname, (err, addrs) => {
      if (err) return cb(err);
      if (options && options.all) return cb(null, [{ address: addrs[0], family: 4 }]);
      return cb(null, addrs[0], 4);
    });
  } else {
    return origLookup(hostname, options, cb);
  }
};

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

function loadEnvValue(name) {
  if (process.env[name]) return process.env[name];
  const candidates = [
    path.join(ROOT, ".env"),
    path.join(ROOT, "..", "aitam-chatbot", ".env"),
  ];
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, "utf8");
      const m = text.match(new RegExp(`^${name}=(.*)$`, "m"));
      if (m) return m[1].trim().replace(/^["']|["']$/g, "");
    } catch (_) {}
  }
  return "";
}

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
}
function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}
function validDateOrNull(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const DDL = `
create table if not exists public.kb_snapshots (
  name text primary key,
  payload text not null,
  bytes int not null default 0,
  built_at timestamptz not null default now()
);
alter table public.kb_snapshots add column if not exists sha256 text;
create table if not exists public.dataset_sync_state (
  dataset text primary key,
  version text,
  counts jsonb not null default '{}'::jsonb,
  status text not null default 'ok',
  synced_at timestamptz not null default now()
);
create table if not exists public.kb_documents (
  url text primary key,
  title text,
  kind text,
  section text,
  content_type text,
  extractor text,
  hash text,
  source_parent text,
  text_chars int,
  page_count int,
  fetched_at timestamptz,
  doc_text text,
  payload jsonb not null default '{}'::jsonb
);
create table if not exists public.kb_chunks (
  id bigserial primary key,
  doc_url text,
  doc_title text,
  section text,
  chunk_index int,
  page int,
  chunk_text text not null,
  search_vector tsvector generated always as (to_tsvector('english', chunk_text)) stored
);
create index if not exists kb_chunks_search_gin on public.kb_chunks using gin (search_vector);
create index if not exists kb_chunks_doc_url_idx on public.kb_chunks (doc_url);
create table if not exists public.kb_pages (
  url text primary key,
  title text,
  section text,
  page_text text,
  payload jsonb not null default '{}'::jsonb
);
create table if not exists public.kb_cards (
  id text,
  kind text,
  title text,
  url text,
  section text,
  payload jsonb not null default '{}'::jsonb
);
create index if not exists kb_cards_id_idx on public.kb_cards (id);
create table if not exists public.kb_faculty (
  employee_id text,
  name text,
  department text,
  department_name text,
  designation text,
  email text,
  profile_url text,
  payload jsonb not null default '{}'::jsonb
);
create index if not exists kb_faculty_name_idx on public.kb_faculty (lower(name));
create table if not exists public.kb_entities (
  group_name text primary key,
  payload jsonb not null default '{}'::jsonb
);
`;

async function insertMany(client, sqlPrefix, rows, chunk = 100) {
  let done = 0;
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    const params = [];
    const tuples = slice.map((row) =>
      `(${row.map((v) => { params.push(v); return `$${params.length}`; }).join(",")})`,
    );
    await client.query(`${sqlPrefix} ${tuples.join(",")}`, params);
    done += slice.length;
    if (done % 2000 < chunk) console.log(`  ...${done} rows`);
  }
  return done;
}

(async () => {
  const databaseUrl = loadEnvValue("DATABASE_URL");
  if (!databaseUrl) {
    console.error("ERROR: DATABASE_URL not found (env or local .env).");
    process.exit(1);
  }
  const { Pool } = require("pg");
  const needsSsl = !/localhost|127\.0\.0\.1/i.test(databaseUrl);
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: needsSsl ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 60000,
    statement_timeout: 600000,
  });
  const client = await pool.connect();
  try {
    console.log("connected. applying KB schema...");
    await client.query(DDL);

    const docs = readJson("data/kb/docs.json");
    const documents = Array.isArray(docs.documents) ? docs.documents : [];
    const chunks = Array.isArray(docs.chunks) ? docs.chunks : [];
    const pages = readJson("data/kb/pages.json");
    const cards = readJson("data/kb/cards.json");
    const entities = readJson("data/kb/entities.json");
    console.log(`loaded: documents=${documents.length} chunks=${chunks.length} pages=${pages.length} cards=${cards.length} faculty=${(entities.faculty || []).length}`);

    await client.query("BEGIN");
    await client.query(
      "truncate public.kb_chunks, public.kb_documents, public.kb_pages, public.kb_cards, public.kb_faculty, public.kb_entities, public.kb_snapshots restart identity cascade",
    );

    // kb_documents (+ payload = row without text)
    const docRows = documents.map((d) => {
      const { text, ...rest } = d;
      return [
        String(d.url || ""),
        d.title || null,
        d.kind || null,
        d.section || null,
        d.contentType || null,
        d.extractor || null,
        d.hash || null,
        d.sourceParent || null,
        typeof d.textChars === "number" ? d.textChars : null,
        typeof d.pages === "number" ? d.pages : Array.isArray(d.pageTexts) ? d.pageTexts.length : null,
        validDateOrNull(d.fetchedAt),
        text || "",
        JSON.stringify(rest),
      ];
    }).filter((r) => r[0]);
    const nDocs = await insertMany(
      client,
      `insert into public.kb_documents
         (url, title, kind, section, content_type, extractor, hash, source_parent,
          text_chars, page_count, fetched_at, doc_text, payload) values`,
      docRows,
    );
    console.log("kb_documents inserted:", nDocs);

    // kb_chunks
    const chunkRows = chunks.map((c) => [
      c.url || null,
      c.title || null,
      c.section || null,
      typeof c.idx === "number" ? c.idx : null,
      typeof c.page === "number" ? c.page : null,
      String(c.text || ""),
    ]);
    const nChunks = await insertMany(
      client,
      `insert into public.kb_chunks (doc_url, doc_title, section, chunk_index, page, chunk_text) values`,
      chunkRows,
    );
    console.log("kb_chunks inserted:", nChunks);

    // kb_pages
    const pageRows = pages.map((p) => [
      String(p.url || p.id || ""),
      p.title || null,
      p.section || null,
      p.text || "",
      JSON.stringify(p),
    ]).filter((r) => r[0]);
    console.log("kb_pages inserted:", await insertMany(
      client,
      `insert into public.kb_pages (url, title, section, page_text, payload) values`,
      pageRows,
    ));

    // kb_cards
    const cardRows = cards.map((c) => [
      c.id != null ? String(c.id) : null,
      c.kind || null,
      c.title || null,
      c.url || null,
      c.section || null,
      JSON.stringify(c),
    ]);
    console.log("kb_cards inserted:", await insertMany(
      client,
      `insert into public.kb_cards (id, kind, title, url, section, payload) values`,
      cardRows,
    ));

    // kb_faculty
    const facRows = (entities.faculty || []).map((f) => [
      f.employeeId || null,
      f.name || null,
      f.department || null,
      f.departmentName || null,
      f.designation || null,
      (f.profile && f.profile.email) || f.email || null,
      f.profileUrl || null,
      JSON.stringify(f),
    ]);
    console.log("kb_faculty inserted:", await insertMany(
      client,
      `insert into public.kb_faculty (employee_id, name, department, department_name, designation, email, profile_url, payload) values`,
      facRows,
    ));

    // kb_entities (each top-level group except faculty, stored separately)
    const groupRows = [];
    for (const [group, value] of Object.entries(entities)) {
      if (group === "faculty") continue;
      groupRows.push([group, JSON.stringify(value)]);
    }
    console.log("kb_entities inserted:", await insertMany(
      client,
      `insert into public.kb_entities (group_name, payload) values`,
      groupRows,
    ));

    // kb_snapshots: every built dataset verbatim (raw file text)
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
    for (const [name, rel] of SNAPSHOTS) {
      let payload = "";
      try { payload = readText(rel); } catch (_) { continue; }
      const sha = require("crypto").createHash("sha256").update(payload, "utf8").digest("hex");
      await client.query(
        "insert into public.kb_snapshots (name, payload, bytes, built_at, sha256) values ($1,$2,$3,now(),$4)",
        [name, payload, Buffer.byteLength(payload, "utf8"), sha],
      );
      console.log(`snapshot ${name}: ${payload.length} chars`);
    }

    // Dataset version + parity evidence for the operational health check.
    const manifest = (() => { try { return readJson("data/kb/MANIFEST.json"); } catch (_) { return {}; } })();
    const counts = {
      documents: nDocs,
      chunks: nChunks,
      pages: pageRows.length,
      cards: cardRows.length,
      faculty: facRows.length,
      entities: groupRows.length,
      snapshots: SNAPSHOTS.length,
    };
    await client.query(
      `insert into public.dataset_sync_state (dataset, version, counts, status, synced_at)
       values ('kb', $1, $2::jsonb, 'ok', now())
       on conflict (dataset) do update
         set version = excluded.version, counts = excluded.counts,
             status = 'ok', synced_at = now()`,
      [String(manifest.builtAt || new Date().toISOString()), JSON.stringify(counts)],
    );

    await client.query("COMMIT");
    console.log("KB MIGRATION COMPLETE");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("KB MIGRATION FAILED:", String((err && err.message) || err).slice(0, 500));
    process.exitCode = 1;
  } finally {
    try { client.release(); } catch (_) {}
    await pool.end().catch(() => {});
  }
})();
