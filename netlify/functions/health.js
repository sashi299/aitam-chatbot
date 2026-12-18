// Operational health check (read-only, no secrets).
//
// Reports whether the deployed build and the database are the same dataset
// version AND whether the knowledge base is complete and healthy: loader,
// version, last sync, counts/coverage (pages, cards, faculty, programmes,
// departments, leadership, contacts, R&D), question-paper count/version,
// DB staleness and crawled challenge-page contamination.
// Only counts, versions and timestamps are exposed — never credentials,
// SQL or user data.

const { hasDatabase, query } = require("./lib/db");
const KB = require("./lib/knowledge");
const path = require("path");
const fs = require("fs");

const CHALLENGE_RE =
  /one moment,?\s*please|just a moment|checking your browser|please wait while your request is being verified|verify you are human|cf-browser-verification|challenge-platform|attention required!?\s*\|\s*cloudflare|ray id:\s*[a-f0-9]{8,}/i;

// Hard floors below which a KB can never be considered healthy.
const FLOORS = {
  pages: 50,
  cards: 100,
  faculty: 100,
  programmes: 10,
  departments: 8,
  leadership: 5,
  contacts: 5,
};

const DB_STALE_HOURS = Math.max(1, Number(process.env.HEALTH_DB_STALE_HOURS || 48));
const QP_STALE_HOURS = Math.max(1, Number(process.env.HEALTH_QP_STALE_HOURS || 168));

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

function readJsonFile(p) {
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (_) {}
  return null;
}

function findKbDir() {
  const candidates = [];
  let cur = __dirname;
  for (let i = 0; i < 6; i++) {
    candidates.push(path.join(cur, "data", "kb"));
    candidates.push(path.join(cur, "..", "..", "data", "kb"));
    candidates.push(path.join(cur, "..", "..", "..", "data", "kb"));
    cur = path.join(cur, "..");
  }
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, "MANIFEST.json"))) return dir;
    } catch (_) {}
  }
  return null;
}

function readCatalogue() {
  const candidates = [];
  let cur = __dirname;
  for (let i = 0; i < 6; i++) {
    candidates.push(path.join(cur, "data", "catalogue.json"));
    candidates.push(path.join(cur, "..", "..", "data", "catalogue.json"));
    candidates.push(path.join(cur, "..", "..", "..", "data", "catalogue.json"));
    cur = path.join(cur, "..");
  }
  for (const p of candidates) {
    const c = readJsonFile(p);
    if (c) return c;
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

function isChallengeText(s) {
  return CHALLENGE_RE.test(String(s || ""));
}

function challengeInCore(core, pages) {
  let pagesHit = 0;
  let cardsHit = 0;
  const samples = [];
  const sample = (kind, label) => {
    if (samples.length < 3) samples.push({ kind, label: String(label || "").slice(0, 120) });
  };
  if (Array.isArray(pages)) {
    for (const p of pages) {
      if (!p) continue;
      if (
        isChallengeText(p.title) ||
        isChallengeText(p.url) ||
        isChallengeText(String(p.text || "").slice(0, 4000))
      ) {
        pagesHit += 1;
        sample("page", p.url || p.title);
      }
    }
  }
  const cards = core && Array.isArray(core.cards) ? core.cards : [];
  for (const c of cards) {
    if (!c) continue;
    if (
      isChallengeText(c.title) ||
      isChallengeText(c.summary) ||
      isChallengeText(c.url) ||
      isChallengeText(String(c.text || "").slice(0, 1000))
    ) {
      cardsHit += 1;
      sample("card", c.url || c.title);
    }
  }
  return { pages: pagesHit, cards: cardsHit, samples };
}

function ageHours(iso) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (Date.now() - t) / 3600000);
}

function coverageReport(kbStats, manifest, core, pages) {
  const m = manifest || {};
  const manifestCounts = {
    pages: Number(m.pages || 0),
    cards: Number(m.cards || 0),
    faculty: Number(m.faculty || 0),
    programmes: Number(m.programs || 0),
    departments: Number(m.departments || 0),
    leadership: Number(m.leadership || 0),
    contacts: Number(m.contacts || 0),
    research: Boolean(m.research),
  };
  const loadedCounts = {
    pages: Array.isArray(pages) ? pages.length : manifestCounts.pages,
    cards: kbStats && kbStats.loaded ? Number(kbStats.cards || 0) : 0,
    faculty: kbStats && kbStats.loaded ? Number(kbStats.faculty || 0) : 0,
    programmes: kbStats && kbStats.loaded ? Number(kbStats.programmes || 0) : 0,
    departments: kbStats && kbStats.loaded ? Number(kbStats.departments || 0) : 0,
    leadership: kbStats && kbStats.loaded ? Number(kbStats.leadership || 0) : 0,
    contacts: kbStats && kbStats.loaded ? Number(kbStats.contacts || 0) : 0,
    research: Boolean(kbStats && kbStats.loaded && kbStats.research),
  };
  const problems = [];
  for (const [field, min] of Object.entries(FLOORS)) {
    if (manifestCounts[field] < min) problems.push(`manifest ${field}=${manifestCounts[field]} below floor ${min}`);
    if (loadedCounts[field] < min) problems.push(`loaded ${field}=${loadedCounts[field]} below floor ${min}`);
  }
  if (manifestCounts.pages < 50) problems.push("manifest pages missing");
  if (!loadedCounts.research) problems.push("R&D category missing from loaded KB");
  return { manifest: manifestCounts, loaded: loadedCounts, floors: FLOORS, ok: problems.length === 0, problems };
}

exports.handler = async () => {
  const checkedAt = new Date().toISOString();
  const commit =
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    process.env.VITE_GIT_COMMIT_SHA ||
    null;
  const kbDir = findKbDir();
  const manifest = (kbDir && readJsonFile(path.join(kbDir, "MANIFEST.json"))) || {};
  const pages = kbDir ? readJsonFile(path.join(kbDir, "pages.json")) : null;
  const catalogue = readCatalogue();

  let kbStats = (() => {
    try { return KB.stats(); } catch (_) { return null; }
  })();
  if (!kbStats || !kbStats.loaded) {
    try { await KB.warm(); kbStats = KB.stats(); } catch (_) {}
  }
  const core = (() => {
    try { return KB.getCore(); } catch (_) { return null; }
  })();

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
  const kbSyncAgeHours = kbState ? ageHours(kbState.synced_at) : null;
  const kbDbStale = kbSyncAgeHours != null && kbSyncAgeHours > DB_STALE_HOURS;
  const kbVersionStale = kbFresh === false;

  const coverage = coverageReport(kbStats, manifest, core, pages);
  const challenge = challengeInCore(core, pages);
  const challengeDetected = challenge.pages + challenge.cards > 0;

  // Question-paper archive expectations from the bundled catalogue.
  const cataloguePapers = catalogue && Array.isArray(catalogue.papers) ? catalogue.papers.length : null;
  const catalogueVersion =
    (catalogue && ((catalogue.stats && catalogue.stats.generatedAt) || catalogue.generatedAt || catalogue.version)) || null;
  const qpDbCount = qpState && qpState.counts
    ? Number(qpState.counts.total != null ? qpState.counts.total : qpState.counts.documents || 0)
    : null;
  const qpVersionMatch =
    !db.available || !qpState || !catalogueVersion ? null : String(qpState.version) === String(catalogueVersion);
  const qpCountMatch =
    !db.available || !qpState || cataloguePapers == null ? null : qpDbCount === cataloguePapers;
  const qpSyncAgeHours = qpState ? ageHours(qpState.synced_at) : null;
  const qpDbStale = qpSyncAgeHours != null && qpSyncAgeHours > QP_STALE_HOURS;

  const warnings = [];
  const kbWarnings = [];
  const qpWarnings = [];

  if (!hasDatabase()) warnings.push("DATABASE_URL not configured: bundled KB files are used.");
  if (kbStats && kbStats.error) kbWarnings.push(`KB loader error: ${String(kbStats.error).slice(0, 160)}`);
  if (!kbStats || !kbStats.loaded) kbWarnings.push("KB failed to load: serving an empty/degraded knowledge base.");
  if (!kbDir) kbWarnings.push("Bundled KB directory (data/kb) was not found.");
  if (!coverage.ok) {
    for (const p of coverage.problems.slice(0, 8)) kbWarnings.push(`KB coverage: ${p}.`);
  }
  if (challengeDetected) {
    kbWarnings.push(
      `Challenge/anti-bot content detected in KB (pages=${challenge.pages}, cards=${challenge.cards}) — dataset is contaminated.`
    );
  }
  if (db.available && !kbState) kbWarnings.push("kb dataset has never been synchronized.");
  if (kbVersionStale) kbWarnings.push("KB snapshot version differs from the deployed bundle (DB stale).");
  if (kbDbStale) {
    kbWarnings.push(
      `KB DB snapshot last synced ${Math.round(kbSyncAgeHours)}h ago (stale threshold ${DB_STALE_HOURS}h).`
    );
  }
  if (kbState && kbState.status && kbState.status !== "ok") {
    kbWarnings.push(`kb sync status is ${kbState.status}.`);
  }
  if (kbStats && kbStats.dbDown) {
    kbWarnings.push("KB snapshot database unavailable; bundled files are being served.");
  } else if (hasDatabase() && kbStats && kbStats.loaded && kbStats.source !== "postgres") {
    kbWarnings.push("KB is being served from bundled files instead of PostgreSQL snapshots.");
  }
  if (db.available && kbState && kbState.counts) {
    const c = kbState.counts;
    if (Number(c.cards != null ? c.cards : -1) >= 0 && coverage.manifest.cards && Number(c.cards) < coverage.manifest.cards) {
      kbWarnings.push(`KB DB cards ${c.cards} < bundled manifest cards ${coverage.manifest.cards}.`);
    }
    if (Number(c.faculty != null ? c.faculty : -1) >= 0 && coverage.manifest.faculty && Number(c.faculty) < coverage.manifest.faculty) {
      kbWarnings.push(`KB DB faculty ${c.faculty} < bundled manifest faculty ${coverage.manifest.faculty}.`);
    }
    if (Number(c.pages != null ? c.pages : -1) >= 0 && coverage.manifest.pages && Number(c.pages) < coverage.manifest.pages) {
      kbWarnings.push(`KB DB pages ${c.pages} < bundled manifest pages ${coverage.manifest.pages}.`);
    }
  }
  if (!db.available && hasDatabase()) {
    warnings.push("Database health query failed: dataset_sync_state unavailable.");
  }

  if (db.available && !qpState) qpWarnings.push("qp dataset has never been synchronized.");
  if (qpState && qpState.status && qpState.status !== "ok") qpWarnings.push(`qp sync status is ${qpState.status}.`);
  if (qpVersionMatch === false) qpWarnings.push("QP dataset version differs from the bundled catalogue (DB stale).");
  if (qpCountMatch === false) {
    qpWarnings.push(`QP DB count ${qpDbCount == null ? "missing" : qpDbCount} != bundled catalogue ${cataloguePapers}.`);
  }
  if (qpDbStale) {
    qpWarnings.push(`QP DB snapshot last synced ${Math.round(qpSyncAgeHours)}h ago (stale threshold ${QP_STALE_HOURS}h).`);
  }

  warnings.push(...kbWarnings, ...qpWarnings);

  // The "DATABASE_URL not configured" note lives in warnings (not kbWarnings),
  // so any kbWarning is a genuine KB problem.
  const kbHealthy = Boolean(kbStats && kbStats.loaded) && coverage.ok && !challengeDetected && !kbVersionStale;
  const degraded = warnings.length > 0 || !kbHealthy;
  const status = degraded ? "degraded" : hasDatabase() && db.available ? "ok" : "static-fallback";

  return json(200, {
    status,
    degraded,
    healthy: !degraded,
    checkedAt,
    deployment: {
      commit,
      environment: process.env.VERCEL_ENV || process.env.NODE_ENV || "unknown",
      region: process.env.VERCEL_REGION || null,
    },
    kb: {
      bundledBuiltAt,
      bundledCounts: kbStats || null,
      lastSync: kbState ? kbState.synced_at : null,
      syncAgeHours: kbSyncAgeHours == null ? null : Number(kbSyncAgeHours.toFixed(2)),
      dbVersion: kbState ? kbState.version : null,
      dbSyncedAt: kbState ? kbState.synced_at : null,
      dbCounts: kbState ? kbState.counts : null,
      fresh: kbFresh,
      stale: Boolean(kbVersionStale || kbDbStale),
      loader: (kbStats && kbStats.source) || (hasDatabase() ? "db-first" : "bundled-files"),
      fallbackUsed: Boolean(
        (kbStats && kbStats.source && kbStats.source !== "postgres") ||
          (kbStats && kbStats.dbDown)
      ),
      coverage,
      quality: {
        ok: coverage.ok && !challengeDetected && Boolean(kbStats && kbStats.loaded),
        challengeDetected,
        challengePages: challenge.pages,
        challengeCards: challenge.cards,
        challengeSamples: challenge.samples,
        research: Boolean(kbStats && kbStats.research),
      },
      warnings: kbWarnings,
    },
    qp: {
      source: hasDatabase() ? "postgres" : "static-catalogue",
      catalogueVersion,
      catalogueCount: cataloguePapers,
      dbVersion: qpState ? qpState.version : null,
      dbSyncedAt: qpState ? qpState.synced_at : null,
      syncAgeHours: qpSyncAgeHours == null ? null : Number(qpSyncAgeHours.toFixed(2)),
      dbCounts: qpState ? qpState.counts : null,
      dbTotal: qpDbCount,
      versionMatch: qpVersionMatch,
      countMatch: qpCountMatch,
      stale: Boolean(qpDbStale || qpVersionMatch === false),
      warnings: qpWarnings,
    },
    database: { configured: hasDatabase(), reachable: db.available },
    warnings,
  });
};
