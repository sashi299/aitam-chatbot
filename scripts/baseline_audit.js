#!/usr/bin/env node
"use strict";
/**
 * Phase-0 baseline audit for the universal-ingestion/planner overhaul.
 *
 * Deterministic and secret-free. It reconciles crawl/KB counts, classifies
 * crawl failures and excluded URLs, inventories previous no-data/low/source-
 * less/downvoted questions from the local traffic log, and runs the chat
 * handler locally with the LLM disabled (so the baseline measures KB/routing,
 * not provider availability or credits).
 *
 * Outputs:
 *   reports/baseline_audit.json
 *   reports/baseline_audit.md
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.DISABLE_LLM = "1";
process.env.RATE_LIMIT_MAX = "100000";
process.env.RATE_LIMIT_HOURLY_MAX = "100000";
process.env.TRAFFIC_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aitam-baseline-traffic-"));

const ROOT = path.resolve(__dirname, "..");

function readJson(rel, fallback) {
  const abs = path.join(ROOT, rel);
  try {
    if (!fs.existsSync(abs)) return fallback;
    const raw = fs.readFileSync(abs, "utf8").trim();
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function extOf(url) {
  try {
    const pathname = new URL(String(url || "")).pathname.toLowerCase();
    const m = pathname.match(/\.([a-z0-9]{1,8})$/);
    return m ? `.${m[1]}` : "(none)";
  } catch (_) {
    return "(invalid)";
  }
}

function classifyFailure(f) {
  const err = String((f && (f.error || f.fetchError)) || "");
  let status = Number(f && f.status);
  if (!Number.isFinite(status)) {
    const m = err.match(/HTTP\s+(\d{3})/i);
    status = m ? Number(m[1]) : null;
  }
  if (/pdf too large|too large/i.test(err)) return "file-too-large";
  if (/non-pdf/i.test(err)) return "non-pdf-content";
  if (/no cached pdf/i.test(err)) return "no-cache";
  if (/timeout|timed out|ETIMEDOUT/i.test(err)) return "timeout";
  if (/getaddrinfo|failed to resolve|name or service|DNS/i.test(err)) return "dns";
  if (/connection|aborted|reset|refused|remote end closed/i.test(err)) return "connection";
  if (/certificate|ssl|tls/i.test(err)) return "tls";
  if (status === 404 || status === 410) return "not-found";
  if (status === 403) return "forbidden";
  if (status !== null && status >= 500) return "server-error";
  if (status !== null && status >= 400) return "client-error";
  return "other";
}

function countBy(items, keyFn) {
  const out = {};
  for (const item of items) {
    const key = keyFn(item) || "(blank)";
    out[key] = (out[key] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}

function uniqueUrls(values) {
  return [...new Set(values.filter(Boolean))].sort();
}

function summarizeCorpus() {
  const pages = readJson("data/crawl/pages.json", []);
  const pdfs = readJson("data/crawl/pdfs.json", []);
  const failures = readJson("data/crawl/failures.json", []);
  const excluded = readJson("data/crawl/excluded.json", []);
  const crawlManifest = readJson("data/crawl/manifest.json", {});
  const kbManifest = readJson("data/kb/MANIFEST.json", {});
  const pdfCatalog = readJson("data/kb/pdf_catalog.json", []);
  const entities = readJson("data/kb/entities.json", {});

  const pageUrls = uniqueUrls(pages.map((p) => p.url));
  const pdfRecordUrls = uniqueUrls(pdfs.map((p) => p.url));
  const linkedPdfUrls = [];
  const linkedFileUrls = [];
  const linkedImageUrls = [];
  for (const page of pages) {
    for (const link of page.pdfLinks || []) {
      const url = typeof link === "string" ? link : link && link.url;
      if (url) linkedPdfUrls.push(url);
    }
    for (const image of page.images || []) {
      const url = typeof image === "string" ? image : image && (image.url || image.src);
      if (url) linkedImageUrls.push(url);
    }
    // Page records preserve raw href-like fields in some crawler versions.
    for (const key of ["links", "documents", "files"]) {
      const vals = Array.isArray(page[key]) ? page[key] : [];
      for (const value of vals) {
        const url = typeof value === "string" ? value : value && value.url;
        if (url && !/\.pdf($|\?)/i.test(url)) linkedFileUrls.push(url);
      }
    }
  }

  const allPdfUrls = uniqueUrls([
    ...linkedPdfUrls,
    ...pdfRecordUrls,
    ...(Array.isArray(pdfCatalog) ? pdfCatalog.map((p) => p.url) : []),
    ...failures.filter((f) => f.kind === "pdf" || /\.pdf($|\?)/i.test(f.url || "")).map((f) => f.url),
    ...excluded.map((e) => e.url).filter((u) => /\.pdf($|\?)/i.test(u || "")),
  ]);
  const excludedFileUrls = uniqueUrls(excluded.map((e) => e.url).filter((u) => !/\.pdf($|\?)/i.test(u || "")));
  const indexedPdfSet = new Set(pdfRecordUrls);
  const catalogOnlySet = new Set(
    (Array.isArray(pdfCatalog) ? pdfCatalog : [])
      .filter((p) => p && p.url && !indexedPdfSet.has(p.url))
      .map((p) => p.url)
  );

  const pdfTextChars = pdfs.reduce((sum, p) => sum + String(p.text || "").length, 0);
  const pdfNoText = pdfs.filter((p) => !String(p.text || "").trim());
  const pdfThinText = pdfs.filter((p) => {
    const n = String(p.text || "").trim().length;
    return n > 0 && n < 80;
  });
  const facultyProfileRecords = pdfs.filter((p) => /\/faculty\/profiles\//i.test(p.url || ""));
  const facultyProfileUrls = uniqueUrls([
    ...allPdfUrls.filter((u) => /\/faculty\/profiles\//i.test(u)),
    ...facultyProfileRecords.map((p) => p.url),
  ]);

  const failureKinds = countBy(failures, (f) => f.kind || "unknown");
  const failureReasons = countBy(failures, classifyFailure);
  const excludedReasons = countBy(excluded, (e) => e.reason || "unspecified");
  const excludedExts = countBy(excludedFileUrls, extOf);
  const allDiscoveredExts = countBy(uniqueUrls([...allPdfUrls, ...excludedFileUrls, ...linkedFileUrls]), extOf);

  return {
    crawlManifest,
    kbManifest,
    counts: {
      crawlPages: pages.length,
      uniqueCrawlPageUrls: pageUrls.length,
      crawlPdfRecords: pdfs.length,
      uniquePdfRecordUrls: pdfRecordUrls.length,
      linkedPdfUrls: uniqueUrls(linkedPdfUrls).length,
      allDiscoveredPdfUrls: allPdfUrls.length,
      discoveredPdfsWithText: pdfs.filter((p) => String(p.text || "").trim().length >= 80).length,
      discoveredPdfsNoText: pdfNoText.length,
      discoveredPdfsThinText: pdfThinText.length,
      catalogOnlyNotInPdfRecords: catalogOnlySet.size,
      pdfCatalogRecords: Array.isArray(pdfCatalog) ? pdfCatalog.length : 0,
      facultyProfilePdfUrlsDiscovered: facultyProfileUrls.length,
      facultyProfilePdfRecordsWithText: facultyProfileRecords.filter((p) => String(p.text || "").trim().length >= 80).length,
      pagesWithPdfLinks: pages.filter((p) => Array.isArray(p.pdfLinks) && p.pdfLinks.length).length,
      pagesThin: pages.filter((p) => String(p.text || "").trim().length < 150).length,
      pagesJsRendered: pages.filter((p) => p.jsRendered || p.source === "playwright").length,
      imageLinksOnPages: uniqueUrls(linkedImageUrls).length,
      failures: failures.length,
      excluded: excluded.length,
      excludedNonPdfUrls: excludedFileUrls.length,
      otherLinkedFileUrls: uniqueUrls(linkedFileUrls).length,
      pdfCharsInRecords: pdfTextChars,
      htmlCharsInRecords: pages.reduce((sum, p) => sum + String(p.text || "").length, 0),
    },
    failuresByKind: failureKinds,
    failuresByReason: failureReasons,
    excludedByReason: excludedReasons,
    excludedNonPdfByExtension: excludedExts,
    discoveredByExtension: allDiscoveredExts,
    discrepancyNotes: [
      `Crawl manifest says pdfIndexed=${crawlManifest.pdfIndexed ?? "missing"}, but data/crawl/pdfs.json now contains ${pdfs.length} records.`,
      `Coverage report generated on 2026-12-14 reported 519 downloaded + 1,458 catalog-only PDFs, while current files contain ${pdfs.length} PDF records and ${catalogOnlySet.size} catalog-only URLs not present as PDF records.`,
      `KB manifest says pdfsDownloaded=${kbManifest.pdfsDownloaded ?? "missing"} and pdfsCatalogOnly=${kbManifest.pdfsCatalogOnly ?? "missing"}; pdf_catalog.json contains ${Array.isArray(pdfCatalog) ? pdfCatalog.length : 0} records.`,
    ],
    failureUrls: failures.map((f) => ({
      url: f.url,
      kind: f.kind || "unknown",
      status: f.status ?? null,
      reason: classifyFailure(f),
      error: String(f.error || f.fetchError || "").slice(0, 300),
    })),
    smallTextPdfUrls: [...pdfNoText, ...pdfThinText].slice(0, 250).map((p) => ({
      url: p.url,
      chars: String(p.text || "").trim().length,
      pages: p.pages ?? null,
      needsOcr: Boolean(p.needsOcr),
      ocr: Boolean(p.ocr),
    })),
    faculty: Array.isArray(entities.faculty) ? entities.faculty.length : 0,
  };
}

function summarizePreviousMisses() {
  const traffic = require("../netlify/functions/lib/traffic");
  const priorDir = process.env.TRAFFIC_DIR;
  let events = [];
  try {
    // Read the real local log for the baseline; handler runs below use the
    // temporary TRAFFIC_DIR set at module load.
    process.env.TRAFFIC_DIR = path.join(ROOT, "data", "traffic");
    events = traffic.readEvents({ sinceDays: 0, limit: 0 });
  } finally {
    process.env.TRAFFIC_DIR = priorDir;
  }
  const failures = traffic.summarizeFailures(events);
  const groups = Array.isArray(failures) ? failures : [];
  const adverbs = groups.map((g) => ({
    question: g.question,
    normalizedQuestion: g.normalizedQuestion,
    count: g.count,
    downvotes: g.downvotes,
    lowConfidence: g.lowConfidence,
    noSource: g.noSource,
    lastSeen: g.lastSeen,
    sampleReply: String(g.sampleReply || "").slice(0, 500),
    sourceIds: (g.sourceIds || []).slice(0, 10),
  }));

  const direct = new Map();
  for (const event of events) {
    if (!event || event.kind === "feedback" || !event.question) continue;
    const reply = String(event.reply || "");
    const isMiss =
      event.lowConfidence === true ||
      !event.sourceIds?.length ||
      /not available|could not find|temporary problem|i hit a temporary problem/i.test(reply);
    if (!isMiss) continue;
    const key = traffic.normalizeQuestion(event.question);
    const prev = direct.get(key) || {
      question: String(event.question).trim(),
      normalizedQuestion: key,
      count: 0,
      lowConfidence: 0,
      noSource: 0,
      lastSeen: "",
      answerModes: {},
      sampleReply: "",
    };
    prev.count += 1;
    if (event.lowConfidence) prev.lowConfidence += 1;
    if (!event.sourceIds?.length) prev.noSource += 1;
    if (event.answerMode) prev.answerModes[event.answerMode] = (prev.answerModes[event.answerMode] || 0) + 1;
    if (!prev.lastSeen || String(event.ts || "") > prev.lastSeen) {
      prev.lastSeen = String(event.ts || "");
      prev.sampleReply = reply.slice(0, 500);
    }
    direct.set(key, prev);
  }
  const directGroups = [...direct.values()].sort((a, b) => b.count - a.count || a.question.localeCompare(b.question));

  return {
    eventsScanned: events.length,
    summarizeFailureGroups: adverbs.length,
    directMissGroups: directGroups.length,
    groups: directGroups,
    trafficSummaryGroups: adverbs,
  };
}

async function runHandler(turns) {
  const { handler } = require("../netlify/functions/chat");
  const started = Date.now();
  const messages = turns.map((content) => ({ role: "user", content }));
  const event = {
    httpMethod: "POST",
    headers: { "content-type": "application/json", origin: "https://aitam-chatbot.vercel.app" },
    body: JSON.stringify({ messages }),
  };
  const res = await handler(event);
  let body = {};
  try { body = JSON.parse(res.body || "{}"); } catch (_) {}
  const reply = String(body.reply || "");
  return {
    turns,
    statusCode: res.statusCode,
    latencyMs: Date.now() - started,
    answerMode: body.answerMode || null,
    confidence: body.confidence ?? null,
    lowConfidence: Boolean(body.lowConfidence),
    blank: !reply.trim(),
    noData: body.answerMode === "no-data" || body.answerMode === "error-fallback" || /could not find a clear answer|not available|temporary problem answering/i.test(reply),
    clarify: body.clarify || null,
    sources: body.sources || [],
    sourceUrls: (body.sources || []).map((s) => s.url).filter(Boolean),
    suggestions: body.suggestions || [],
    papers: Array.isArray(body.papers) ? body.papers.map((p) => ({
      subjectName: p.subjectName || null,
      subjectCode: p.subjectCode || null,
      branch: p.branch || null,
      regulation: p.regulation || null,
      downloadUrl: p.downloadUrl || p.sourceUrl || null,
    })) : [],
    replyPreview: reply.slice(0, 900),
  };
}

async function runScenarios(previousGroups) {
  const scenarios = [
    { name: "acceptance: dr b kiran kumar", turns: ["dr b kiran kumar"] },
    { name: "acceptance: kiran kumar sir", turns: ["kiran kumar sir"] },
    { name: "acceptance: B Kiran Kumar cse", turns: ["B Kiran Kumar cse"] },
    { name: "acceptance: Telugu Kiran Kumar", turns: ["కిరణ్ కుమార్"] },
    { name: "acceptance: joined dr.b.kirankumar", turns: ["dr.b.kirankumar"] },
    { name: "acceptance: bare Kiran Kumar", turns: ["Kiran Kumar"] },
    { name: "followup: subjects after person", turns: ["dr b kiran kumar", "subjects"] },
    { name: "followup: papers after person", turns: ["dr b kiran kumar", "papers"] },
    { name: "compound: DBMS teacher + paper", turns: ["who teaches DBMS in CSE 3-2 and where is last year's paper"] },
    { name: "one-word: faculty", turns: ["faculty"] },
    { name: "one-word: hod", turns: ["hod"] },
    { name: "one-word: fos question papers", turns: ["fos question papers"] },
    { name: "one-word: dbms", turns: ["dbms"] },
    { name: "one-word: principal", turns: ["principal"] },
    { name: "one-word: fees", turns: ["fees"] },
    { name: "one-word: hostel", turns: ["hostel"] },
    { name: "one-word: bus", turns: ["bus"] },
    { name: "one-word: placements", turns: ["placements"] },
    { name: "one-word: silver jubilee", turns: ["silver jubilee"] },
    { name: "followup: MFCS papers", turns: ["MFCS papers"] },
    { name: "followup: show page 2", turns: ["MFCS papers", "show page 2"] },
    { name: "followup: download PDF", turns: ["MFCS papers", "download PDF"] },
    { name: "previous failure: CSE faculty names list", turns: ["CSE faculty names list"] },
    { name: "previous failure: how many CSE faculty", turns: ["How many faculty members are in CSE?"] },
    { name: "messy: eligibility Tanglish", turns: ["eligible avvalante entha percentage"] },
    { name: "messy: all-years syllabus", turns: ["all 4 years CSE syllabus"] },
    { name: "messy: DBMS units", turns: ["DBMS units"] },
    { name: "gibberish", turns: ["xyzzy nonsense qq"] },
  ];

  for (const group of previousGroups.slice(0, 25)) {
    const q = String(group.question || "").trim();
    if (q && !scenarios.some((s) => s.turns[s.turns.length - 1].toLowerCase() === q.toLowerCase())) {
      scenarios.push({ name: `previous miss: ${q.slice(0, 80)}`, turns: [q] });
    }
  }

  const results = [];
  for (const scenario of scenarios) {
    try {
      const result = await runHandler(scenario.turns);
      results.push({ name: scenario.name, ...result });
    } catch (err) {
      results.push({
        name: scenario.name,
        turns: scenario.turns,
        harnessError: String(err && err.message || err).slice(0, 500),
        blank: true,
        noData: true,
        sources: [],
        sourceUrls: [],
        papers: [],
        suggestions: [],
        clarify: null,
      });
    }
  }
  return results;
}

function markdown(report) {
  const c = report.corpus.counts;
  const lines = [];
  lines.push("# AITAM Chatbot Phase-0 Baseline Audit");
  lines.push("");
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push("");
  lines.push("Handler scenarios run locally with `DISABLE_LLM=1`; traffic logging redirected to a temporary directory. This measures deterministic KB/routing before changes. Production LLM measurement is reserved for final testing.");
  lines.push("");
  lines.push("## Corpus reconciliation");
  lines.push("");
  lines.push(`- Crawl pages: ${c.crawlPages} records / ${c.uniqueCrawlPageUrls} unique URLs; thin (<150 chars): ${c.pagesThin}; JS-rendered: ${c.pagesJsRendered}.`);
  lines.push(`- PDF records with extracted text: ${c.discoveredPdfsWithText}; no-text records: ${c.discoveredPdfsNoText}; thin-text records: ${c.discoveredPdfsThinText}; catalog-only URLs not in PDF records: ${c.catalogOnlyNotInPdfRecords}; all discovered PDF URLs: ${c.allDiscoveredPdfUrls}.`);
  lines.push(`- Faculty profile PDF URLs discovered: ${c.facultyProfilePdfUrlsDiscovered}; records with text: ${c.facultyProfilePdfRecordsWithText}.`);
  lines.push(`- Crawl failures: ${c.failures}; excluded URLs: ${c.excluded}; non-PDF excluded URLs: ${c.excludedNonPdfUrls}; other linked file URLs captured in page objects: ${c.otherLinkedFileUrls}.`);
  lines.push(`- Image links present on pages: ${c.imageLinksOnPages} unique URLs (page records preserve links; OCR/indexing of standalone images is Phase 1).`);
  lines.push("");
  for (const note of report.corpus.discrepancyNotes) lines.push(`- Note: ${note}`);
  lines.push("");
  lines.push("### Failures by reason");
  lines.push("");
  for (const [reason, count] of Object.entries(report.corpus.failuresByReason)) lines.push(`- ${reason}: ${count}`);
  lines.push("");
  lines.push("### Excluded non-PDF URLs by extension");
  lines.push("");
  for (const [ext, count] of Object.entries(report.corpus.excludedNonPdfByExtension)) lines.push(`- ${ext}: ${count}`);
  lines.push("");
  lines.push("### Discovered URLs by extension");
  lines.push("");
  for (const [ext, count] of Object.entries(report.corpus.discoveredByExtension)) lines.push(`- ${ext}: ${count}`);
  lines.push("");
  lines.push("## Previous misses from traffic log");
  lines.push("");
  lines.push(`- Events scanned: ${report.previousMisses.eventsScanned}; direct miss groups: ${report.previousMisses.directMissGroups}; traffic-summary groups: ${report.previousMisses.summarizeFailureGroups}.`);
  lines.push("");
  for (const group of report.previousMisses.groups.slice(0, 40)) {
    lines.push(`- ${group.question} — count ${group.count}, lowConfidence ${group.lowConfidence}, noSource ${group.noSource}, modes ${JSON.stringify(group.answerModes)}`);
  }
  lines.push("");
  lines.push("## Deterministic handler baseline");
  lines.push("");
  lines.push("| Scenario | Mode | Conf | Blank | No-data | Clarify | Sources | Papers | Latency ms |");
  lines.push("|---|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of report.scenarios) {
    lines.push(`| ${String(r.name).replace(/\|/g, "\\|")} | ${r.answerMode || r.harnessError || "—"} | ${r.confidence ?? "—"} | ${r.blank ? "yes" : "no"} | ${r.noData ? "yes" : "no"} | ${r.clarify ? "yes" : "no"} | ${(r.sourceUrls || []).length} | ${(r.papers || []).length} | ${r.latencyMs ?? "—"} |`);
  }
  lines.push("");
  lines.push("## Scenario reply previews");
  lines.push("");
  for (const r of report.scenarios) {
    lines.push(`### ${r.name}`);
    lines.push("");
    lines.push(`- Turns: ${JSON.stringify(r.turns)}`);
    lines.push(`- Mode: ${r.answerMode || "harness-error"}; confidence: ${r.confidence ?? "—"}; sources: ${(r.sourceUrls || []).join(", ") || "—"}`);
    lines.push("");
    lines.push(String(r.harnessError || r.replyPreview || "").replace(/\n+/g, "\n").slice(0, 1200));
    lines.push("");
  }
  return lines.join("\n");
}

async function main() {
  const corpus = summarizeCorpus();
  const previousMisses = summarizePreviousMisses();
  const scenarios = await runHandler.length >= 0 ? await runScenarios(previousMisses.groups) : [];
  const report = {
    generatedAt: new Date().toISOString(),
    mode: "local-deterministic-baseline",
    corpus,
    previousMisses,
    scenarios,
    summary: {
      scenarioCount: scenarios.length,
      blank: scenarios.filter((s) => s.blank).length,
      noData: scenarios.filter((s) => s.noData).length,
      clarify: scenarios.filter((s) => s.clarify).length,
      withSources: scenarios.filter((s) => (s.sourceUrls || []).length).length,
      withPapers: scenarios.filter((s) => (s.papers || []).length).length,
    },
  };

  fs.mkdirSync(path.join(ROOT, "reports"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "reports", "baseline_audit.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(ROOT, "reports", "baseline_audit.md"), markdown(report) + "\n", "utf8");
  console.log(JSON.stringify({
    corpusCounts: corpus.counts,
    failuresByReason: corpus.failuresByReason,
    previousMissGroups: previousMisses.directMissGroups,
    scenarioSummary: report.summary,
  }, null, 2));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.stack || err);
    process.exit(1);
  });
}

module.exports = { summarizeCorpus, summarizePreviousMisses, classifyFailure };
