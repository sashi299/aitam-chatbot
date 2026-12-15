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
// Duplicate identity uses the exam-session metadata that defines a paper
// (programme, subject, branch set, academic year, regulation, student
// year/semester slot, exam type, exam date and paper SET). Page count and
// the original filename are deliberately NOT part of identity: the same
// SET-1 paper is archived both as a compact 1-page question paper and as a
// longer solution-annotated rendering (e.g. 20ECT202 Nov-2025: 1 vs 8
// pages), and those must collapse to one student-facing document. Two
// different exam sessions, slots or sets therefore stay separate, while
// duplicate renderings of the same session/set collapse.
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

function normName(v) {
  return upper(v).replace(/[^A-Z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Canonical paper-set key: "1", "I", "SET-1" and "Set 1" are the same set;
 * a missing/unknown set stays "" so Set-1 vs Set-2 papers are never merged
 * just because one record failed to capture its set label.
 */
function setKey(p = {}) {
  const raw = upper(p.set != null ? p.set : p.paperSet != null ? p.paperSet : p.paper_set);
  if (!raw || raw === "UNKNOWN" || raw === "NULL") return "";
  const cleaned = raw.replace(/^SET[\s\-_]*/, "").trim();
  const roman = { I: "1", II: "2", III: "3", IV: "4", V: "5" };
  return roman[cleaned] || cleaned;
}

function identityKey(p = {}) {
  const code = upper(p.subjectCode) || normName(p.subjectName || p.title);
  const branchKey = branchesOf(p).sort().join("/");
  return [
    upper(p.programme),
    code,
    branchKey,
    upper(p.academicYear),
    upper(p.regulation),
    upper(p.studentYear),
    upper(p.semester),
    upper(p.examType),
    upper(p.examDate),
    setKey(p),
  ].join("|");
}

function classificationRank(p = {}) {
  const s = upper(p.classificationStatus);
  if (s === "CLASSIFIED") return 0;
  if (s === "NEEDS_REVIEW") return 1;
  if (s === "CONFLICTING") return 2;
  if (s === "UNCLASSIFIED") return 3;
  return 4;
}

function imageCountOf(p = {}) {
  const fromPages = Array.isArray(p.pages)
    ? p.pages.filter((pg) => pg && (pg.imageUrl || pg.thumbUrl)).length
    : 0;
  return fromPages || (Array.isArray(p.pageImageUrls) ? p.pageImageUrls.length : 0);
}

function effectivePageCount(p = {}) {
  const n = Number(p.pageCount || (Array.isArray(p.pages) ? p.pages.length : 0) || 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Keeper preference between two renderings of the same paper: keep the
 * most specific scope, then a rendering whose page images are complete,
 * then a classified record, then the COMPACT question paper (solution-
 * annotated copies inflate the page count), then higher confidence/score.
 */
function isBetterPaper(a, b) {
  const sa = SCOPE_RANK[a.scope] == null ? 3 : SCOPE_RANK[a.scope];
  const sb = SCOPE_RANK[b.scope] == null ? 3 : SCOPE_RANK[b.scope];
  if (sa !== sb) return sa < sb;

  const aComplete = imageCountOf(a) > 0 && imageCountOf(a) >= effectivePageCount(a) ? 1 : 0;
  const bComplete = imageCountOf(b) > 0 && imageCountOf(b) >= effectivePageCount(b) ? 1 : 0;
  if (aComplete !== bComplete) return aComplete > bComplete;

  const ca = classificationRank(a);
  const cb = classificationRank(b);
  if (ca !== cb) return ca < cb;

  const pa = effectivePageCount(a) > 0 ? effectivePageCount(a) : Number.POSITIVE_INFINITY;
  const pb = effectivePageCount(b) > 0 ? effectivePageCount(b) : Number.POSITIVE_INFINITY;
  if (pa !== pb) return pa < pb;

  const confA = Number(a.ocrConfidence || a.classificationConfidence || 0);
  const confB = Number(b.ocrConfidence || b.classificationConfidence || 0);
  if (confA !== confB) return confA > confB;

  const scoreA = Number(a.score || 0);
  const scoreB = Number(b.score || 0);
  if (scoreA !== scoreB) return scoreA > scoreB;

  return String(a.id || "") < String(b.id || "");
}

/** Collapse duplicate renderings of the same paper, keeping the best copy. */
function dedupePapers(list = []) {
  const best = new Map();
  for (const p of list) {
    const key = identityKey(p);
    const existing = best.get(key);
    if (!existing || isBetterPaper(p, existing)) best.set(key, p);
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
  setKey,
  dedupePapers,
  isBetterPaper,
  sortPapers,
  sourceFields,
  decoratePaper,
  countScopes,
  SCOPE_RANK,
};
