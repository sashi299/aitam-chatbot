const test = require("node:test");
const assert = require("node:assert/strict");

const PS = require("../../netlify/functions/lib/paper-scope");
const { extractQpFilters, searchQuestionPapers } = require("../../netlify/functions/lib/qp-search");
const { searchStaticPapers } = require("../../netlify/functions/lib/static-catalogue");

test("scope: branch-exclusive, shared, common and unrelated are distinct", () => {
  assert.equal(PS.scopeOf({ branch: "CSE" }, "CSE"), "exact");
  assert.equal(PS.scopeOf({ branch: "CSE/ECE" }, "ECE"), "multi");
  assert.equal(PS.scopeOf({ branch: "ALL" }, "CSD"), "common");
  assert.equal(PS.scopeOf({ branches: ["ALL"] }, "CSD"), "common");
  assert.equal(PS.scopeOf({ branch: "MECH" }, "CSD"), "other");
  // No branch requested keeps the legacy "exact" meaning.
  assert.equal(PS.scopeOf({ branch: "ALL" }, ""), "exact");
});

test("dedupe: same document collapses, different exam sessions stay", () => {
  const base = {
    subjectCode: "23EST206",
    branch: "ALL",
    academicYear: "2025-26",
    examType: "Regular",
    pageCount: 1,
    originalFilename: "23EST206.pdf",
    id: 1,
  };
  const copy = { ...base, id: 2, examDate: "" };
  const otherSession = { ...base, id: 3, examDate: "2026-04-28" };
  const differentYear = { ...base, id: 4, academicYear: "2024-25", examDate: "2025-04-20" };

  assert.equal(PS.identityKey(base), PS.identityKey(copy));
  assert.notEqual(PS.identityKey(base), PS.identityKey(differentYear));

  const out = PS.dedupePapers([
    { ...base, scope: "common" },
    { ...copy, scope: "common" },
    { ...otherSession, scope: "common", examDate: "2026-04-28" },
    { ...differentYear, scope: "common", academicYear: "2024-25", examDate: "2025-04-20" },
  ]);
  assert.equal(out.length, 3, "duplicate copy must collapse, distinct sessions must remain");
  assert.deepEqual(new Set(out.map((p) => p.id)), new Set([1, 3, 4]));
});

test("scope ordering puts exact before shared before common", () => {
  const sorted = PS.sortPapers([
    { scope: "common", subjectCode: "A" },
    { scope: "multi", subjectCode: "B" },
    { scope: "exact", subjectCode: "C" },
  ]);
  assert.deepEqual(sorted.map((p) => p.scope), ["exact", "multi", "common"]);
});

test("provenance: the GitHub asset host is never labelled as the official source", () => {
  const fields = PS.sourceFields({
    sourceUrl: "https://sashi299.github.io/aitam-qp-data/papers/qp_1/p.pdf",
    downloadUrl: "https://sashi299.github.io/aitam-qp-data/papers/qp_1/p.pdf",
    sourcePageUrl: "https://exams.adityatekkali.edu.in/qpdownloads.php?page=2",
    pages: [
      { imageUrl: "https://sashi299.github.io/aitam-qp-data/papers/qp_1/1.webp", thumbUrl: null },
    ],
  });
  assert.match(fields.assetPdfUrl, /^https:\/\/sashi299\.github\.io\//);
  assert.match(fields.officialSourcePageUrl, /adityatekkali\.edu\.in/);
  assert.doesNotMatch(String(fields.officialSourcePageUrl), /github/);
  assert.equal(fields.officialSourcePdfUrl, null);
  assert.match(fields.sourceLabel, /Archived PDF copy/);
  assert.equal(fields.pageImageUrls.length, 1);
  assert.equal(fields.thumbnailUrls.length, 1, "thumbnail falls back to the page image");
});

test("static search: common papers are never presented as exact branch matches", () => {
  const filters = extractQpFilters("csd 2-1 papers", "");
  const res = searchStaticPapers(filters, 30);
  assert.equal(res.totalUnique, res.papers.length);
  assert.equal(res.counts.exact, 0, "CSD II-I has no branch-exclusive paper in the catalogue");
  assert.equal(res.counts.multi, 0);
  assert.ok(res.counts.common > 0, "expected common-to-all II-I papers");
  for (const p of res.papers) {
    assert.equal(p.scope, "common");
    assert.notEqual(p.matchType, "exact", "common paper must not be labelled exact");
    assert.equal(p.branch, "ALL");
    assert.doesNotMatch(String(p.officialSourcePageUrl), /github/, "official source must be AITAM");
    assert.match(String(p.assetPdfUrl), /^https:\/\//);
  }
  // No unrelated branch may leak in.
  assert.ok(res.papers.every((p) => String(p.branch).toUpperCase() === "ALL"));
});

test("static search: broad listing reports a unique total and paginates", () => {
  const filters = extractQpFilters("cse 2-1 papers", "");
  const full = searchStaticPapers(filters, 60);
  assert.ok(full.totalUnique > 10, `expected many CSE II-I papers, got ${full.totalUnique}`);
  const page = searchStaticPapers(filters, 10);
  assert.equal(page.papers.length, 10);
  assert.equal(page.totalUnique, full.totalUnique, "total must not change with page size");
  assert.equal(page.hasMore, true);
  // Every returned paper belongs to CSE or is common to all branches.
  for (const p of page.papers) {
    const branches = PS.branchesOf(p);
    assert.ok(branches.includes("CSE") || branches.includes("ALL"), `unrelated branch: ${p.branch}`);
  }
  const ids = page.papers.map((p) => PS.identityKey(p));
  assert.equal(new Set(ids).size, ids.length, "no duplicate document in one page");
});

test("chat handler answers pure paper listings deterministically (no LLM relabelling)", async () => {
  const savedDb = process.env.DATABASE_URL;
  const savedKeys = {};
  for (const k of ["LLM_API_KEY", "GEMINI_API_KEY", "GEMINI_API_KEY_2", "GROQ_API_KEY", "OPENAI_API_KEY"]) {
    savedKeys[k] = process.env[k];
    delete process.env[k];
  }
  delete process.env.DATABASE_URL;
  try {
    const { handler } = require("../../netlify/functions/chat");
    const ask = async (content, ip) => {
      const res = await handler({
        httpMethod: "POST",
        headers: { origin: "https://aitam-chatbot.vercel.app", "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify({ messages: [{ role: "user", content }] }),
      });
      return JSON.parse(res.body);
    };
    const csd = await ask("csd 2-1 papers", "203.0.113.201");
    assert.equal(csd.answerMode, "papers-direct");
    assert.match(csd.reply, /Common to all branches/);
    assert.doesNotMatch(csd.reply, /Exact branch match/);
    assert.ok(csd.papersAllCommon || csd.papers.every((p) => p.scope === "common"));
    assert.ok(!(csd.sources || []).some((s) => /github\.io|githubusercontent/.test(s.url)), "sources must not cite the asset host");
    // "all subjects question papers" is a paper listing, not a syllabus clarify.
    const allSubjects = await ask("CSD 2-1 all subjects question papers", "203.0.113.202");
    assert.equal(allSubjects.answerMode, "papers-direct");
    assert.ok(allSubjects.papers.length > 0);
  } finally {
    if (savedDb !== undefined) process.env.DATABASE_URL = savedDb;
    for (const [k, v] of Object.entries(savedKeys)) {
      if (v !== undefined) process.env[k] = v;
    }
  }
});

test("widget keeps the full API listing so Show-more can reveal beyond the first six", () => {
  const fs = require("fs");
  const path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "../../public/widget.js"), "utf8");
  const start = src.indexOf("function normalizePapers");
  const end = src.indexOf("function renderPapers", start);
  assert.ok(start > 0 && end > start, "normalizePapers/renderPapers not found");
  const normalizeBody = src.slice(start, end);
  assert.doesNotMatch(normalizeBody, /\.slice\(0,\s*6\)/, "normalizePapers must not truncate broad listings to the first six");
  assert.match(normalizeBody, /\.slice\(0,\s*60\)/);
  assert.match(src, /Show more papers/, "renderPapers must keep the incremental reveal");
});

test("database path falls back to the catalogue when no DATABASE_URL is configured", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const res = await searchQuestionPapers(extractQpFilters("csd 2-1 papers", ""), 30);
    assert.equal(res.configured, true);
    assert.ok(Array.isArray(res.papers));
    assert.equal(typeof res.totalUnique, "number");
    assert.equal(res.counts.exact, 0);
    assert.ok(res.counts.common > 0);
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});
