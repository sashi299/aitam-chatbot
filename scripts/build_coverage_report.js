#!/usr/bin/env node
/**
 * Build docs/coverage_report.md + docs/coverage_report.json from crawl/KB data.
 *
 * CommonJS, zero external dependencies. Reads (when present):
 *   data/crawl/{manifest,pages,pdfs,failures,excluded}.json
 *   data/kb/{MANIFEST,cards,pages,docs,entities}.json
 * Falls back to data/college_data.json (legacy) when data/crawl/pages.json is
 * missing or empty.
 *
 * Deterministic: no timestamps from the clock, all URL lists sorted.
 * Safe: every field is optional; malformed/missing files are reported, never fatal.
 *
 * Run: node scripts/build_coverage_report.js
 */

"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const CRAWL = path.join(ROOT, "data", "crawl");
const KB = path.join(ROOT, "data", "kb");
const OUT_MD = path.join(ROOT, "docs", "coverage_report.md");
const OUT_JSON = path.join(ROOT, "docs", "coverage_report.json");

const SOURCE_STATUS = {};

/* ---------------- helpers ---------------- */

function readJson(relPath, fallback) {
  const abs = path.join(ROOT, relPath);
  try {
    if (!fs.existsSync(abs)) {
      SOURCE_STATUS[relPath] = "missing";
      return fallback;
    }
    const raw = fs.readFileSync(abs, "utf8");
    if (!raw.trim()) {
      SOURCE_STATUS[relPath] = "empty";
      return fallback;
    }
    const parsed = JSON.parse(raw);
    SOURCE_STATUS[relPath] = "present";
    return parsed;
  } catch (err) {
    SOURCE_STATUS[relPath] = "invalid (" + String(err.message || err).slice(0, 100) + ")";
    return fallback;
  }
}

function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function int(v) {
  const n = num(v);
  return n === null ? 0 : Math.round(n);
}

function fmt(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
  return String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function pct(part, total) {
  if (!total) return "—";
  return ((part / total) * 100).toFixed(1) + "%";
}

function sha1(s) {
  return crypto.createHash("sha1").update(String(s)).digest("hex");
}

function oneLine(s) {
  return String(s === null || s === undefined ? "" : s).replace(/\s+/g, " ").trim();
}

function mdCell(s, max) {
  let t = oneLine(s).replace(/\|/g, "\\|");
  const limit = max || 120;
  if (t.length > limit) t = t.slice(0, limit - 1).trimEnd() + "…";
  return t || "—";
}

function mdUrl(url) {
  return oneLine(url).replace(/\|/g, "\\|") || "—";
}

function shortTitle(title, url) {
  return oneLine(title) || oneLine(url);
}

function cleanPageText(p) {
  let t = String((p && p.text) || "").replace(/\uFFFD/g, "'").replace(/\s+/g, " ").trim();
  const title = oneLine(p && p.title);
  if (title && t.toLowerCase().startsWith(title.toLowerCase())) t = t.slice(title.length).trim();
  t = t.replace(/^(Home\s+|Quick Links\s+|Aitam \| Tekkali\s+)+/i, "").trim();
  return t;
}

function sectionForUrl(url, title) {
  const u = `${url || ""} ${title || ""}`.toLowerCase();
  if (/faculty\.php|faculty\//.test(u)) return "faculty";
  if (/principal|director|chairman|secretary|governingbody|boardofdirectors/.test(u)) return "leadership";
  if (/contact|footer/.test(u)) return "contact";
  if (/fee|onlinefeepayment/.test(u)) return "fees";
  if (/admission|cat-b|nri/.test(u)) return "admissions";
  if (/hostel/.test(u)) return "hostel";
  if (/transport/.test(u)) return "transport";
  if (/placement|tpc|recruit/.test(u)) return "placements";
  if (/library|lib/.test(u)) return "library";
  if (/btech|mtech|mba|mca|bba|bca|diploma|program|managementstudies|curriculum/.test(u)) return "programs";
  if (/departments|dept|cse|ece|eee|civil|mech|it\.php|csm|csd|csc|bsh/.test(u)) return "departments";
  if (/circular|notice|notification|event|news/.test(u)) return "circulars";
  if (/exam|result|timetable/.test(u)) return "examinations";
  if (/naac|nba|nirf|aicte|accreditation|autonomous|aqar/.test(u)) return "accreditation";
  if (/research|patent|publication|r&d|externalfunding/.test(u)) return "research";
  if (/hostel|sports|games|nss|ncc|safety|health|grievance|antiragging|wdc/.test(u)) return "campus";
  if (/iqac|committee|minutes|policy|governance|strategic/.test(u)) return "governance";
  if (/about|vision|mission|motto|institutional/.test(u)) return "about";
  if (/download|brochure|annualreport|audit|balance/.test(u)) return "downloads";
  if (/syllabus|regulation|curriculum/.test(u)) return "syllabus";
  return "general";
}

function basenameTitle(url) {
  try {
    const base = decodeURIComponent(String(url).split("/").pop() || "");
    return oneLine(base.replace(/\.pdf$/i, "").replace(/[_-]+/g, " "));
  } catch (_) {
    return oneLine(String(url).split("/").pop() || "");
  }
}

function normalizePage(p) {
  p = p || {};
  return {
    url: oneLine(p.url),
    title: oneLine(p.title) || oneLine(p.url),
    text: String(p.text || ""),
    tables: Array.isArray(p.tables) ? p.tables : [],
    images: Array.isArray(p.images) ? p.images : [],
    pdfLinks: Array.isArray(p.pdfLinks) ? p.pdfLinks : [],
    facultyEntries: Array.isArray(p.facultyEntries) ? p.facultyEntries : [],
    source: oneLine(p.source),
  };
}

function normalizePdf(p, legacyMode) {
  p = p || {};
  const rawText = String(p.text || "");
  const text = oneLine(rawText);
  const bytes = num(p.bytes);
  const pages = num(p.pages);
  const ocr = Boolean(p.ocr);
  return {
    url: oneLine(p.url),
    title: oneLine(p.title) || basenameTitle(p.url),
    text,
    textChars: text.length,
    rawChars: rawText.length,
    bytes: bytes === null ? null : int(bytes),
    pages: pages === null ? null : int(pages),
    extractor: oneLine(p.extractor) || (legacyMode ? "legacy (not recorded)" : ""),
    ocr,
    needsOcr: Boolean(p.needsOcr),
    catalogOnly: Boolean(p.catalogOnly),
    status: num(p.status),
    error: oneLine(p.error || p.fetchError),
  };
}

function classifyFailure(f) {
  const err = oneLine(f.error || f.fetchError || "");
  let status = num(f.status);
  if (status === null) {
    const m = err.match(/HTTP\s+(\d{3})/i);
    if (m) status = Number(m[1]);
  }
  let reason = "other";
  let detail = err;
  if (/no cached pdf/i.test(err)) reason = "no cache";
  else if (/timeout|timed out|read timed out|ETIMEDOUT/i.test(err)) reason = "timeout";
  else if (/non-pdf/i.test(err)) reason = "non-pdf content";
  else if (/too large|max_pdf_bytes/i.test(err)) reason = "file too large";
  else if (/certificate|SSL|TLS/i.test(err)) reason = "TLS/certificate";
  else if (/getaddrinfo|name or service|failed to resolve|DNS/i.test(err)) reason = "DNS";
  else if (/connection|refused|reset|aborted|remote end closed/i.test(err)) reason = "connection";
  else if (status === 404 || status === 410) reason = "not found";
  else if (status !== null && status >= 500) reason = "server error";
  else if (status !== null && status >= 400) reason = "client error";
  else if (err) reason = "fetch/parse error";
  return {
    url: oneLine(f.url),
    kind: oneLine(f.kind) || (/\.pdf($|\?)/i.test(f.url || "") ? "pdf" : "html"),
    status: status === null ? "no status" : String(status),
    reason,
    detail: detail.slice(0, 240),
  };
}

const SUPPORTED_FILE_EXTS = new Set([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".csv", ".txt", ".zip", ".rar", ".7z", ".jpg", ".jpeg", ".png", ".gif", ".bmp", ".tif", ".tiff", ".webp"]);

function fileExtOf(url) {
  const clean = String(url || "").split("#")[0].split("?")[0].toLowerCase();
  const m = clean.match(/\.([a-z0-9]+)$/);
  return m ? "." + m[1] : "";
}

function normalizeFile(p) {
  p = p || {};
  const rawText = String(p.text || "");
  return {
    url: oneLine(p.url),
    title: oneLine(p.title) || basenameTitle(String(p.url || "").split("#")[0]),
    kind: oneLine(p.kind) || fileExtOf(p.url).slice(1) || "file",
    textChars: oneLine(rawText).length,
    bytes: num(p.bytes) === null ? null : int(p.bytes),
    extractor: oneLine(p.extractor),
    ocr: Boolean(p.ocr),
    needsOcr: Boolean(p.needsOcr),
    skipped: Boolean(p.skipped),
    skipReason: oneLine(p.skipReason),
    failed: Boolean(p.failed),
    error: oneLine(p.error),
    hash: oneLine(p.hash),
    sourceParent: oneLine(p.sourceParent || p.parentUrl),
    archivePath: oneLine(p.archivePath),
    metadata: p.metadata && typeof p.metadata === "object" ? p.metadata : {},
  };
}

function fileStatus(rec) {
  if (rec.failed) return "failed";
  if (rec.skipped) return "skipped";
  if (rec.textChars === 0) return rec.ocr ? "failed" : "OCR-needed";
  if (rec.textChars < 80) return rec.needsOcr || !rec.ocr ? "OCR-needed" : "text";
  return "indexed";
}

function pdfStatus(rec) {
  if (rec.catalogOnly) return "catalog-only";
  if (rec.textChars === 0) return rec.ocr ? "failed" : "OCR-needed";
  if (rec.textChars < 80) return rec.ocr ? "text" : "OCR-needed";
  return "text";
}

/* ---------------- load source data ---------------- */

const crawlPagesRaw = readJson("data/crawl/pages.json", null);
const crawlPdfsRaw = readJson("data/crawl/pdfs.json", null);
const crawlFilesRaw = readJson("data/crawl/files.json", []);
const failuresRaw = readJson("data/crawl/failures.json", []);
const excludedRaw = readJson("data/crawl/excluded.json", []);
const crawlManifestRaw = readJson("data/crawl/manifest.json", null);
const legacyRaw = readJson("data/college_data.json", []);

const kbManifest = readJson("data/kb/MANIFEST.json", null);
const kbCardsRaw = readJson("data/kb/cards.json", []);
const kbPagesRaw = readJson("data/kb/pages.json", []);
const kbDocsRaw = readJson("data/kb/docs.json", null);
const kbEntities = readJson("data/kb/entities.json", null);

const legacyMode = !(Array.isArray(crawlPagesRaw) && crawlPagesRaw.length > 0);
const pageInput = [];
const pdfInput = [];

if (legacyMode) {
  const legacy = Array.isArray(legacyRaw) ? legacyRaw : [];
  for (const item of legacy) {
    if (!item || !item.url) continue;
    if (item.type === "pdf") {
      pdfInput.push({
        url: item.url,
        title: item.title,
        text: item.text,
        pages: null,
        bytes: null,
        extractor: "legacy",
        ocr: false,
        needsOcr: false,
      });
    } else {
      pageInput.push({
        url: item.url,
        title: item.title,
        text: item.text,
        tables: [],
        images: [],
        pdfLinks: [],
        facultyEntries: [],
        source: "legacy",
      });
    }
  }
} else {
  for (const p of crawlPagesRaw) pageInput.push(normalizePage(p));
  if (Array.isArray(crawlPdfsRaw)) for (const p of crawlPdfsRaw) pdfInput.push(normalizePdf(p, false));
}

const manifest = !legacyMode && crawlManifestRaw && typeof crawlManifestRaw === "object" ? crawlManifestRaw : {};

const failures = Array.isArray(failuresRaw) ? failuresRaw.filter((f) => f && f.url).map(classifyFailure) : [];
const excluded = Array.isArray(excludedRaw) ? excludedRaw.filter((e) => e && e.url) : [];
const failedHtml = failures.filter((f) => f.kind === "html");
const failedPdf = failures.filter((f) => f.kind === "pdf");
const failedOther = failures.filter((f) => f.kind !== "html" && f.kind !== "pdf");

/* ---------------- normalize / dedupe pages ---------------- */

const pagesRaw = pageInput;
let skippedPages = 0;
const uniquePages = [];
const duplicatePages = [];
const seenText = new Map();

for (const p of pagesRaw) {
  const text = cleanPageText(p);
  if (text.length < 12 && !oneLine(p.title)) {
    skippedPages += 1;
    continue;
  }
  const hash = sha1(text.slice(0, 12000));
  if (text.length > 400 && seenText.has(hash)) {
    duplicatePages.push({
      url: p.url,
      title: p.title,
      duplicateOf: seenText.get(hash).url,
      textChars: text.length,
    });
    continue;
  }
  seenText.set(hash, p);
  uniquePages.push({
    url: p.url,
    title: p.title,
    text,
    textChars: text.length,
    tables: p.tables,
    images: p.images,
    pdfLinks: p.pdfLinks,
    facultyEntries: p.facultyEntries,
    section: sectionForUrl(p.url, p.title),
  });
}

uniquePages.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
duplicatePages.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));

const htmlIndexed = uniquePages.filter((p) => p.textChars >= 150).length;
const htmlThin = uniquePages.filter((p) => p.textChars < 150).length;
const htmlChars = uniquePages.reduce((n, p) => n + p.textChars, 0);
const pagesInCrawl = legacyMode
  ? pagesRaw.length
  : num(manifest.coverage && manifest.coverage.pagesInCrawl) !== null
    ? int(manifest.coverage.pagesInCrawl)
    : pagesRaw.length;
const htmlFound = pagesRaw.length + failedHtml.length;

/* ---------------- PDF metrics ---------------- */

const pdfRecords = [];
const seenPdf = new Set();
for (const p of pdfInput) {
  if (!p || !p.url) continue;
  if (seenPdf.has(p.url)) continue;
  seenPdf.add(p.url);
  const rec = legacyMode ? normalizePdf(p, true) : p;
  rec.statusLabel = pdfStatus(rec);
  pdfRecords.push(rec);
}
pdfRecords.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));

const failedPdfUrls = new Set(failedPdf.map((f) => f.url));
const pdfRecordUrls = new Set(pdfRecords.map((p) => p.url));

const linkLabels = new Map();
for (const p of uniquePages) {
  for (const link of p.pdfLinks) {
    const url = oneLine(link && (link.url || link));
    if (!url) continue;
    if (!linkLabels.has(url)) linkLabels.set(url, oneLine(link.label || ""));
  }
}

const catalogOnlyUrls = [];
for (const url of linkLabels.keys()) {
  if (pdfRecordUrls.has(url) || failedPdfUrls.has(url)) continue;
  catalogOnlyUrls.push(url);
}
for (const rec of pdfRecords) {
  if (rec.catalogOnly && !catalogOnlyUrls.includes(rec.url)) catalogOnlyUrls.push(rec.url);
}
catalogOnlyUrls.sort();

const discoveredPdfUrls = new Set([...pdfRecordUrls, ...catalogOnlyUrls, ...failedPdfUrls]);

const pdfDownloaded = pdfRecords.filter((p) => !p.catalogOnly).length;
const pdfEmpty = pdfRecords.filter((p) => !p.catalogOnly && p.textChars === 0).length;
const pdfNeedsOcr = pdfRecords.filter((p) => !p.catalogOnly && p.statusLabel === "OCR-needed").length;
const pdfOcr = pdfRecords.filter((p) => Boolean(p.ocr)).length;
const pdfBytes = pdfRecords.reduce((n, p) => n + (num(p.bytes) || 0), 0);
const pdfChars = pdfRecords.reduce((n, p) => n + p.textChars, 0);
const pdfPages = pdfRecords.reduce((n, p) => n + (num(p.pages) || 0), 0);
const pdfBytesKnown = pdfRecords.some((p) => p.bytes !== null && p.bytes !== undefined);
const pdfPagesKnown = pdfRecords.some((p) => p.pages !== null && p.pages !== undefined);
const PDF_CHAR_CAP = 2000000; // scraper/crawl.py MAX_PDF_CHARS default (Phase 1 streaming extractor)
const pdfTruncated = pdfRecords.filter(
  (p) => !p.catalogOnly && (p.rawChars === PDF_CHAR_CAP || p.textChars === PDF_CHAR_CAP),
);

/* ---------------- generic file metrics ---------------- */

const fileRecords = [];
const seenFile = new Set();
if (!legacyMode && Array.isArray(crawlFilesRaw)) {
  for (const raw of crawlFilesRaw) {
    if (!raw || !raw.url) continue;
    const rec = normalizeFile(raw);
    if (seenFile.has(rec.url)) continue;
    seenFile.add(rec.url);
    rec.statusLabel = fileStatus(rec);
    fileRecords.push(rec);
  }
}
fileRecords.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
const fileRecordUrls = new Set(fileRecords.map((p) => p.url));
const failedFileUrls = new Set(failures.filter((f) => f.kind !== "html" && f.kind !== "pdf").map((f) => f.url));
// Supported files still only present in the pre-Phase-1 excluded list (or
// failed fetches) are the honest remainder: discovered, not yet indexed.
const fileRemainder = [];
for (const e of excluded) {
  const u = oneLine(e.url);
  if (!u || fileRecordUrls.has(u) || failedFileUrls.has(u)) continue;
  if (SUPPORTED_FILE_EXTS.has(fileExtOf(u)) && !fileExtOf(u).match(/^\.pdf$/)) {
    fileRemainder.push({ url: u, reason: oneLine(e.reason) || "excluded before generic-file ingestion; not yet ingested" });
  }
}
for (const f of failures) {
  if (f.kind === "html" || f.kind === "pdf") continue;
  if (fileRecordUrls.has(f.url)) continue;
  fileRemainder.push({ url: f.url, reason: `failed (${f.status}; ${f.reason}) ${f.detail}`.trim() });
}
fileRemainder.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
const discoveredFileUrls = new Set([...fileRecordUrls, ...failedFileUrls, ...fileRemainder.map((r) => r.url)]);
const filesIndexed = fileRecords.filter((p) => p.statusLabel === "indexed").length;
const filesSkipped = fileRecords.filter((p) => p.statusLabel === "skipped").length;
const filesText = fileRecords.filter((p) => p.textChars >= 80).length;
const filesOcrNeeded = fileRecords.filter((p) => p.statusLabel === "OCR-needed").length;
const filesFailedRecords = fileRecords.filter((p) => p.statusLabel === "failed").length;
const filesByKind = {};
for (const p of fileRecords) filesByKind[p.kind] = (filesByKind[p.kind] || 0) + 1;
const fileChars = fileRecords.reduce((n, p) => n + p.textChars, 0);

/* ---------------- content-loss audit ---------------- */

const kbPages = Array.isArray(kbPagesRaw) ? kbPagesRaw : [];
const kbCards = Array.isArray(kbCardsRaw) ? kbCardsRaw : [];
const kbPageText = new Map();
for (const p of kbPages) if (p && p.url) kbPageText.set(oneLine(p.url), String(p.text || ""));
const kbWebCards = new Map();
for (const c of kbCards) if (c && c.kind === "web" && c.url) kbWebCards.set(oneLine(c.url), c);

let tablesTotal = 0;
let tableCellsTotal = 0;
let tableCellsWithText = 0;
let tableCellChars = 0;
let tableCharsFound = 0;
let pagesWithTables = 0;
const tableTextMissingPages = [];
const cardsMissingTableText = [];

let imagesTotal = 0;
let imagesWithAlt = 0;
let imagesWithoutAlt = 0;
let pagesWithImages = 0;
const imageOnlyPages = [];
const altOnlyPages = [];

for (const p of uniquePages) {
  const cells = [];
  for (const table of p.tables) {
    if (!table) continue;
    const rows = Array.isArray(table.rows)
      ? table.rows
      : Array.isArray(table)
        ? table
        : [];
    for (const row of rows) {
      const rowCells = Array.isArray(row) ? row : [row];
      for (const cell of rowCells) {
        const t = oneLine(cell);
        if (t.length >= 2) cells.push(t);
      }
    }
  }
  if (p.tables.length > 0) {
    tablesTotal += p.tables.length;
    pagesWithTables += 1;
  }
  if (cells.length) {
    const usable = cells.slice(0, 500);
    tableCellsTotal += usable.length;
    tableCellChars += usable.reduce((n, c) => n + c.length, 0);
    tableCellsWithText += usable.filter((c) => c.length >= 4).length;
    const pageText = (kbPageText.get(p.url) || p.text).toLowerCase();
    const found = usable.filter((c) => pageText.includes(c.toLowerCase()));
    tableCharsFound += found.reduce((n, c) => n + c.length, 0);
    if (!found.length) {
      tableTextMissingPages.push({
        url: p.url,
        title: p.title,
        section: p.section,
        tables: p.tables.length,
        cells: usable.length,
        cellsWithText: usable.filter((c) => c.length >= 4).length,
      });
    }
    const card = kbWebCards.get(p.url);
    if (card) {
      const summary = String(card.summary || "").toLowerCase();
      if (!usable.some((c) => summary.includes(c.toLowerCase()))) {
        cardsMissingTableText.push({ url: p.url, title: p.title, tables: p.tables.length });
      }
    }
  }

  if (p.images.length) {
    pagesWithImages += 1;
    imagesTotal += p.images.length;
    const withAlt = p.images.filter((im) => oneLine(im && im.alt)).length;
    imagesWithAlt += withAlt;
    imagesWithoutAlt += p.images.length - withAlt;
    if (p.textChars < 150) {
      const entry = {
        url: p.url,
        title: p.title,
        section: p.section,
        textChars: p.textChars,
        images: p.images.length,
        imagesWithAlt: withAlt,
        sampleAlt: oneLine(
          (p.images.find((im) => oneLine(im && im.alt)) || {}).alt || "",
        ).slice(0, 100),
      };
      imageOnlyPages.push(entry);
      if (withAlt > 0) altOnlyPages.push(entry);
    }
  }
}

tableTextMissingPages.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
cardsMissingTableText.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
imageOnlyPages.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
altOnlyPages.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));

const tableCharCoverage = tableCellChars ? (tableCharsFound / tableCellChars) * 100 : null;

const noTextPdfs = pdfRecords
  .filter((p) => p.textChars === 0)
  .map((p) => ({
    url: p.url,
    title: p.title,
    bytes: p.bytes,
    pages: p.pages,
    extractor: p.extractor,
    ocr: Boolean(p.ocr),
    ocrRecovered: Boolean(p.ocr && p.textChars > 0),
  }));
const ocrRecoveredPdfs = pdfRecords.filter((p) => p.ocr && p.textChars > 0);

/* ---------------- failure / exclusion grouping ---------------- */

const failureGroups = new Map();
for (const f of failures) {
  const key = `${f.kind} | ${f.status} | ${f.reason}`;
  if (!failureGroups.has(key)) {
    failureGroups.set(key, { kind: f.kind, status: f.status, reason: f.reason, urls: [] });
  }
  failureGroups.get(key).urls.push(f.url);
}
const failureGroupList = [...failureGroups.values()]
  .map((g) => ({ ...g, count: g.urls.length, urls: g.urls.sort() }))
  .sort((a, b) => (a.kind + a.status + a.reason < b.kind + b.status + b.reason ? -1 : 1));

const excludedGroupsMap = new Map();
for (const e of excluded) {
  const reason = oneLine(e.reason) || "unspecified";
  if (!excludedGroupsMap.has(reason)) excludedGroupsMap.set(reason, []);
  excludedGroupsMap.get(reason).push(oneLine(e.url));
}
const excludedGroups = [...excludedGroupsMap.entries()]
  .map(([reason, urls]) => ({
    reason,
    count: urls.length,
    urls: urls.sort(),
    facultyProfiles: /faculty[- ]profile/i.test(reason),
  }))
  .sort((a, b) => (a.reason < b.reason ? -1 : 1));

const facultyProfileExclusions = excludedGroups
  .filter((g) => g.facultyProfiles)
  .reduce((n, g) => n + g.count, 0);

/* ---------------- KB readiness ---------------- */

const kbBuilt = Boolean(kbManifest || kbCards.length || kbPages.length || (kbDocsRaw && typeof kbDocsRaw === "object"));
const kbDocs = kbDocsRaw && Array.isArray(kbDocsRaw.documents) ? kbDocsRaw.documents : [];
const kbDocChunks = kbDocsRaw && Array.isArray(kbDocsRaw.chunks) ? kbDocsRaw.chunks : [];

function kbStat(file) {
  try {
    const p = path.join(KB, file);
    return fs.existsSync(p) ? fs.statSync(p).size : null;
  } catch (_) {
    return null;
  }
}

const sitemapPath = path.join(KB, "sitemap.txt");
let sitemapChars = null;
try {
  if (fs.existsSync(sitemapPath)) sitemapChars = fs.statSync(sitemapPath).size;
} catch (_) {}
if (sitemapChars === null && kbManifest && num(kbManifest.sitemapChars) !== null) {
  sitemapChars = int(kbManifest.sitemapChars);
}
const sitemapTokens =
  sitemapChars === null
    ? null
    : kbManifest && num(kbManifest.sitemapTokensApprox) !== null
      ? int(kbManifest.sitemapTokensApprox)
      : Math.round(sitemapChars / 4);

const sitemapLowerBoundChars =
  uniquePages.reduce((n, p) => n + p.title.length + p.section.length + p.url.length + 12, 0) + 60;
const sitemapUpperBoundChars =
  sitemapLowerBoundChars + uniquePages.length * (150 + 120 + 6);

const indexBytes =
  kbManifest && num(kbManifest.indexBytes) !== null ? int(kbManifest.indexBytes) : kbStat("index.json");

function entityArr(obj, key) {
  if (!obj || !Array.isArray(obj[key])) return null;
  return obj[key].length;
}

const sourceFacultyEntries = uniquePages.reduce(
  (n, p) => n + (Array.isArray(p.facultyEntries) ? p.facultyEntries.length : 0),
  0,
);
const sectionPageCount = (section) => uniquePages.filter((p) => p.section === section).length;

const facultyCount = entityArr(kbEntities, "faculty");
const programsCount = entityArr(kbEntities, "programs");
const departmentsCount = entityArr(kbEntities, "departments");
const contactsCount = entityArr(kbEntities, "contacts");
const leadershipCount = entityArr(kbEntities, "leadership");

const coldStartNote =
  (kbManifest &&
    (kbManifest.coldStartNote ||
      kbManifest.coldStart ||
      kbManifest.notes ||
      kbManifest.note ||
      "")) ||
  "";

const manifestCounts = !legacyMode
  ? {
      sitemapUrls: num(manifest.sitemapUrls),
      htmlIndexed: num(manifest.htmlIndexed),
      htmlThin: num(manifest.htmlThin),
      htmlFailed: num(manifest.htmlFailed),
      pdfIndexed: num(manifest.pdfIndexed),
      pdfNeedsOcr: num(manifest.pdfNeedsOcr),
      pdfOcred: num(manifest.pdfOcred),
      pdfFailed: num(manifest.pdfFailed),
      filesIndexed: num(manifest.filesIndexed),
      filesFailed: num(manifest.filesFailed),
      pagesInCrawl: num(manifest.coverage && manifest.coverage.pagesInCrawl),
      pdfCatalogUrls: num(manifest.coverage && manifest.coverage.pdfCatalogUrls),
      generatedAt: oneLine(manifest.generatedAt),
    }
  : null;

const sitemapUrlCount = manifestCounts && manifestCounts.sitemapUrls !== null
  ? int(manifestCounts.sitemapUrls)
  : 0;

/* ---------------- gaps ---------------- */

const gapsRemaining = [];
if (failedHtml.length) {
  gapsRemaining.push({
    area: "HTML fetch failures",
    count: failedHtml.length,
    detail: "Pages could not be fetched and are absent from the knowledge base.",
  });
}
if (failedPdf.length) {
  gapsRemaining.push({
    area: "PDF fetch failures",
    count: failedPdf.length,
    detail: "PDFs are linked but not present in the document index.",
  });
}
if (htmlThin) {
  gapsRemaining.push({
    area: "Thin HTML pages (<150 chars)",
    count: htmlThin,
    detail: "Little or no extractable body text; check for JS-rendered or image-only content.",
  });
}
if (pdfEmpty) {
  gapsRemaining.push({
    area: "PDFs with no extractable text",
    count: pdfEmpty,
    detail: "Scanned/image PDFs; OCR is needed before their content can be retrieved.",
  });
}
if (pdfNeedsOcr) {
  gapsRemaining.push({
    area: "PDFs flagged OCR-needed",
    count: pdfNeedsOcr,
    detail: "Extraction produced <80 characters and OCR did not run/recover enough text.",
  });
}
if (pdfTruncated.length) {
  gapsRemaining.push({
    area: "PDFs capped at the extraction char cap",
    count: pdfTruncated.length,
    detail: "Text beyond the scraper's MAX_PDF_CHARS cap is absent from the knowledge base.",
  });
}
if (catalogOnlyUrls.length) {
  gapsRemaining.push({
    area: "Catalog-only PDFs",
    count: catalogOnlyUrls.length,
    detail: "Linked PDFs were discovered but never downloaded or extracted.",
  });
}
if (fileRemainder.length) {
  gapsRemaining.push({
    area: "Generic files not yet ingested",
    count: fileRemainder.length,
    detail: "Supported Office/archive/image files discovered before generic ingestion (or failed fetches) with no file record; each is listed in section 3b / JSON files.remainder with its exact reason.",
  });
}
if (filesSkipped) {
  gapsRemaining.push({
    area: "Generic files skipped by safety/policy caps",
    count: filesSkipped,
    detail: "Archive members or images rejected by traversal/size/ratio/depth/pixel caps or recorded as decorative; exact per-file reason in section 3b / JSON files.all.",
  });
}
if (filesOcrNeeded) {
  gapsRemaining.push({
    area: "Generic files needing OCR",
    count: filesOcrNeeded,
    detail: "Images/documents whose extracted text is under 80 chars; OCR did not recover enough text (see section 3b).",
  });
}
if (tableTextMissingPages.length) {
  gapsRemaining.push({
    area: "Table text absent from indexed page text",
    count: tableTextMissingPages.length,
    detail: "Pages have tables, but none of the cell text appears in the page text.",
  });
}
if (imageOnlyPages.length) {
  gapsRemaining.push({
    area: "Image-only HTML pages",
    count: imageOnlyPages.length,
    detail: "Pages have <150 chars of text and one or more images; content may exist only in images.",
  });
}
if (!kbBuilt) {
  gapsRemaining.push({
    area: "Knowledge base not built",
    count: 1,
    detail: "data/kb/MANIFEST.json and card files are absent; run npm run build:knowledge.",
  });
}
if (legacyMode) {
  gapsRemaining.push({
    area: "No crawl-level metadata (legacy fallback)",
    count: 1,
    detail: "Tables, images, PDF page counts, byte sizes, OCR flags and sitemap coverage are unavailable.",
  });
}
if (!sitemapUrlCount && !legacyMode) {
  gapsRemaining.push({
    area: "Sitemap URL count unavailable",
    count: 1,
    detail: "manifest.sitemapUrls is missing; sitemap coverage cannot be verified.",
  });
}
if (failedOther.length) {
  gapsRemaining.push({
    area: "Other fetch failures",
    count: failedOther.length,
    detail: "Failures recorded with an unknown resource kind.",
  });
}

const gapsZero = gapsRemaining.length === 0;

/* ---------------- markdown ---------------- */

const lines = [];
const push = (s) => lines.push(s);

push("# Content Coverage Report");
push("");
if (legacyMode) {
  push("> **Data source: legacy fallback** — `data/crawl/pages.json` is missing or empty, so this report was built from `data/college_data.json`. Crawl-only fields (tables, images, PDF page counts, bytes, OCR flags, sitemap) are unavailable and are marked accordingly.");
} else {
  push(
    `> **Data source: crawl** — \`data/crawl/pages.json\` (${fmt(pagesInCrawl)} page records)${
      manifestCounts && manifestCounts.generatedAt ? ", manifest generated " + manifestCounts.generatedAt : ""
    }.`,
  );
}
push("");
push("_Generated by `scripts/build_coverage_report.js`. Numbers are computed from the source files below; no placeholders._");
push("");

push("## 1. Executive summary");
push("");
push(`- **Sitemap URLs found:** ${legacyMode ? "not available (legacy fallback)" : fmt(sitemapUrlCount)}${!legacyMode && manifestCounts && manifestCounts.pdfCatalogUrls !== null ? `; PDF URLs in catalog: ${fmt(manifestCounts.pdfCatalogUrls)}` : ""}`);
push(`- **HTML found:** ${fmt(htmlFound)} — indexed ${fmt(htmlIndexed)}, thin (<150 chars) ${fmt(htmlThin)}, deduped ${fmt(duplicatePages.length)}, failed ${fmt(failedHtml.length)}${skippedPages ? `, skipped (no usable text/title) ${fmt(skippedPages)}` : ""}`);
push(`- **PDFs discovered:** ${fmt(discoveredPdfUrls.size)} — downloaded ${fmt(pdfDownloaded)}, catalog-only ${fmt(catalogOnlyUrls.length)}, empty (0 chars) ${fmt(pdfEmpty)}, OCR used ${fmt(pdfOcr)}, OCR-needed ${fmt(pdfNeedsOcr)}, failed ${fmt(failedPdf.length)}`);
push(`- **PDF extraction cap:** ${fmt(pdfTruncated.length)} PDF(s) sit at the scraper's ${fmt(PDF_CHAR_CAP)}-char cap; text beyond the cap is not indexed.`);
push(`- **Other files (Office/archives/images/text):** discovered ${fmt(discoveredFileUrls.size)} — indexed ${fmt(filesIndexed + (filesText - filesIndexed))} with text (${fmt(filesText)} records ≥80 chars), skipped ${fmt(filesSkipped)}, OCR-needed ${fmt(filesOcrNeeded)}, failed records ${fmt(filesFailedRecords)}, failed fetches ${fmt(failedFileUrls.size)}, not-yet-ingested remainder ${fmt(fileRemainder.length)}; ${fmt(fileChars)} text chars. See section 3b and the JSON \`files.all\` list for every record.`);
push(`- **Image-only audit:** ${fmt(imageOnlyPages.length)} HTML page(s) have <150 chars and at least one image; ${fmt(altOnlyPages.length)} of those have alt text that is the only textual content. ${fmt(noTextPdfs.length)} PDF(s) have zero extractable text.`);
push(`- **Indexed text volume:** HTML ${fmt(htmlChars)} chars; PDFs ${fmt(pdfChars)} chars${pdfPagesKnown ? ` across ${fmt(pdfPages)} pages` : " (page counts unavailable in legacy records)"}.`);
push("");

push("## 2. HTML pages");
push("");
push("Status definitions: **indexed** = ≥150 chars of extractable text; **thin** = <150 chars; **duplicate** = content hash repeats an earlier page; **failed** = fetch recorded a failure.");
push("");
push("| Page URL | Title | Section | Text chars | Tables | Images | PDF links | Status |");
push("|---|---|---|---:|---:|---:|---:|---|");

let htmlTableRows = 0;
for (const p of uniquePages.filter((x) => x.textChars < 150)) {
  htmlTableRows += 1;
  push(`| ${mdUrl(p.url)} | ${mdCell(p.title, 90)} | ${mdCell(p.section, 30)} | ${fmt(p.textChars)} | ${fmt(p.tables.length)} | ${fmt(p.images.length)} | ${fmt(p.pdfLinks.length)} | thin |`);
}
for (const d of duplicatePages) {
  htmlTableRows += 1;
  push(`| ${mdUrl(d.url)} | ${mdCell(d.title, 90)} | ${mdCell(sectionForUrl(d.url, d.title), 30)} | ${fmt(d.textChars)} | — | — | — | duplicate of ${mdUrl(d.duplicateOf)} |`);
}
for (const f of failedHtml) {
  htmlTableRows += 1;
  push(`| ${mdUrl(f.url)} | — | ${mdCell(sectionForUrl(f.url, ""), 30)} | — | — | — | — | failed (HTTP ${mdCell(f.status, 12)}; ${mdCell(f.reason, 40)}) |`);
}
if (!htmlTableRows) {
  push("| _No thin, duplicate or failed HTML pages_ | — | — | — | — | — | — | — |");
}
push("");
const normalPages = uniquePages.filter((x) => x.textChars >= 150);
if (normalPages.length) {
  const normalChars = normalPages.reduce((n, p) => n + p.textChars, 0);
  const normalTables = normalPages.reduce((n, p) => n + p.tables.length, 0);
  const normalImages = normalPages.reduce((n, p) => n + p.images.length, 0);
  const normalPdfLinks = normalPages.reduce((n, p) => n + p.pdfLinks.length, 0);
  push(
    `Normal pages summarized: **${fmt(normalPages.length)}** indexed pages, ${fmt(normalChars)} chars (avg ${fmt(normalChars / normalPages.length)}), ${fmt(normalTables)} tables, ${fmt(normalImages)} images, ${fmt(normalPdfLinks)} PDF links. Full per-page detail lives in \`data/kb/pages.json\` after a KB build.`,
  );
} else {
  push("Normal pages summarized: **0** pages with ≥150 chars of text.");
}
if (!legacyMode && pagesInCrawl !== pagesRaw.length) {
  push("");
  push(`_Note: manifest.coverage.pagesInCrawl reports ${fmt(pagesInCrawl)} but pages.json contains ${fmt(pagesRaw.length)} record(s)._`);
}
push("");

push("## 3. PDF documents");
push("");
push("| URL | Title | Bytes | Pages | Text chars | OCR used | Extractor | Status |");
push("|---|---|---:|---:|---:|---|---|---|");

const pdfRows = [];
for (const p of pdfRecords) {
  pdfRows.push({
    url: p.url,
    title: p.title,
    bytes: p.bytes,
    pages: p.pages,
    chars: p.textChars,
    ocr: p.ocr ? "yes" : "no",
    extractor: p.extractor || "—",
    status: p.statusLabel,
  });
}
for (const url of catalogOnlyUrls) {
  if (pdfRecordUrls.has(url)) continue;
  pdfRows.push({
    url,
    title: linkLabels.get(url) || basenameTitle(url),
    bytes: null,
    pages: null,
    chars: null,
    ocr: "—",
    extractor: "—",
    status: "catalog-only",
  });
}
for (const f of failedPdf) {
  if (pdfRecordUrls.has(f.url)) continue;
  pdfRows.push({
    url: f.url,
    title: basenameTitle(f.url),
    bytes: null,
    pages: null,
    chars: null,
    ocr: "—",
    extractor: "—",
    status: "failed",
  });
}
const pdfRowsSorted = pdfRows.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
const problemPdfRows = pdfRowsSorted.filter((r) => r.status !== "text");
const normalPdfRows = pdfRowsSorted.filter((r) => r.status === "text");
const normalPdfLimit = 150;
const shownNormalPdfRows = normalPdfRows.slice(0, normalPdfLimit);
for (const r of problemPdfRows) {
  push(`| ${mdUrl(r.url)} | ${mdCell(r.title, 80)} | ${fmt(r.bytes)} | ${fmt(r.pages)} | ${fmt(r.chars)} | ${r.ocr} | ${mdCell(r.extractor, 24)} | ${r.status} |`);
}
for (const r of shownNormalPdfRows) {
  push(`| ${mdUrl(r.url)} | ${mdCell(r.title, 80)} | ${fmt(r.bytes)} | ${fmt(r.pages)} | ${fmt(r.chars)} | ${r.ocr} | ${mdCell(r.extractor, 24)} | ${r.status} |`);
}
if (!problemPdfRows.length && !shownNormalPdfRows.length) {
  push("| _No PDFs recorded_ | — | — | — | — | — | — | — |");
}
push("");
if (normalPdfRows.length > normalPdfLimit) {
  push(`_… plus ${fmt(normalPdfRows.length - normalPdfLimit)} additional text PDFs not listed (table capped at ${fmt(normalPdfLimit)} normal rows; all problem PDFs are listed above)._`);
  push("");
}
push(`PDF totals: ${fmt(pdfRecords.length)} downloaded record(s), ${pdfBytesKnown ? fmt(pdfBytes) + " bytes" : "bytes unavailable (legacy records)"}, ${pdfPagesKnown ? fmt(pdfPages) + " pages" : "page counts unavailable"}, ${fmt(pdfChars)} text chars.`);
if (pdfTruncated.length) {
  push("");
  push(`${fmt(pdfTruncated.length)} PDF(s) reached the ${fmt(PDF_CHAR_CAP)}-char extraction cap (content after the cap is missing):`);
  for (const p of pdfTruncated.slice(0, 50)) {
    push(`- ${mdUrl(p.url)} — ${fmt(p.rawChars)} stored chars`);
  }
  if (pdfTruncated.length > 50) {
    push(`- _… plus ${fmt(pdfTruncated.length - 50)} more (see JSON)_`);
  }
  push("");
  push("Fix: raise `MAX_PDF_CHARS` for long syllabus/regulation PDFs, or split PDFs into page chunks before extraction; 100k chars typically cuts off the last semesters of a syllabus.");
}
push("");
push("### PDFs with no extractable text");
push("");
if (noTextPdfs.length) {
  for (const p of noTextPdfs) {
    push(`- ${mdUrl(p.url)} — ${p.ocr ? (p.ocrRecovered ? "OCR succeeded" : "OCR ran but produced no text") : "OCR not used/failed"}`);
  }
} else {
  push("None: every downloaded PDF has at least one extractable character.");
}
if (ocrRecoveredPdfs.length) {
  push("");
  push(`${fmt(ocrRecoveredPdfs.length)} PDF(s) had text recovered by OCR (extractor recorded as \`rapidocr\` or OCR flag set):`);
  for (const p of ocrRecoveredPdfs) {
    push(`- ${mdUrl(p.url)} — ${fmt(p.textChars)} chars via ${mdCell(p.extractor || "OCR", 30)}`);
  }
}
push("");

push("## 3b. Other files (DOC/DOCX/XLS/XLSX/PPT/PPTX/CSV/TXT/ZIP/RAR/7Z/images)");
push("");
push(`Discovered: ${fmt(discoveredFileUrls.size)} (records ${fmt(fileRecords.length)}, failed fetches ${fmt(failedFileUrls.size)}, not-yet-ingested remainder ${fmt(fileRemainder.length)}). Indexed text records (≥80 chars): ${fmt(filesText)}. By kind: ${Object.entries(filesByKind).sort().map(([k, v]) => `${k}=${fmt(v)}`).join(", ") || "—"}.`);
push("");
push("Every non-indexed file record is listed below with its exact reason; indexed records are listed in full in the JSON `files.all` array. Archive children appear as `archiveURL#/member/path` with the parent archive kept as provenance in the JSON.");
push("");
push("| URL | Kind | Text chars | Extractor | Status / exact reason |");
push("|---|---|---:|---|---|");
for (const p of fileRecords.filter((r) => r.statusLabel !== "indexed")) {
  const reason = p.statusLabel === "skipped" ? p.skipReason || "skipped" : p.statusLabel === "failed" ? p.error || "failed" : "less than 80 chars extracted (OCR may be needed)";
  push(`| ${mdUrl(p.url)} | ${mdCell(p.kind, 12)} | ${fmt(p.textChars)} | ${mdCell(p.extractor || "—", 24)} | ${p.statusLabel}: ${mdCell(reason, 110)} |`);
}
for (const r of fileRemainder) {
  push(`| ${mdUrl(r.url)} | ${mdCell(fileExtOf(r.url).slice(1) || "file", 12)} | — | — | not-ingested: ${mdCell(r.reason, 110)} |`);
}
if (!fileRecords.filter((r) => r.statusLabel !== "indexed").length && !fileRemainder.length) {
  push("| _No non-indexed generic files_ | — | — | — | — |");
}
push("");
push(`Generic-file totals: ${fmt(fileRecords.length)} records, ${fmt(fileChars)} text chars; indexed ${fmt(filesText)}, skipped ${fmt(filesSkipped)}, OCR-needed ${fmt(filesOcrNeeded)}, failed records ${fmt(filesFailedRecords)}.`);
push("");

push("## 4. Content-loss audit");
push("");
push(`- Tables recorded: ${fmt(tablesTotal)} across ${fmt(pagesWithTables)} page(s); ${fmt(tableCellsTotal)} cells, ${fmt(tableCellsWithText)} of them ≥4 chars.`);
push(`- Table text present in indexed page text: ${tableCharCoverage === null ? "—" : tableCharCoverage.toFixed(1) + "%"} of table cell characters.`);
push(`- Pages with tables but **no** table cell text in the page text: ${fmt(tableTextMissingPages.length)}.`);
push(`- Pages with tables whose KB card summary omits all cell text: ${fmt(cardsMissingTableText.length)}${kbWebCards.size ? "" : " (KB cards not built, not assessed)"}.`);
push(`- Images recorded: ${fmt(imagesTotal)} across ${fmt(pagesWithImages)} page(s); ${fmt(imagesWithAlt)} with alt text, ${fmt(imagesWithoutAlt)} without.`);
push(`- Pages where text <150 chars and images >0: ${fmt(imageOnlyPages.length)}.`);
push(`- Pages where alt text is the only textual content (text <150 chars, images >0, at least one alt): ${fmt(altOnlyPages.length)}.`);
push(`- PDFs that are image-only (0 extractable chars): ${fmt(noTextPdfs.length)}; OCR recovered text for ${fmt(ocrRecoveredPdfs.length)} PDF(s) overall.`);
push(`- PDFs truncated at the ${fmt(PDF_CHAR_CAP)}-char extraction cap: ${fmt(pdfTruncated.length)}; trailing pages of these documents are not retrieved.`);
push("");

if (legacyMode) {
  push("In legacy fallback records, every page is stored as `{url,title,text,type}` only. No table or image metadata exists, so table/image totals above are **0 by absence of metadata**, not proof that the site has no tables or images. Run the crawler to populate this audit.");
  push("");
}

if (tableTextMissingPages.length) {
  push("Pages whose table content is missing from the indexed text (still only in HTML tables/PDFs):");
  push("");
  push("| Page URL | Title | Tables | Cells |");
  push("|---|---|---:|---:|");
  for (const p of tableTextMissingPages.slice(0, 100)) {
    push(`| ${mdUrl(p.url)} | ${mdCell(p.title, 90)} | ${fmt(p.tables)} | ${fmt(p.cells)} |`);
  }
  if (tableTextMissingPages.length > 100) {
    push(`| _… plus ${fmt(tableTextMissingPages.length - 100)} more (see JSON)_ | — | — | — |`);
  }
  push("");
}

if (altOnlyPages.length) {
  push("Pages where alt text is the only textual content (candidate vision/OCR follow-up):");
  push("");
  push("| Page URL | Title | Text chars | Images | Images with alt | Sample alt |");
  push("|---|---|---:|---:|---:|---|");
  for (const p of altOnlyPages.slice(0, 100)) {
    push(`| ${mdUrl(p.url)} | ${mdCell(p.title, 80)} | ${fmt(p.textChars)} | ${fmt(p.images)} | ${fmt(p.imagesWithAlt)} | ${mdCell(p.sampleAlt, 70)} |`);
  }
  if (altOnlyPages.length > 100) {
    push(`| _… plus ${fmt(altOnlyPages.length - 100)} more (see JSON)_ | — | — | — | — | — |`);
  }
  push("");
}

push("**What is still only in images / scans:**");
push("");
if (legacyMode) {
  push("- Legacy records do not expose images, so image-only content cannot be enumerated. The crawler’s `images` and `tables` fields are required for a real audit.");
  if (pdfTruncated.length) {
    push(`- ${fmt(pdfTruncated.length)} PDF(s) hit the ${fmt(PDF_CHAR_CAP)}-char extraction cap; content after that point is absent even though the PDF was downloaded.`);
  }
} else {
  if (imageOnlyPages.length) {
    push(`- ${fmt(imageOnlyPages.length)} HTML page(s) with <150 chars of text and images. Where alt text exists it is indexed, but poster/banner text, event flyers and notices rendered inside images are not extracted.`);
  }
  if (noTextPdfs.length) {
    push(`- ${fmt(noTextPdfs.length)} PDF(s) with no extractable text${noTextPdfs.filter((p) => p.ocrRecovered).length ? ` (${fmt(noTextPdfs.filter((p) => p.ocrRecovered).length)} recovered by OCR)` : ""}. Scanned result sheets, fee receipts and circulars are unreadable to retrieval until OCR/vision runs.`);
  }
  if (pdfTruncated.length) {
    push(`- ${fmt(pdfTruncated.length)} PDF(s) hit the ${fmt(PDF_CHAR_CAP)}-char extraction cap; content after that point (often later syllabus semesters or regulation appendices) is not retrievable from the KB.`);
  }
  if (tableTextMissingPages.length) {
    push(`- ${fmt(tableTextMissingPages.length)} page(s) whose table cell text is absent from the indexed page text; any facts encoded there are unavailable to retrieval.`);
  }
  if (cardsMissingTableText.length) {
    push(`- ${fmt(cardsMissingTableText.length)} KB card summary/cards omit table cells, so card-level retrieval cannot answer table questions even when the full page text contains the table.`);
  }
  if (!imageOnlyPages.length && !noTextPdfs.length && !tableTextMissingPages.length && !cardsMissingTableText.length && !pdfTruncated.length) {
    push("- No image-only pages, empty PDFs, truncated PDFs or missing table text were detected in the available records.");
  }
}
push("");
push("Recommended follow-up: OCR every zero-text PDF (and re-OCR if OCR flag is false), render image-heavy pages for vision extraction (alt text is not a substitute for poster/flyer text), and keep table cell text in the indexed page text + card summaries. Re-run this report after OCR to confirm the `no extractable text` count drops.");
push("");

push("## 5. Gaps and fixes");
push("");
push("### Failed fetches");
push("");
if (failures.length) {
  push(`Total failures: **${fmt(failures.length)}** (HTML ${fmt(failedHtml.length)}, PDF ${fmt(failedPdf.length)}, other ${fmt(failedOther.length)}).`);
  push("");
  push("| Kind | Status | Reason | Count | Sample URLs |");
  push("|---|---|---|---:|---|");
  for (const g of failureGroupList) {
    const sample = g.urls.slice(0, 5).map(mdUrl).join("<br>");
    push(`| ${mdCell(g.kind, 10)} | ${mdCell(g.status, 12)} | ${mdCell(g.reason, 40)} | ${fmt(g.count)} | ${sample}${g.urls.length > 5 ? `<br>… +${fmt(g.urls.length - 5)}` : ""} |`);
  }
  push("");
  push("Fix: re-fetch 4xx/5xx URLs after checking the sitemap, replace dead links, and retry timeouts with a longer timeout/offline cache. These URLs are not in the knowledge base.");
} else {
  push(
    `No failed fetches recorded${
      SOURCE_STATUS["data/crawl/failures.json"] === "missing"
        ? " (data/crawl/failures.json is missing; legacy records store no fetch outcomes)"
        : ""
    }.`,
  );
}
push("");

push("### Excluded URLs");
push("");
if (excluded.length) {
  push(`Total excluded: **${fmt(excluded.length)}**.`);
  push("");
  push("| Reason | Count |");
  push("|---|---:|");
  for (const g of excludedGroups) {
    push(`| ${mdCell(g.reason, 110)} | ${fmt(g.count)} |`);
  }
  push("");
  if (facultyProfileExclusions) {
    push(`Note: ${fmt(facultyProfileExclusions)} faculty profile PDF(s) are intentionally excluded (the crawler keeps profile URLs on faculty cards; pass \`--faculty-profiles\` to download them). This matches the expected 300+ profile PDFs, not a data loss.`);
    push("");
  }
} else {
  push("No excluded URL list is available in these records." + (legacyMode ? " Legacy fallback does not record exclusions; the crawler normally excludes navigation/login paths and 300+ faculty profile PDFs unless `--faculty-profiles` is passed." : ""));
  push("");
}

push("### Gaps that remain");
push("");
if (gapsZero) {
  push("No gaps detected in the available data: no failed fetches, no thin pages, no empty/OCR-needed PDFs, no catalog-only PDFs, no missing table text and no image-only pages.");
} else {
  for (const g of gapsRemaining) {
    push(`- **${g.area}:** ${fmt(g.count)} — ${g.detail}`);
  }
}
push("");
push(`_Failure count is ${fmt(failures.length)}; gaps are not claimed to be zero unless every counter above is zero._`);
push("");

push("## 6. Build / retrieval readiness");
push("");
push("| Metric | Value |");
push("|---|---:|");
push(`| KB cards | ${kbBuilt ? fmt(kbCards.length) : "not built (0)"} |`);
push(`| KB pages | ${kbBuilt ? fmt(kbPages.length) : "not built (0)"} |`);
push(`| KB PDF documents | ${kbBuilt ? fmt(kbDocs.length) : "not built (0)"} |`);
push(`| PDF chunks | ${kbBuilt ? fmt(kbDocChunks.length) : "not built (0)"} |`);
push(`| Sitemap chars | ${sitemapChars === null ? "not built" : fmt(sitemapChars)} |`);
push(`| Sitemap tokens (approx) | ${sitemapTokens === null ? "not built" : fmt(sitemapTokens)} |`);
push(`| Index bytes | ${indexBytes === null ? "not built" : fmt(indexBytes)} |`);
push(`| Faculty | ${facultyCount !== null ? fmt(facultyCount) : sourceFacultyEntries ? fmt(sourceFacultyEntries) + " (crawl entries)" : "not extracted"} |`);
push(`| Programs | ${programsCount !== null ? fmt(programsCount) : fmt(sectionPageCount("programs")) + " (source pages, proxy)"} |`);
push(`| Departments | ${departmentsCount !== null ? fmt(departmentsCount) : fmt(sectionPageCount("departments")) + " (source pages, proxy)"} |`);
push(`| Contacts | ${contactsCount !== null ? fmt(contactsCount) : fmt(sectionPageCount("contact")) + " (source pages, proxy)"} |`);
push(`| Leadership | ${leadershipCount !== null ? fmt(leadershipCount) : "not extracted"} |`);
push("");
if (kbBuilt) {
  push(`Cold start: ${coldStartNote ? oneLine(coldStartNote) : "No cold-start note in MANIFEST; the loader keeps cards/index/entities/sitemap eager and lazy-loads pages/docs (`netlify/functions/lib/knowledge.js`)."}`);
} else {
  push(`Cold start: KB not built; no MANIFEST note available. The loader design keeps cards/index/entities/sitemap eager and lazy-loads pages/docs once built.`);
  push("");
  push(`Projected sitemap size (computed lower/upper bound from ${fmt(uniquePages.length)} pages): ${fmt(sitemapLowerBoundChars)}–${fmt(sitemapUpperBoundChars)} chars (~${fmt(Math.round(sitemapLowerBoundChars / 4))}–${fmt(Math.round(sitemapUpperBoundChars / 4))} tokens). Actual value depends on generated summaries/questions.`);
}
push("");
push("Source files:");
push("");
push("| File | Status |");
push("|---|---|");
for (const rel of [
  "data/crawl/manifest.json",
  "data/crawl/pages.json",
  "data/crawl/pdfs.json",
  "data/crawl/files.json",
  "data/crawl/failures.json",
  "data/crawl/excluded.json",
  "data/college_data.json",
  "data/kb/MANIFEST.json",
  "data/kb/cards.json",
  "data/kb/pages.json",
  "data/kb/docs.json",
  "data/kb/entities.json",
]) {
  push(`| ${rel} | ${mdCell(SOURCE_STATUS[rel] || "missing", 70)} |`);
}
push("");

push("## 7. Reproduction commands");
push("");
push("```bash");
push("python scraper/crawl.py");
push("npm run build:knowledge");
push("node scripts/build_coverage_report.js");
push("```");
push("");
push("If `npm run build:knowledge` is not defined in `package.json`, run `node scripts/build_knowledge.js` directly (this script does not modify `package.json`).");
push("");

/* ---------------- machine-readable JSON ---------------- */

const report = {
  reportVersion: 1,
  dataSource: legacyMode ? "legacy-fallback" : "crawl",
  label: legacyMode ? "legacy fallback (data/college_data.json)" : "crawl (data/crawl/*)",
  sources: SOURCE_STATUS,
  manifest: manifestCounts,
  html: {
    sitemapUrls: legacyMode ? null : sitemapUrlCount,
    pagesInCrawl,
    found: htmlFound,
    indexed: htmlIndexed,
    thin: htmlThin,
    deduped: duplicatePages.length,
    skipped: skippedPages,
    failed: failedHtml.length,
    textChars: htmlChars,
    duplicates: duplicatePages,
    thinPages: uniquePages
      .filter((p) => p.textChars < 150)
      .map((p) => ({ url: p.url, title: p.title, section: p.section, textChars: p.textChars })),
    failedPages: failedHtml,
  },
  pdf: {
    discovered: discoveredPdfUrls.size,
    downloaded: pdfDownloaded,
    catalogOnly: catalogOnlyUrls.length,
    catalogOnlyUrls,
    empty: pdfEmpty,
    needsOcr: pdfNeedsOcr,
    ocrUsed: pdfOcr,
    failed: failedPdf.length,
    bytes: pdfBytesKnown ? pdfBytes : null,
    pages: pdfPagesKnown ? pdfPages : null,
    textChars: pdfChars,
    noText: noTextPdfs,
    ocrRecovered: ocrRecoveredPdfs.map((p) => ({ url: p.url, textChars: p.textChars, extractor: p.extractor })),
    truncatedAtCap: pdfTruncated.length,
    truncatedUrls: pdfTruncated.map((p) => p.url),
    failedItems: failedPdf,
  },
  files: {
    discovered: discoveredFileUrls.size,
    records: fileRecords.length,
    indexed: filesText,
    skipped: filesSkipped,
    needsOcr: filesOcrNeeded,
    failedRecords: filesFailedRecords,
    failedFetches: [...failedFileUrls].sort(),
    remainder: fileRemainder,
    remainderCount: fileRemainder.length,
    byKind: filesByKind,
    textChars: fileChars,
    all: fileRecords.map((p) => ({
      url: p.url, title: p.title, kind: p.kind, textChars: p.textChars, bytes: p.bytes,
      extractor: p.extractor, ocr: p.ocr, needsOcr: p.needsOcr, hash: p.hash,
      sourceParent: p.sourceParent, archivePath: p.archivePath, metadata: p.metadata,
      status: p.statusLabel, skipReason: p.skipReason, error: p.error,
    })),
  },
  contentLoss: {
    tables: tablesTotal,
    pagesWithTables,
    tableCells: tableCellsTotal,
    tableCellsWithText,
    tableCharCoveragePct: tableCharCoverage === null ? null : Number(tableCharCoverage.toFixed(2)),
    tableTextMissingPages,
    cardsMissingTableText,
    images: imagesTotal,
    imagesWithAlt,
    imagesWithoutAlt,
    pagesWithImages,
    imageOnlyPages,
    altOnlyPages,
    pdfImageOnly: noTextPdfs.length,
  },
  gaps: {
    failures: {
      total: failures.length,
      html: failedHtml.length,
      pdf: failedPdf.length,
      other: failedOther.length,
      groups: failureGroupList,
    },
    excluded: {
      total: excluded.length,
      facultyProfilePdfs: facultyProfileExclusions,
      groups: excludedGroups,
    },
    remaining: gapsRemaining,
    zero: gapsZero,
  },
  readiness: {
    kbBuilt,
    cards: kbBuilt ? kbCards.length : null,
    pages: kbBuilt ? kbPages.length : null,
    pdfDocuments: kbBuilt ? kbDocs.length : null,
    pdfChunks: kbBuilt ? kbDocChunks.length : null,
    sitemapChars,
    sitemapTokensApprox: sitemapTokens,
    sitemapLowerBoundChars,
    sitemapUpperBoundChars,
    indexBytes,
    faculty: facultyCount !== null ? facultyCount : sourceFacultyEntries || null,
    facultySource: facultyCount !== null ? "entities" : sourceFacultyEntries ? "crawlEntries" : "missing",
    programs: programsCount !== null ? programsCount : sectionPageCount("programs"),
    departments: departmentsCount !== null ? departmentsCount : sectionPageCount("departments"),
    contacts: contactsCount !== null ? contactsCount : sectionPageCount("contact"),
    leadership: leadershipCount,
    entitySource: kbEntities ? "entities" : "sectionPageProxy",
    coldStartNote: coldStartNote || null,
  },
  commands: ["python scraper/crawl.py", "npm run build:knowledge", "node scripts/build_coverage_report.js"],
};

fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
fs.writeFileSync(OUT_MD, lines.join("\n") + "\n", "utf8");
fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2) + "\n", "utf8");

console.log(`wrote ${path.relative(ROOT, OUT_MD)}`);
console.log(`wrote ${path.relative(ROOT, OUT_JSON)}`);
console.log(
  JSON.stringify(
    {
      dataSource: report.dataSource,
      html: { found: htmlFound, indexed: htmlIndexed, thin: htmlThin, deduped: duplicatePages.length, failed: failedHtml.length },
      pdf: { discovered: discoveredPdfUrls.size, downloaded: pdfDownloaded, empty: pdfEmpty, needsOcr: pdfNeedsOcr, failed: failedPdf.length },
      gaps: gapsRemaining.map((g) => `${g.area}: ${g.count}`),
    },
    null,
    2,
  ),
);
