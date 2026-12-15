// Question-paper scope, deduplication and source-provenance helpers.
//
// Shared by the Postgres path (qp-search.js) and the bundled static catalogue
// path (static-catalogue.js) so both classify results identically:
//
//   exact   -> the paper's branch list is exactly the requested branch
//   multi   -> a shared paper whose verified branch list includes the request
//   common  -> branch list is ALL (common to all branches), never "exact"
//   other   -> not applicable to the requested branch (filtered away)
//
// Duplicate identity uses the strongest metadata available on the paper
// record (subject, branch set, academic year, exam type, exam date, page
// count, original filename). Two different exam sessions therefore stay
// separate, while the same document uploaded in two archives collapses.
"use strict";

const GITHUB_ASSET_RE = /^https?:\/\/[^/]*(?:github\.io|githubusercontent\.com)\//i;
const AITAM_HOST_RE = /^https?:\/\/(?:[^/]*\.)?adityatekkali\.edu\.in\//i;

function upper(v) {
  return String(v == null ? "" : v).trim().toUpperCase();
}

function branchesOf(p = {}) {
  const list = Array.isArray(p.branches) ? p.branches : null;
  if (list && list.length) {
    return [...new Set(list.map(upper).filter(Boolean))];
  }
  const raw = upper(p.branch);
  if (!raw || raw === "UNKNOWN") return [];
  return [...new Set(raw.split(/[\/,;|]/).map((s) => s.trim()).filter(Boolean))];
}

/**
 * Classify one paper against the branch the student asked for.
 * A missing/ALL request keeps everything as "exact" so unrelated flows
 * (photo match, subject-code lookup) behave as before.
 */
function scopeOf(p, requestedBranch) {
  const want = upper(requestedBranch);
  if (!want || want === "ALL" || want === "UNKNOWN") return "exact";
  const list = branchesOf(p);
  if (!list.length) return "other";
  if (list.includes(want)) return list.length > 1 ? "multi" : "exact";
  if (list.includes("ALL")) return "common";
  return "other";
}

const SCOPE_RANK = { exact: 0, multi: 1, common: 2, other: 3 };

function identityKey(p = {}) {
  const code = upper(p.subjectCode) || upper(p.subjectName);
  const branchKey = branchesOf(p).sort().join("/");
  return [
    code,
    branchKey,
    upper(p.academicYear),
    upper(p.examType),
    upper(p.examDate),
    String(p.pageCount == null ? "" : p.pageCount),
    upper(p.originalFilename),
  ].join("|");
}

/** Collapse identical documents, keeping the most specific branch scope. */
function dedupePapers(list = []) {
  const best = new Map();
  for (const p of list) {
    const key = identityKey(p);
    const existing = best.get(key);
    if (!existing) {
      best.set(key, p);
      continue;
    }
    if (SCOPE_RANK[p.scope] < SCOPE_RANK[existing.scope]) best.set(key, p);
  }
  return [...best.values()];
}

function sortPapers(list = []) {
  return list.slice().sort((a, b) => {
    const sa = SCOPE_RANK[a.scope] == null ? 3 : SCOPE_RANK[a.scope];
    const sb = SCOPE_RANK[b.scope] == null ? 3 : SCOPE_RANK[b.scope];
    if (sa !== sb) return sa - sb;
    // Relevance first (subject match rank), so a focused subject lookup never
    // loses its best rows to alphabetical ordering.
    const ra = Number(a.score);
    const rb = Number(b.score);
    if (Number.isFinite(ra) || Number.isFinite(rb)) {
      const da = Number.isFinite(ra) ? ra : -Infinity;
      const db = Number.isFinite(rb) ? rb : -Infinity;
      if (da !== db) return db - da;
    }
    const ya = upper(a.academicYear);
    const yb = upper(b.academicYear);
    if (ya !== yb) return yb.localeCompare(ya);
    const ca = upper(a.subjectCode) || upper(a.subjectName);
    const cb = upper(b.subjectCode) || upper(b.subjectName);
    if (ca !== cb) return ca.localeCompare(cb);
    const da2 = upper(a.examDate);
    const db2 = upper(b.examDate);
    return db2.localeCompare(da2);
  });
}

function sourceFields(p = {}) {
  const assetCandidates = [p.assetPdfUrl, p.downloadUrl, p.sourceUrl].filter(Boolean);
  const assetPdfUrl =
    assetCandidates.find((u) => GITHUB_ASSET_RE.test(u)) ||
    (assetCandidates.find((u) => !AITAM_HOST_RE.test(u)) || null);

  // Official college/examination provenance only — never the GitHub host.
  const pageCandidates = [p.officialSourcePageUrl, p.sourcePageUrl].filter(Boolean);
  const officialSourcePageUrl =
    pageCandidates.find((u) => !GITHUB_ASSET_RE.test(u)) || null;

  const archiveCandidates = [p.officialArchiveUrl, p.sourceUrl].filter(Boolean);
  const officialArchiveUrl =
    archiveCandidates.find((u) => !GITHUB_ASSET_RE.test(u) && AITAM_HOST_RE.test(u)) || null;

  const officialSourcePdfUrl =
    p.officialSourcePdfUrl && !GITHUB_ASSET_RE.test(p.officialSourcePdfUrl)
      ? p.officialSourcePdfUrl
      : null;

  const pageImageUrls = (p.pages || []).map((pg) => pg && pg.imageUrl).filter(Boolean);
  const thumbnailUrls = (p.pages || [])
    .map((pg) => pg && (pg.thumbUrl || pg.imageUrl))
    .filter(Boolean);

  let sourceLabel = null;
  if (officialSourcePdfUrl) sourceLabel = "Official AITAM PDF";
  else if (assetPdfUrl) {
    sourceLabel = officialArchiveUrl
      ? "Archived PDF copy (AITAM exam archive)"
      : "Archived PDF copy";
  }

  return {
    officialSourcePageUrl,
    officialArchiveUrl,
    officialSourcePdfUrl,
    assetPdfUrl,
    pageImageUrls,
    thumbnailUrls,
    sourceLabel,
  };
}

/** Add scope + provenance without mutating the caller's object. */
function decoratePaper(p, requestedBranch) {
  const scope = scopeOf(p, requestedBranch);
  return {
    ...p,
    scope,
    matchType: scope === "other" ? p.matchType : scope,
    branches: branchesOf(p),
    ...sourceFields(p),
    sourceUrl: sourceFields(p).assetPdfUrl || p.sourceUrl || null,
    sourcePageUrl: sourceFields(p).officialSourcePageUrl || p.sourcePageUrl || null,
  };
}

function countScopes(list = []) {
  const counts = { exact: 0, multi: 0, common: 0, other: 0 };
  for (const p of list) {
    const s = p.scope || "other";
    counts[s] = (counts[s] || 0) + 1;
  }
  return {
    ...counts,
    // Branch-specific records (exclusive + shared) vs common-to-all records.
    exactCount: counts.exact + counts.multi,
    commonCount: counts.common,
    total: list.length,
  };
}

module.exports = {
  GITHUB_ASSET_RE,
  AITAM_HOST_RE,
  branchesOf,
  scopeOf,
  identityKey,
  dedupePapers,
  sortPapers,
  sourceFields,
  decoratePaper,
  countScopes,
  SCOPE_RANK,
};
