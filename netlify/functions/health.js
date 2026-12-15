// Operational health check (read-only, no secrets).
//
// Reports whether the deployed build and the database are the same dataset
// version, so a stale snapshot can never be served silently. Only counts,
// versions and timestamps are exposed — never credentials, SQL or user data.

const { hasDatabase, query } = require("./lib/db");
const KB = require("./lib/knowledge");
const path = require("path");
const fs = require("fs");

function json(statusCode, body, extraHeaders = {}) {
  return {
    statusCode,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  };
}

function readManifest() {
  const candidates = [];
  let cur = __dirname;
  for (let i = 0; i < 6; i++) {
    candidates.push(path.join(cur, "data", "kb", "MANIFEST.json"));
    candidates.push(path.join(cur, "..", "..", "..", "data", "kb", "MANIFEST.json"));
    cur = path.join(cur, "..");
  }
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (_) {}
  }
  return null;
}

async function readState() {
  if (!hasDatabase()) return { available: false, rows: [] };
  try {
    const res = await query(
      "select dataset, version, status, synced_at, counts from public.dataset_sync_state order by dataset",
      [],
      { queryTimeoutMs: 5000 }
    );
    return { available: true, rows: res.rows };
  } catch (err) {
    return { available: false, error: "dataset_sync_state unavailable", rows: [] };
  }
}

exports.handler = async () => {
  const checkedAt = new Date().toISOString();
  const commit =
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    process.env.VITE_GIT_COMMIT_SHA ||
    null;
  const manifest = readManifest() || {};
  let kbStats = (() => {
    try { return KB.stats(); } catch (_) { return null; }
  })();
  if (!kbStats || !kbStats.loaded) {
    try { await KB.warm(); kbStats = KB.stats(); } catch (_) {}
  }

  const db = await readState();
  const byDataset = {};
  for (const row of db.rows) byDataset[row.dataset] = row;

  const kbState = byDataset.kb || null;
  const qpState = byDataset.qp || null;
  const bundledBuiltAt = manifest.builtAt || null;

  // A deployed bundle newer than the DB snapshot means the API is reading an
  // older dataset; report it instead of silently serving stale content.
  const kbFresh =
    !db.available || !kbState || !bundledBuiltAt
      ? null
      : String(kbState.version) === String(bundledBuiltAt);

  const warnings = [];
  if (!hasDatabase()) warnings.push("DATABASE_URL not configured: bundled KB files are used.");
  if (db.available && !kbState) warnings.push("kb dataset has never been synchronized.");
  if (db.available && !qpState) warnings.push("qp dataset has never been synchronized.");
  if (kbFresh === false) warnings.push("KB snapshot version differs from the deployed bundle.");
  if (kbState && kbState.status && kbState.status !== "ok") {
    warnings.push(`kb sync status is ${kbState.status}.`);
  }
  if (kbStats && kbStats.dbDown) warnings.push("KB snapshot database unavailable; bundled files are being served.");
  else if (hasDatabase() && kbStats && kbStats.loaded && kbStats.source !== "postgres") {
    warnings.push("KB is being served from bundled files instead of PostgreSQL snapshots.");
  }

  const status = warnings.length ? (db.available ? "degraded" : "static-fallback") : "ok";

  return json(200, {
    status,
    checkedAt,
    deployment: {
      commit,
      environment: process.env.VERCEL_ENV || process.env.NODE_ENV || "unknown",
      region: process.env.VERCEL_REGION || null,
    },
    kb: {
      bundledBuiltAt,
      bundledCounts: kbStats || null,
      dbVersion: kbState ? kbState.version : null,
      dbSyncedAt: kbState ? kbState.synced_at : null,
      dbCounts: kbState ? kbState.counts : null,
      fresh: kbFresh,
      loader: (kbStats && kbStats.source) || (hasDatabase() ? "db-first" : "bundled-files"),
      fallbackUsed: Boolean(
        (kbStats && kbStats.source && kbStats.source !== "postgres") ||
          (kbStats && kbStats.dbDown)
      ),
    },
    qp: {
      dbVersion: qpState ? qpState.version : null,
      dbSyncedAt: qpState ? qpState.synced_at : null,
      dbCounts: qpState ? qpState.counts : null,
      source: hasDatabase() ? "postgres" : "static-catalogue",
    },
    database: { configured: hasDatabase(), reachable: db.available },
    warnings,
  });
};
