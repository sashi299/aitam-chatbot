const test = require("node:test");
const assert = require("node:assert/strict");

const PS = require("../../netlify/functions/lib/paper-scope");
const {
  extractQpFilters,
  searchQuestionPapers,
  isQuestionPaperQuery,
  buildQpClarification,
  buildQpClarificationIfNeeded,
} = require("../../netlify/functions/lib/qp-search");
const { searchStaticPapers } = require("../../netlify/functions/lib/static-catalogue");
const T = require("../../netlify/functions/lib/text");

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
  // Same session/set re-rendered as an 8-page annotated copy from another
  // file: page count and filename differ, identity must not.
  const copy = { ...base, id: 2, examDate: "", pageCount: 8, originalFilename: "solutions.pdf" };
  const otherSession = { ...base, id: 3, examDate: "2026-04-28" };
  const differentYear = { ...base, id: 4, academicYear: "2024-25", examDate: "2025-04-20" };

  assert.equal(PS.identityKey(base), PS.identityKey(copy));
  assert.notEqual(PS.identityKey(base), PS.identityKey({ ...base, set: "2" }), "different paper set must stay separate");
  assert.notEqual(
    PS.identityKey({ ...base, programme: "B.Tech", regulation: "AR23", studentYear: "II", semester: "I", set: "1" }),
    PS.identityKey({ ...base, programme: "B.Tech", regulation: "AR23", studentYear: "III", semester: "II", set: "1" }),
    "different year/semester slot must stay separate"
  );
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

test("dedupe keeps the compact question paper over the annotated copy", () => {
  const core = {
    programme: "B.Tech",
    subjectCode: "20ECT202",
    branch: "ECE",
    academicYear: "2025-26",
    regulation: "AR20",
    studentYear: "II",
    semester: "I",
    examType: "Regular & Supplementary",
    examDate: "November 2025",
    set: "1",
    scope: "exact",
    classificationStatus: "classified",
    classificationConfidence: 0.985,
  };
  const annotated = { ...core, id: 9, pageCount: 8, pages: [{ imageUrl: "a" }] };
  const compact = { ...core, id: 8, pageCount: 1, pages: [{ imageUrl: "b" }] };
  const out = PS.dedupePapers([annotated, compact]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 8, "compact 1-page paper must win over the 8-page annotated rendering");
  // Set-2 of the same subject/session is a different paper and must survive.
  const set2 = { ...core, id: 10, set: "2", pageCount: 1, pages: [{ imageUrl: "c" }] };
  assert.equal(PS.dedupePapers([compact, set2]).length, 2);
});

test("Tanglish and Telugu-script paper asks extract branch/slot without a bogus subject", () => {
  const tanglish = extractQpFilters("Naa branch CSD, 2-1 papers undha?", "");
  assert.equal(tanglish.branch, "CSD");
  assert.equal(tanglish.studentYear, "II");
  assert.equal(tanglish.semester, "I");
  assert.equal(tanglish.subject, "", "Tanglish filler must not become a subject filter");

  const teluguCsd = extractQpFilters("సీఎస్డీ 2-1 పేపర్లు చెప్పండి", "");
  assert.equal(teluguCsd.branch, "CSD", "Telugu-script CSD must be detected");
  assert.equal(teluguCsd.subject, "");

  const teluguCse = extractQpFilters("సీఎస్ఈ 3-2 పేపర్లు", "");
  assert.equal(teluguCse.branch, "CSE");
  assert.equal(teluguCse.studentYear, "III");

  const norm = T.normalizeQuery("డీబీఎంఎస్ పేపర్లు కావాలి");
  assert.match(norm.text, /\bdbms\b/, "Telugu DBMS must normalize to dbms");
  assert.match(norm.text, /\bpapers\b/);
});

test("'old questions' phrasing is a paper ask with no bogus subject, and slot-only asks clarify the branch", () => {
  assert.equal(isQuestionPaperQuery("2-1 sem old questions"), true);
  const f = extractQpFilters("2-1 sem old questions", "");
  assert.equal(f.subject, "", "the word 'questions' must not become a subject filter");
  assert.equal(f.branch, "");
  assert.equal(f.studentYear, "II");
  assert.equal(f.semester, "I");

  const clar = buildQpClarification("2-1 sem old questions", "", null);
  assert.ok(clar, "slot-only ask without a branch must clarify");
  assert.match(clar.question, /Which branch/);
  assert.ok(clar.buttons.length >= 3);
  assert.ok(clar.buttons.every((b) => /2-1/.test(b.value)), "clarify buttons must preserve the II-I slot");

  // Explicit "all" is a listing request, not a clarification.
  assert.equal(buildQpClarification("all 2-1 papers", "", null), null);
});

test("non-B.Tech programmes are their own archive dimension: broad asks list papers, never clarify the branch", async () => {
  // Live failure: "MBA 1-2 papers" / "MCA papers" stopped at "Which branch are
  // you studying?" for every non-B.Tech group. MBA/MCA/BBA/BCA/M.Tech papers
  // carry branch=<programme> in the catalogue, so the programme must fill
  // the branch filter when no B.Tech branch was named.
  const cases = [
    ["MBA 1-2 papers", "MBA", "I", "II"],
    ["MCA 1-2 papers", "MCA", "I", "II"],
    ["BBA 1-1 papers", "BBA", "I", "I"],
    ["BCA 1-2 papers", "BCA", "I", "II"],
    ["M.Tech 1-1 papers", "M.Tech", "I", "I"],
    ["MBA papers", "MBA", "", ""],
  ];
  for (const [q, prog, yr, sem] of cases) {
    const f = extractQpFilters(q, "");
    assert.equal(f.programme, prog, `${q}: programme`);
    assert.equal(f.branch, prog, `${q}: programme must mirror into branch`);
    assert.equal(f.studentYear, yr, `${q}: studentYear`);
    assert.equal(f.semester, sem, `${q}: semester`);
    assert.equal(f.subject, "", `${q}: programme word must not become a subject`);
    assert.equal(buildQpClarificationIfNeeded(q, ""), null, `${q}: must not stop at branch clarification`);
    const r = await searchQuestionPapers(f, 60);
    assert.ok((r.papers || []).length > 0, `${q}: verified papers must be returned`);
    assert.ok(
      r.papers.every((p) => String(p.programme || "").toUpperCase() === prog.toUpperCase()),
      `${q}: every returned paper must belong to ${prog}`,
    );
    assert.ok(
      r.papers.every((p) => p.scope === "exact" || p.scope === "common"),
      `${q}: programme papers must never be labelled with another dimension`,
    );
  }
  // B.Tech and bare slot asks still need a branch: clarification stays.
  assert.ok(buildQpClarificationIfNeeded("B.Tech 2-1 papers", ""), "B.Tech without a branch must still clarify");
  assert.ok(buildQpClarificationIfNeeded("2-1 papers", ""), "bare slot ask must still clarify");
  // An explicitly named B.Tech branch is never overridden by a programme word.
  assert.equal(extractQpFilters("CSE 3-2 papers", "").branch, "CSE");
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

test("static search: compact and annotated copies of one session/set appear once", () => {
  for (const [query, code] of [
    ["ECE 2-1 papers", "20ECT202"],
    ["CIVIL 2-1 papers", "20CET203"],
  ]) {
    const res = searchStaticPapers(extractQpFilters(query, ""), 60);
    const mine = res.papers.filter((p) => p.subjectCode === code);
    const november = mine.filter((p) => /november 2025/i.test(String(p.examDate || "")));
    assert.equal(november.length, 1, `${code} Nov-2025 session/set must appear exactly once for ${query}, got ${mine.length} rows`);
    // The other sessions (Jan-2025 / Mar-2026 supplementary) stay separate.
    assert.equal(mine.length, 3, `${code} has 3 distinct sessions in the catalogue, got ${mine.length}`);
  }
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
    // Tanglish phrasing of the same ask.
    const tanglish = await ask("Naa branch CSD, 2-1 papers undha?", "203.0.113.203");
    assert.equal(tanglish.answerMode, "papers-direct", `Tanglish ask must be a paper listing, got ${tanglish.answerMode}`);
    assert.ok(tanglish.papers.every((p) => p.scope === "common"), "Tanglish CSD II-I must stay common-only");
    // Telugu-script branch code.
    const telugu = await ask("సీఎస్డీ 2-1 పేపర్లు చెప్పండి", "203.0.113.204");
    assert.equal(telugu.answerMode, "papers-direct", `Telugu ask must be a paper listing, got ${telugu.answerMode}`);
    assert.equal(telugu.papers.length, 3, "Telugu CSD II-I must return the same 3 common papers");
    assert.ok(telugu.papers.every((p) => p.scope === "common"));
    assert.ok(!(telugu.sources || []).some((s) => /github\.io|githubusercontent/.test(s.url)));
    // Slot-only "old questions" ask: one branch clarification, no papers.
    const slotOnly = await ask("2-1 sem old questions", "203.0.113.205");
    assert.equal(slotOnly.answerMode, "clarify", `slot-only ask must clarify, got ${slotOnly.answerMode}`);
    assert.equal((slotOnly.papers || []).length, 0);
    assert.match(slotOnly.reply, /Which branch/);
  } finally {
    if (savedDb !== undefined) process.env.DATABASE_URL = savedDb;
    for (const [k, v] of Object.entries(savedKeys)) {
      if (v !== undefined) process.env[k] = v;
    }
  }
});

test("typo subjects canonicalize to the verified catalogue subject", async () => {
  const { canonicalSubjectText } = require("../../netlify/functions/lib/qp-search");
  assert.equal(canonicalSubjectText("DBSM"), "DBMS");
  assert.equal(canonicalSubjectText("databse"), "database");
  const f = extractQpFilters("CSE 3-2 DBSM papers", "");
  assert.equal(f.branch, "CSE");
  assert.equal(f.subject, "DBMS");
  // Static search must return the real DBMS papers, not syllabus rows.
  const st = searchStaticPapers(f, 20);
  assert.ok(st.papers.length > 0, "DBSM typo must resolve to indexed DBMS papers");
  assert.ok(st.papers.every((p) => p.matchType !== "catalog"), "typo search must return verified papers");
  assert.ok(st.papers.some((p) => /database management/i.test(p.subjectName || "")));
});

test("chat handler: typo listing and dimension-only follow-up are papers-direct", async () => {
  const savedDb = process.env.DATABASE_URL;
  const savedKeys = {};
  for (const k of ["LLM_API_KEY", "GEMINI_API_KEY", "GEMINI_API_KEY_2", "GROQ_API_KEY", "OPENAI_API_KEY"]) {
    savedKeys[k] = process.env[k];
    delete process.env[k];
  }
  delete process.env.DATABASE_URL;
  try {
    const { handler } = require("../../netlify/functions/chat");
    const askMsgs = async (messages, ip) => {
      const res = await handler({
        httpMethod: "POST",
        headers: { origin: "https://aitam-chatbot.vercel.app", "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify({ messages }),
      });
      return JSON.parse(res.body);
    };
    const typo = await askMsgs([{ role: "user", content: "CSE 3-2 DBSM papers" }], "203.0.113.206");
    assert.equal(typo.answerMode, "papers-direct", `typo listing must be deterministic, got ${typo.answerMode}`);
    assert.ok(typo.papers.length > 0);
    assert.ok(typo.papers.some((p) => /database management/i.test(p.subjectName || "")));
    assert.ok(!(typo.sources || []).some((s) => /github\.io|githubusercontent/.test(s.url)));
    // Dimension-only follow-up after a subject paper ask inherits subject.
    const follow = await askMsgs(
      [
        { role: "user", content: "DBMS papers" },
        { role: "assistant", content: "Which branch?" },
        { role: "user", content: "CSE 3-2" },
      ],
      "203.0.113.207"
    );
    assert.equal(follow.answerMode, "papers-direct", `follow-up must be deterministic, got ${follow.answerMode}: ${follow.reply}`);
    assert.ok(follow.papers.length > 0);
    assert.ok(
      follow.papers.every((p) => p.scope !== "other"),
      "follow-up papers must all apply to CSE"
    );
    assert.ok(follow.papers.some((p) => /database management systems/i.test(p.subjectName || "")));
  } finally {
    if (savedDb !== undefined) process.env.DATABASE_URL = savedDb;
    for (const [k, v] of Object.entries(savedKeys)) {
      if (v !== undefined) process.env[k] = v;
    }
  }
});

test("joined-word paper asks split into branch/slot/subject dimensions", async () => {
  const { splitJoinedQpTokens } = require("../../netlify/functions/lib/qp-search");
  assert.equal(splitJoinedQpTokens("csd2-1papers"), "csd 2-1 papers");
  assert.equal(splitJoinedQpTokens("dbmspapers"), "dbms papers");
  assert.equal(splitJoinedQpTokens("cse23cst208papers"), "cse 23cst208 papers");
  assert.equal(splitJoinedQpTokens("newspaper"), "newspaper");
  assert.equal(splitJoinedQpTokens("civilization syllabus"), "civilization syllabus");
  assert.equal(isQuestionPaperQuery("csd2-1papers"), true);
  assert.equal(isQuestionPaperQuery("newspaper"), false);
  const f = extractQpFilters("csd2-1papers", "");
  assert.equal(f.branch, "CSD");
  assert.equal(f.studentYear, "II");
  assert.equal(f.semester, "I");
  assert.equal(f.subject, "");
  const code = extractQpFilters("cse23cst208papers", "");
  assert.equal(code.subjectCode, "23CST208");
  const civ = extractQpFilters("civilization syllabus", "");
  assert.equal(civ.branch, "", "civilization must not become branch CIVIL");
});

test("chat handler answers joined-word listing deterministically with real papers", async () => {
  const savedDb = process.env.DATABASE_URL;
  const savedKeys = {};
  for (const k of ["LLM_API_KEY", "GEMINI_API_KEY", "GEMINI_API_KEY_2", "GROQ_API_KEY", "OPENAI_API_KEY"]) {
    savedKeys[k] = process.env[k];
    delete process.env[k];
  }
  delete process.env.DATABASE_URL;
  try {
    const { handler } = require("../../netlify/functions/chat");
    const res = await handler({
      httpMethod: "POST",
      headers: { origin: "https://aitam-chatbot.vercel.app", "content-type": "application/json", "x-forwarded-for": "203.0.113.208" },
      body: JSON.stringify({ messages: [{ role: "user", content: "csd2-1papers" }] }),
    });
    const body = JSON.parse(res.body);
    assert.equal(body.answerMode, "papers-direct", `joined ask must list papers deterministically, got ${body.answerMode}: ${body.reply}`);
    assert.equal(body.papers.length, 3);
    assert.ok(body.papers.every((p) => p.scope === "common"));
  } finally {
    if (savedDb !== undefined) process.env.DATABASE_URL = savedDb;
    for (const [k, v] of Object.entries(savedKeys)) {
      if (v !== undefined) process.env[k] = v;
    }
  }
});

test("chat handler answers English all-years syllabus asks with the deterministic subject list", async () => {
  const savedDb = process.env.DATABASE_URL;
  const savedKeys = {};
  for (const k of ["LLM_API_KEY", "GEMINI_API_KEY", "GEMINI_API_KEY_2", "GROQ_API_KEY", "OPENAI_API_KEY"]) {
    savedKeys[k] = process.env[k];
    delete process.env[k];
  }
  delete process.env.DATABASE_URL;
  try {
    const { handler } = require("../../netlify/functions/chat");
    const res = await handler({
      httpMethod: "POST",
      headers: { origin: "https://aitam-chatbot.vercel.app", "content-type": "application/json", "x-forwarded-for": "203.0.113.209" },
      body: JSON.stringify({ messages: [{ role: "user", content: "all 4 years CSE syllabus" }] }),
    });
    const body = JSON.parse(res.body);
    assert.equal(body.answerMode, "syllabus-direct", `expected deterministic syllabus reply, got ${body.answerMode}: ${body.reply}`);
    assert.match(body.reply, /\b\d{2}[A-Z]{2,4}\d{3}/, "direct reply must list real course codes");
    assert.ok((body.sources || []).length > 0, "syllabus-direct must cite the syllabus document(s)");
    assert.ok(!(body.sources || []).some((s) => /github\.io|githubusercontent/.test(s.url)));
  } finally {
    if (savedDb !== undefined) process.env.DATABASE_URL = savedDb;
    for (const [k, v] of Object.entries(savedKeys)) {
      if (v !== undefined) process.env[k] = v;
    }
  }
});

test("MBA syllabus lists real 4-digit-code subjects; MCA falls back honestly to its regulations document", async () => {
  const { _handleSyllabusIntent } = require("../../netlify/functions/chat");
  // MBA AR25 structure tables use glued/reversed headings and 4-digit codes
  // (25MBA1009): the deterministic list must come from the official document.
  const mba = await _handleSyllabusIntent("MBA 1-2 AR25 syllabus", "");
  assert.ok(mba && mba.directReply, "MBA syllabus must produce a deterministic subject list");
  assert.match(mba.directReply, /Financial Management \(25MBA1009\)/);
  assert.match(mba.directReply, /Marketing Management \(25MBA1011\)/);
  assert.ok(!/Lectures/.test(mba.directReply), "table legend text must not leak into subject names");
  assert.ok(mba.sources.some((s) => /AR-25_MBA\.pdf/.test(s.url)), "MBA list must cite the AR25 MBA document");
  // MCA detailed tables are not indexed yet: never parse notification/
  // timetable chunks as subjects — point at the official regulations doc.
  const mca = await _handleSyllabusIntent("MCA 1-1 AR24 syllabus", "");
  assert.ok(mca && mca.directReply, "MCA syllabus must answer honestly instead of clarifying the branch");
  assert.match(mca.directReply, /not indexed/i);
  assert.ok(mca.sources.length && mca.sources.every((s) => !/timetable|notification/i.test(`${s.title} ${s.url}`)), "MCA fallback must not cite timetables/notifications");
  assert.ok(mca.sources.some((s) => /MCA/i.test(`${s.title} ${s.url}`)), "MCA fallback must cite an MCA document");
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

test("widget automatically retries a transient network failure once, but never an abort", () => {
  const fs = require("fs");
  const path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "../../public/widget.js"), "utf8");
  const start = src.indexOf("function isRetryableNetworkError");
  const end = src.indexOf("function clearRetries", start);
  assert.ok(start > 0 && end > start, "network-retry helpers not found");
  const block = src.slice(start, end);
  assert.match(block, /err\.name === "TypeError"/, "fetch network errors surface as TypeError and must be retryable");
  assert.match(block, /err\.name === "AbortError"/, "aborts (overall timeout) must not be retried");
  assert.match(block, /attempt\(i, true\)/, "chatFetch must retry the same candidate once after a network error");
  const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, "../../vercel.json"), "utf8"));
  assert.deepEqual(vercel.functions["api/chat.js"].regions, ["bom1"], "chat function must run near Indian students (bom1), not iad1");
  assert.deepEqual(vercel.functions["api/health.js"].regions, ["bom1"]);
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
