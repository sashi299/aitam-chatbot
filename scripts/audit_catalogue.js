#!/usr/bin/env node
/*
 * Repeatable catalogue data-quality audit.
 *
 * Reads data/catalogue.json (the record the API serves) and writes:
 *   docs/data_quality_report.json   machine-readable evidence
 *   docs/data_quality_report.md     human summary
 *
 * Exit code 1 when a hard problem is found (duplicate documents, missing
 * provenance, missing page assets), so CI can fail visibly instead of
 * publishing a degraded catalogue.
 *
 * Usage:
 *   node scripts/audit_catalogue.js            # audit + write report
 *   node scripts/audit_catalogue.js --quiet    # no stdout summary
 */
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const QUIET = process.argv.includes("--quiet");

function readJson(rel, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
  } catch (_) {
    return fallback;
  }
}

const up = (v) => String(v == null ? "" : v).trim().toUpperCase();
const isAitam = (u) => /^https?:\/\/(?:[^/]*\.)?adityatekkali\.edu\.in\//i.test(String(u || ""));
const isAsset = (u) => /^https?:\/\/(?:[^/]*github\.io|githubusercontent\.com)\//i.test(String(u || ""));

function branchesOf(p) {
  const list = Array.isArray(p.branches) ? p.branches : null;
  if (list && list.length) return [...new Set(list.map(up).filter(Boolean))].sort();
  const raw = up(p.branch);
  if (!raw || raw === "UNKNOWN") return [];
  return [...new Set(raw.split(/[\/,;|]/).map((s) => s.trim()).filter(Boolean))].sort();
}

function setKeyOf(p) {
  const raw = up(p.set != null ? p.set : p.paperSet).replace(/^SET[\s\-_]*/, "");
  if (!raw || raw === "UNKNOWN") return "";
  return { I: "1", II: "2", III: "3", IV: "4", V: "5" }[raw] || raw;
}

// One document per exam session + paper set. Page count and source filename
// are excluded: compact and solution-annotated renderings of the same
// session/set are duplicates even when their page counts differ.
function identityKey(p) {
  return [
    up(p.programme),
    up(p.subjectCode) || up(p.subjectName),
    branchesOf(p).join("/"),
    up(p.academicYear),
    up(p.regulation),
    up(p.studentYear),
    up(p.semester),
    up(p.examType),
    up(p.examDate),
    setKeyOf(p),
  ].join("|");
}

function slot(p) {
  return `${up(p.studentYear) || "?"}-${up(p.semester) || "?"}`;
}

const catalogue = readJson("data/catalogue.json", null);
if (!catalogue || !Array.isArray(catalogue.papers)) {
  console.error("ERROR: data/catalogue.json is missing or has no papers array");
  process.exit(1);
}

const papers = catalogue.papers;
const archives = Array.isArray(catalogue.archives) ? catalogue.archives : [];
const skips = Array.isArray(catalogue.skips) ? catalogue.skips : [];
const failures = Array.isArray(catalogue.failures) ? catalogue.failures : [];
const duplicates = Array.isArray(catalogue.duplicates) ? catalogue.duplicates : [];

const problems = [];

// --- provenance --------------------------------------------------------------
const missingOfficialPage = [];
const assetMislabeledAsOfficial = [];
const missingAsset = [];
const missingPages = [];
for (const p of papers) {
  if (!isAitam(p.sourcePageUrl)) missingOfficialPage.push(p.id);
  if (isAsset(p.sourcePageUrl)) assetMislabeledAsOfficial.push(p.id);
  const assetUrl = p.downloadUrl || p.sourceUrl;
  if (!isAsset(assetUrl)) missingAsset.push(p.id);
  if (!Array.isArray(p.pages) || p.pages.length === 0) missingPages.push(p.id);
}
if (missingOfficialPage.length) {
  problems.push(`${missingOfficialPage.length} papers have no official AITAM source page URL`);
}
if (assetMislabeledAsOfficial.length) {
  problems.push(`${assetMislabeledAsOfficial.length} papers use the asset host as their official source page`);
}
if (missingAsset.length) problems.push(`${missingAsset.length} papers have no asset PDF URL`);
if (missingPages.length) problems.push(`${missingPages.length} papers have no rendered page images`);

// --- duplicates ---------------------------------------------------------------
const groups = new Map();
for (const p of papers) {
  const key = identityKey(p);
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(p);
}
const duplicateGroups = [...groups.entries()].filter(([, list]) => list.length > 1);
const duplicateRows = duplicateGroups.reduce((n, [, list]) => n + list.length - 1, 0);
if (duplicateRows) {
  problems.push(`${duplicateRows} duplicate document rows in ${duplicateGroups.length} metadata-identity groups`);
}

// Same physical source PDF rendered twice with an identical page span.
const spanKey = (p) =>
  `${p.sourcePdf || ""}|${up(p.subjectCode)}|${p.sourcePageNumberStart}|${p.sourcePageNumberEnd}`;
const spanGroups = new Map();
for (const p of papers) {
  const key = spanKey(p);
  if (!spanGroups.has(key)) spanGroups.set(key, []);
  spanGroups.get(key).push(p);
}
const spanDuplicates = [...spanGroups.values()].filter((list) => list.length > 1).length;

// SHA-256 of the paper's own page text is not stored per paper; the archive
// hashes are, so record archive-level duplicate evidence instead.
const archiveHashes = new Map();
for (const a of archives) {
  if (!a.sha256) continue;
  if (!archiveHashes.has(a.sha256)) archiveHashes.set(a.sha256, []);
  archiveHashes.get(a.sha256).push(a.filename);
}
const duplicateArchives = [...archiveHashes.entries()].filter(([, list]) => list.length > 1);

// --- coverage -----------------------------------------------------------------
const branchSlot = new Map();
for (const p of papers) {
  const b = up(p.branch) || "UNKNOWN";
  const key = `${b}|${slot(p)}`;
  branchSlot.set(key, (branchSlot.get(key) || 0) + 1);
}
const branches = [...new Set(papers.map((p) => up(p.branch) || "UNKNOWN"))].sort();
const coverageMatrix = {};
for (const b of branches) {
  coverageMatrix[b] = {};
  for (const [key, count] of branchSlot) {
    const [bb, s] = key.split("|");
    if (bb === b) coverageMatrix[b][s] = count;
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  catalogueGeneratedAt: (catalogue.stats && catalogue.stats.generatedAt) || catalogue.generatedAt || null,
  catalogueVersion: catalogue.version || (catalogue.stats && catalogue.stats.catalogueVersion) || null,
  assetBase: catalogue.assetBase || null,
  counts: {
    papers: papers.length,
    archives: archives.length,
    pages: papers.reduce((n, p) => n + (Array.isArray(p.pages) ? p.pages.length : 0), 0),
    skips: skips.length,
    failures: failures.length,
    duplicateEntries: duplicates.length,
  },
  duplicates: {
    metadataIdentityGroups: duplicateGroups.length,
    duplicateRows,
    samePdfAndSpanGroups: spanDuplicates,
    duplicateArchiveHashes: duplicateArchives.length,
    groups: duplicateGroups.slice(0, 20).map(([key, list]) => ({
      key,
      ids: list.map((p) => p.id),
      sourcePdf: list.map((p) => p.sourcePdf),
    })),
  },
  provenance: {
    missingOfficialPage: missingOfficialPage.length,
    assetHostUsedAsOfficial: assetMislabeledAsOfficial.length,
    missingAsset: missingAsset.length,
    missingPages: missingPages.length,
  },
  coverage: {
    branches: branches.length,
    branchList: branches,
    byBranchAndSlot: coverageMatrix,
  },
  problems,
  ok: problems.length === 0,
};

fs.mkdirSync(path.join(ROOT, "docs"), { recursive: true });
fs.writeFileSync(
  path.join(ROOT, "docs/data_quality_report.json"),
  JSON.stringify(report, null, 2) + "\n",
  "utf8",
);

const md = [
  "# AITAM question-paper data-quality report",
  "",
  `Generated: ${report.generatedAt}`,
  `Catalogue built: ${report.catalogueGeneratedAt || "unknown"}`,
  `Result: **${report.ok ? "PASS" : "FAIL"}**`,
  "",
  "## Counts",
  "",
  `| Metric | Value |`,
  `| --- | --- |`,
  `| Papers | ${report.counts.papers} |`,
  `| Archives | ${report.counts.archives} |`,
  `| Rendered pages | ${report.counts.pages} |`,
  `| Skipped PDFs | ${report.counts.skips} |`,
  `| Failed PDFs | ${report.counts.failures} |`,
  `| Logged duplicate entries | ${report.counts.duplicateEntries} |`,
  "",
  "## Duplicates",
  "",
  `- Metadata-identity duplicate groups: ${report.duplicates.metadataIdentityGroups}`,
  `- Duplicate rows: ${report.duplicates.duplicateRows}`,
  `- Same PDF + same page span groups: ${report.duplicates.samePdfAndSpanGroups}`,
  `- Duplicate archive SHA-256 hashes: ${report.duplicates.duplicateArchiveHashes}`,
  "",
  "## Provenance",
  "",
  `- Missing official AITAM page: ${report.provenance.missingOfficialPage}`,
  `- Asset host mislabelled as official: ${report.provenance.assetHostUsedAsOfficial}`,
  `- Missing asset PDF: ${report.provenance.missingAsset}`,
  `- Missing page images: ${report.provenance.missingPages}`,
  "",
  "## Problems",
  "",
  ...(problems.length ? problems.map((p) => `- ${p}`) : ["- none"]),
  "",
];
fs.writeFileSync(path.join(ROOT, "docs/data_quality_report.md"), md.join("\n"), "utf8");

if (!QUIET) {
  console.log(JSON.stringify({ ok: report.ok, counts: report.counts, duplicates: report.duplicates, problems }, null, 1));
}

if (problems.length) process.exitCode = 1;
