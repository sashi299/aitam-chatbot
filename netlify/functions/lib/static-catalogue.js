/**
 * Static AITAM question-paper catalogue.
 *
 * Rendered by worker/build_catalogue.py from the official AITAM exam-cell
 * archives. The JSON is bundled with the functions (see netlify.toml
 * included_files) and every page image / PDF lives on the free GitHub Pages
 * asset host, so search keeps working with no database and no paid storage.
 */

const fs = require("fs");
const path = require("path");
const PS = require("./paper-scope");
const { closestVocabToken } = require("./text");

let cached = null;
let cachedPath = null;

function candidatePaths() {
  const paths = [
    path.resolve(process.cwd(), "data/catalogue.json"),
    path.resolve(__dirname, "../../data/catalogue.json"),
    path.resolve(__dirname, "../../../data/catalogue.json"),
    path.resolve(process.env.LAMBDA_TASK_ROOT || ".", "data/catalogue.json"),
    path.resolve(__dirname, "data/catalogue.json"),
  ];
  // Netlify Lambda nests the project one level below the task root
  // (<task>/aitam-chatbot/netlify/functions/...), so also walk up from this
  // file and probe <ancestor>/<project>/data/catalogue.json.
  let cur = __dirname;
  for (let i = 0; i < 7; i++) {
    paths.push(path.join(cur, "data", "catalogue.json"));
    try {
      for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
        if (e.isDirectory()) paths.push(path.join(cur, e.name, "data", "catalogue.json"));
      }
    } catch (_) {}
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return paths;
}

function loadCatalogue() {
  if (cached) return cached;
  for (const p of candidatePaths()) {
    try {
      if (!p || !fs.existsSync(p)) continue;
      const raw = fs.readFileSync(p, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.papers)) continue;
      cached = parsed;
      cachedPath = p;
      return cached;
    } catch (e) {
      // Try the next candidate; a corrupt catalogue must not crash the API.
    }
  }
  cached = null;
  return null;
}

function hasStaticCatalogue() {
  const c = loadCatalogue();
  return Boolean(c && c.papers && c.papers.length);
}

function cataloguePath() {
  if (!cachedPath) loadCatalogue();
  return cachedPath;
}

const BRANCH_ALIAS = { AIML: "CSM", "AI&ML": "CSM", DS: "CSD" };
const PROGRAMME_ORDER = ["B.Tech", "M.Tech", "MBA", "MCA", "BBA", "BCA", "Polytechnic"];

const SUBJECT_SYNONYMS = {
  dbms: "database management systems",
  fos: "free open source software",
  mfcs: "mathematical foundation computer science",
  os: "operating systems",
  cn: "computer networks",
  ds: "data structures",
  daa: "design analysis algorithms",
  co: "computer organization",
  coa: "computer organization architecture",
  se: "software engineering",
  cd: "compiler design",
  toc: "theory computation",
  flat: "formal languages automata theory",
  oop: "object oriented programming",
  ai: "artificial intelligence",
  ml: "machine learning",
  dl: "deep learning",
  wt: "web technologies",
  stm: "software testing methodologies",
  maths: "mathematics",
  math: "mathematics",
};

function norm(value) {
  return String(value == null ? "" : value)
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

let SUBJECT_VOCAB_CACHE = null;

function subjectVocab() {
  if (SUBJECT_VOCAB_CACHE) return SUBJECT_VOCAB_CACHE;
  const vocab = new Set();
  const add = (w) => {
    const t = String(w || "").toLowerCase();
    if (t.length >= 3 && /[a-z]/.test(t)) vocab.add(t);
  };
  for (const [key, value] of Object.entries(SUBJECT_SYNONYMS)) {
    add(key);
    for (const t of String(value).split(/\s+/)) add(t);
  }
  try {
    const cat = loadCatalogue();
    for (const p of (cat && cat.papers) || []) {
      for (const t of String(p.subjectName || p.title || "").toLowerCase().split(/[^a-z0-9]+/)) add(t);
    }
  } catch (_) {}
  SUBJECT_VOCAB_CACHE = vocab;
  return vocab;
}

/**
 * Canonicalize likely subject typos against the known subject vocabulary
 * (synonyms + indexed subject names): "DBSM" -> "DBMS", "databse" ->
 * "database". Exact tokens keep the student's casing; ambiguous or unknown
 * tokens are left untouched so a genuine subject is never rewritten.
 */
function canonicalSubjectText(subject) {
  return String(subject || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      const lw = w.toLowerCase();
      if (!/[a-z]/.test(lw)) return w;
      const canon = closestVocabToken(lw, subjectVocab());
      if (!canon || canon === lw) return w;
      return w === w.toUpperCase() && canon.length <= 6 ? canon.toUpperCase() : canon;
    })
    .join(" ")
    .trim();
}

function cleanFilters(raw = {}) {
  const f = {};
  f.programme = String(raw.programme || "").trim();
  f.branch = String(raw.branch || "").trim();
  f.academicYear = String(raw.academicYear || "").trim();
  f.regulation = String(raw.regulation || "").trim();
  f.studentYear = String(raw.studentYear || "").trim();
  f.semester = String(raw.semester || "").trim();
  f.examType = String(raw.examType || "").trim();
  f.subjectCode = String(raw.subjectCode || "").trim().toUpperCase().replace(/\s+/g, "");
  f.subject = canonicalSubjectText(raw.subject || raw.q || "");
  return f;
}

function paperBranches(p) {
  if (Array.isArray(p.branches) && p.branches.length) return p.branches.map(norm);
  const b = norm(p.branch);
  if (!b || b === "UNKNOWN") return [];
  if (b === "ALL") return ["ALL"];
  return b.split("/").map((s) => s.trim()).filter(Boolean);
}

function haystack(p) {
  return norm(
    [
      p.subjectName,
      p.subjectCode,
      p.title,
      p.branch,
      p.programme,
      p.regulation,
      p.academicYear,
      p.examType,
      p.originalFilename,
      p.examDate,
    ]
      .filter(Boolean)
      .join(" ")
  );
}

function subjectTerms(subject) {
  const s = String(subject || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return [];
  const words = s.split(" ").filter((w) => w.length >= 2);
  const expanded = [];
  for (const w of words) {
    expanded.push(w);
    if (SUBJECT_SYNONYMS[w]) expanded.push(...SUBJECT_SYNONYMS[w].split(" "));
  }
  return [...new Set(expanded)];
}

const SUBJECT_TOKEN_ALIASES = Object.fromEntries(
  Object.entries(SUBJECT_SYNONYMS).map(([alias, expansion]) => [
    alias.toUpperCase(),
    expansion.toUpperCase().split(/\s+/).filter(Boolean),
  ])
);

const SUBJECT_STOPWORDS = new Set(["A", "AN", "THE", "OF", "TO", "IN", "FOR", "AND"]);
const GENERIC_SUBJECT_TOKENS = new Set([
  "DATABASE",
  "MANAGEMENT",
  "SYSTEM",
  "SOFTWARE",
  "COMPUTER",
  "SCIENCE",
  "ENGINEERING",
  "TECHNOLOGY",
  "THEORY",
  "PRACTICE",
  "APPLICATION",
]);

function singularSubjectToken(token) {
  const t = String(token || "").toUpperCase();
  if (t.length > 3 && t.endsWith("IES")) return `${t.slice(0, -3)}Y`;
  if (t.length > 3 && t.endsWith("SES")) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith("S") && !t.endsWith("SS")) return t.slice(0, -1);
  return t;
}

function subjectTokenize(value) {
  return norm(value)
    .replace(/&/g, " AND ")
    .replace(/[^A-Z0-9]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => (SUBJECT_TOKEN_ALIASES[token] ? token : singularSubjectToken(token)));
}

function canonicalSubjectTokens(value) {
  const out = [];
  for (const token of subjectTokenize(value)) {
    const alias = SUBJECT_TOKEN_ALIASES[token];
    if (alias) out.push(...alias.map(singularSubjectToken));
    else out.push(token);
  }
  return [...new Set(out)].filter((t) => !SUBJECT_STOPWORDS.has(t));
}

function sameTokenSet(a, b) {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((t) => set.has(t));
}

function isDbmsSubjectTokens(tokens) {
  return sameTokenSet(tokens, ["DATABASE", "MANAGEMENT", "SYSTEM"]);
}

function isDatabaseSystemsSubjectTokens(tokens) {
  return sameTokenSet(tokens, ["DATABASE", "SYSTEM"]);
}

function verifiedSubjectMatch(p, subject, code) {
  const wantedCode = String(code || "").trim().toUpperCase().replace(/\s+/g, "");
  if (wantedCode) {
    // A subject code is an identifier, not a hint. Never substitute another
    // subject when the requested code is absent from the published archive.
    return norm(p.subjectCode) === wantedCode;
  }
  if (!subject) return true;

  const q = canonicalSubjectTokens(subject);
  const c = canonicalSubjectTokens(p.subjectName || p.title || "");
  if (!q.length || !c.length) return false;
  if (sameTokenSet(q, c)) return true;

  // "Database Systems" is a distinct related subject. A literal search for
  // that title must not be answered with Database Management Systems papers.
  if (isDatabaseSystemsSubjectTokens(q)) return false;

  const qSet = new Set(q);
  const cSet = new Set(c);
  const qSubsetC = [...qSet].every((t) => cSet.has(t));
  if (qSubsetC) return true;

  const cSubsetQ = [...cSet].every((t) => qSet.has(t));
  if (cSubsetQ && cSet.size >= 2) {
    // This covers the explicitly related "Database Systems" title for a
    // DBMS query while preserving that paper's original name/code in output.
    return true;
  }
  if (cSubsetQ && cSet.size === 1) {
    const only = [...cSet][0];
    return !GENERIC_SUBJECT_TOKENS.has(only);
  }
  return false;
}

function matchesProgramme(p, programme) {
  if (!programme) return true;
  return norm(p.programme) === norm(programme);
}

function matchesBranch(p, branch) {
  if (!branch) return true;
  const wanted = BRANCH_ALIAS[norm(branch)] || norm(branch);
  if (wanted === "ALL") return true;
  const branches = paperBranches(p).map((b) => BRANCH_ALIAS[b] || b);
  if (!branches.length) return false;
  return branches.includes(wanted) || branches.includes("ALL");
}

function matchesYear(p, year) {
  if (!year) return true;
  const py = norm(p.academicYear);
  if (!py || py === "UNKNOWN") return false;
  if (/^\d{4}$/.test(year)) return py.startsWith(year);
  return py === norm(year);
}

function matchesRegulation(p, reg) {
  if (!reg) return true;
  return norm(p.regulation) === norm(reg);
}

function matchesYearSem(p, studentYear, semester) {
  if (studentYear && norm(p.studentYear) !== norm(studentYear)) return false;
  if (semester && norm(p.semester) !== norm(semester)) return false;
  return true;
}

function matchesExam(p, examType) {
  if (!examType) return true;
  const want = norm(examType);
  const have = norm(p.examType);
  if (!have || have === "UNKNOWN") return false;
  return have === want || have.includes(want) || want.includes(have);
}

function scoreSubject(p, subject, code) {
  let score = 0;
  const pcode = norm(p.subjectCode);
  const wantedCode = String(code || "").trim().toUpperCase().replace(/\s+/g, "");
  if (wantedCode && pcode === wantedCode) score += 140;

  const q = canonicalSubjectTokens(subject);
  const c = canonicalSubjectTokens(p.subjectName || p.title || "");
  if (q.length && c.length) {
    if (sameTokenSet(q, c)) {
      score += 120;
    } else if (isDbmsSubjectTokens(q) && isDatabaseSystemsSubjectTokens(c)) {
      // Related, but not the same official subject as DBMS.
      score += 65;
    } else {
      const qSet = new Set(q);
      const cSet = new Set(c);
      if ([...qSet].every((t) => cSet.has(t))) score += 85;
      else if ([...cSet].every((t) => qSet.has(t))) score += 70;
      else {
        const overlap = [...qSet].filter((t) => cSet.has(t)).length;
        score += Math.round((overlap / Math.max(qSet.size, cSet.size, 1)) * 35);
      }
    }
  }
  return score;
}

function scoreBranch(p, branch) {
  if (!branch) return 0;
  const wanted = BRANCH_ALIAS[norm(branch)] || norm(branch);
  if (wanted === "ALL") return 0;
  const branches = paperBranches(p).map((b) => BRANCH_ALIAS[b] || b);
  if (branches.includes(wanted)) return 12;
  return 0;
}

function scoreRecency(p) {
  const m = String(p.academicYear || "").match(/^(20\d{2})/);
  if (!m) return 0;
  const year = Number(m[1]);
  return Math.max(0, Math.min(10, year - 2000));
}

function yearKey(p) {
  const m = String(p.academicYear || "").match(/^(20\d{2})/);
  return m ? Number(m[1]) : 0;
}

function mapPaper(p, matchType, requestedBranch) {
  const out = {
    id: p.id,
    matchType: matchType || "exact",
    title: p.title,
    subjectName: p.subjectName || p.title || (p.subjectCode ? `Question Paper ${p.subjectCode}` : p.originalFilename),
    subjectCode: p.subjectCode || null,
    programme: p.programme || "unknown",
    branch: p.branch || "unknown",
    branches: Array.isArray(p.branches) ? p.branches : paperBranches(p),
    academicYear: p.academicYear || "unknown",
    regulation: p.regulation || "unknown",
    studentYear: p.studentYear || "unknown",
    semester: p.semester || "unknown",
    examType: p.examType || "unknown",
    examDate: p.examDate || null,
    set: p.set || null,
    paperSet: p.set || null,
    sourcePdf: p.sourcePdf || null,
    sourcePageNumberStart: p.sourcePageNumberStart || null,
    sourcePageNumberEnd: p.sourcePageNumberEnd || null,
    originalFilename: p.originalFilename,
    sourceUrl: p.sourceUrl,
    sourcePageUrl: p.sourcePageUrl,
    pageCount: Number(p.pageCount || (p.pages || []).length || 0),
    classificationStatus: p.classificationStatus,
    ocrConfidence: Number(p.classificationConfidence || 0),
    score: Number(p.score || 0),
    downloadUrl: p.downloadUrl,
    pages: (p.pages || []).map((pg) => ({
      pageNumber: pg.pageNumber,
      sourcePageNumber: pg.sourcePageNumber,
      width: pg.width,
      height: pg.height,
      imageUrl: pg.imageUrl,
      thumbUrl: pg.thumbUrl,
      downloadUrl: pg.downloadUrl,
    })),
    source: "static",
  };
  const decorated = PS.decoratePaper(out, requestedBranch);
  // Fallback stages are labelled "alternative" even when the branch still
  // matches; scope stays authoritative for how the card is presented.
  if (matchType === "alternative" || matchType === "recent" || matchType === "photo_match") {
    decorated.matchType = matchType;
  }
  return decorated;
}

function runFilter(papers, f, opts = {}) {
  const relaxYear = Boolean(opts.relaxYear);
  const relaxRegulation = Boolean(opts.relaxRegulation || opts.relaxReg);
  const relaxYearSem = Boolean(opts.relaxYearSem);
  const relaxExamType = Boolean(opts.relaxExamType);
  const subjectRequested = Boolean(f.subjectCode || f.subject);
  const scored = [];
  for (const p of papers) {
    if (!matchesProgramme(p, f.programme)) continue;
    if (!matchesBranch(p, f.branch)) continue;
    if (!relaxYear && !matchesYear(p, f.academicYear)) continue;
    if (!relaxRegulation && !matchesRegulation(p, f.regulation)) continue;
    if (!relaxYearSem && !matchesYearSem(p, f.studentYear, f.semester)) continue;
    if (!relaxExamType && !matchesExam(p, f.examType)) continue;
    // Subject identity is never a fallback dimension. Even when year,
    // regulation, semester, or exam type are relaxed, a requested subject or
    // subject code must still verify against this paper's own metadata.
    if (subjectRequested && !verifiedSubjectMatch(p, f.subject, f.subjectCode)) continue;
    const score = scoreSubject(p, f.subject, f.subjectCode);
    scored.push({ p, score: score + scoreRecency(p) });
  }
  scored.sort((a, b) => {
    const sa = PS.SCOPE_RANK[PS.scopeOf(a.p, f.branch)];
    const sb = PS.SCOPE_RANK[PS.scopeOf(b.p, f.branch)];
    if (sa !== sb) return sa - sb;
    if (b.score !== a.score) return b.score - a.score;
    return String(b.p.academicYear || "").localeCompare(String(a.p.academicYear || ""));
  });
  return scored.map((x) => ({ ...x.p, score: x.score }));
}

function searchStaticPapers(rawFilters = {}, limit = 8) {
  const cat = loadCatalogue();
  if (!cat) return { configured: false, exactCount: 0, alternativeCount: 0, papers: [] };
  const f = cleanFilters(rawFilters);
  const safeLimit = Math.max(1, Math.min(60, Number(limit) || 8));
  const papers = cat.papers;

  const hasAnyFilter = Boolean(
    f.programme || f.branch || f.academicYear || f.regulation || f.studentYear ||
    f.semester || f.examType || f.subjectCode || f.subject
  );

  if (!hasAnyFilter) {
    const recent = PS.sortPapers(
      PS.dedupePapers(
        papers.map((p) => PS.decoratePaper(p, "")) // no branch asked: keep scope "exact"
      )
    )
      .sort((a, b) => String(b.academicYear || "").localeCompare(String(a.academicYear || "")))
      .slice(0, safeLimit);
    return {
      configured: true,
      exactCount: recent.length,
      commonCount: 0,
      alternativeCount: 0,
      counts: PS.countScopes(recent),
      totalUnique: recent.length,
      hasMore: false,
      papers: recent.map((p) => ({ ...p, matchType: "recent" })),
      source: "static",
    };
  }

  let matched = runFilter(papers, f);
  let matchType = "exact";

  // Fallbacks may relax placement fields only. Programme, branch, and the
  // verified subject/subject-code gate in runFilter remain in force at every
  // stage, so an unavailable exact semester/regulation can never turn into
  // an unrelated subject from the same branch.
  const fallbackStages = [
    { when: Boolean(f.academicYear), opts: { relaxYear: true } },
    {
      when: Boolean(f.academicYear || f.regulation),
      opts: { relaxYear: true, relaxRegulation: true },
    },
    {
      when: Boolean(f.studentYear || f.semester),
      opts: { relaxYear: true, relaxRegulation: true, relaxYearSem: true },
    },
    {
      when: Boolean(f.examType),
      opts: { relaxYear: true, relaxRegulation: true, relaxYearSem: true, relaxExamType: true },
    },
  ];

  for (const stage of fallbackStages) {
    if (matched.length || !stage.when) continue;
    matched = runFilter(papers, f, stage.opts);
    if (matched.length) matchType = "alternative";
  }

  matched = PS.dedupePapers(matched.map((p) => PS.decoratePaper(p, f.branch)));
  matched = PS.sortPapers(matched);
  const totalUnique = matched.length;
  const counts = PS.countScopes(matched);
  const page = matched.slice(0, safeLimit);
  const requestedSubject = f.subjectCode || f.subject;
  const message = totalUnique
    ? null
    : requestedSubject
      ? `No matching archived ${requestedSubject} paper found.`
      : "No matching archived question paper found.";
  return {
    configured: true,
    exactCount: matchType === "exact" ? counts.exactCount : 0,
    commonCount: matchType === "exact" ? counts.commonCount : 0,
    alternativeCount: matchType === "alternative" ? totalUnique : 0,
    counts,
    totalUnique,
    hasMore: totalUnique > page.length,
    papers: page.map((p) => (matchType === "alternative" ? { ...p, matchType: "alternative" } : p)),
    subjectMatchRequired: Boolean(f.subjectCode || f.subject),
    message,
    source: "static",
  };
}

function searchStaticPhotoMatch(extracted = {}, limit = 6) {
  const cat = loadCatalogue();
  if (!cat) return { configured: false, papers: [] };
  const code = String(extracted.subjectCode || "").trim().toUpperCase().replace(/\s+/g, "") || "";
  const subject = String(extracted.subjectName || "").trim();
  const branch = String(extracted.branch || "").trim();
  const regulation = String(extracted.regulation || "").trim();
  const f = { subjectCode: code, subject, branch, regulation };
  let matched = runFilter(cat.papers, cleanFilters(f));
  if (!matched.length && code && subject) {
    // A photo OCR code can be misread. A subject-only retry is allowed here
    // only because runFilter still requires a verified subject-name match;
    // it can never fall back to branch-only papers.
    matched = runFilter(cat.papers, cleanFilters({ subject }));
  }
  matched = matched.slice(0, Math.max(1, Math.min(10, Number(limit) || 6)));
  const photoPapers = PS.dedupePapers(matched.map((p) => mapPaper(p, "photo_match", branch)));
  return {
    configured: true,
    papers: photoPapers,
    subjectMatchRequired: Boolean(code || subject),
    message: matched.length
      ? null
      : `No matching archived ${code || subject || "question"} paper found.`,
    source: "static",
  };
}

function staticStatusOverview() {
  const cat = loadCatalogue();
  if (!cat) return null;
  const stats = cat.stats || {};
  const ing = stats.ingestion || {};
  const cls = stats.classification || {};
  const byStatus = cls.byStatus || {};
  const review = (cat.papers || []).filter(
    (p) => p.classificationStatus && p.classificationStatus !== "classified"
  );
  const reviewQueue = review.slice(0, 80).map((p, i) => ({
    id: i + 1,
    original_filename: p.originalFilename,
    title: p.title,
    doc_kind: "question_paper",
    programme: p.programme,
    branch: p.branch,
    academic_year: p.academicYear,
    regulation: p.regulation,
    student_year: p.studentYear,
    semester: p.semester,
    exam_type: p.examType,
    subject_name: p.subjectName,
    subject_code: p.subjectCode,
    classification_status: p.classificationStatus,
    conflict_notes: p.reviewNotes || null,
    ocr_confidence: p.classificationConfidence,
    page_count: p.pageCount,
  }));
  const archives = (cat.archives || []).map((a) => ({
    original_filename: a.filename,
    download_status: a.bytes ? "downloaded" : "unknown",
    extraction_status: a.extractStatus,
    files_found: Number(a.pdfs || 0) + Number(a.images || 0),
    pdfs_found: a.pdfs || 0,
    images_found: a.images || 0,
    duplicates_found: a.dups || 0,
    unclassified_count: 0,
    error_message: (a.errors || []).join("; "),
  }));
  return {
    mode: "static",
    counts: {
      total_docs: Number(ing.pdfsProcessed || 0),
      total_qps: Number(ing.papersIndexed || 0),
      classified_docs: Number(byStatus.classified || 0),
      review_queue: Number(byStatus.needs_review || 0) + Number(byStatus.conflicting || 0) + Number(byStatus.unclassified || 0),
      duplicate_docs: Number(ing.duplicatePapers || 0) + Number(ing.duplicateDocuments || 0),
    },
    lastSync: {
      status: "static-build",
      started_at: cat.generatedAt,
      completed_at: cat.generatedAt,
    },
    archives,
    jobs: [],
    reviewQueue,
    duplicates: (cat.duplicates || []).slice(0, 80).map((d, i) => ({
      id: i + 1,
      original_filename: d.pdf,
      source_url: d.archive,
      archive_member_path: d.pdf,
      sha256: d.sha256 || d.duplicateOf,
      duplicate_of_id: null,
    })),
    auditLogs: [],
    stats,
    generatedAt: cat.generatedAt,
  };
}

function staticDocuments(query = "", status = "") {
  const cat = loadCatalogue();
  if (!cat) return { mode: "static", documents: [] };
  const q = String(query || "").trim().toLowerCase();
  const st = String(status || "").trim();
  const docs = [];
  cat.papers.forEach((p, i) => {
    if (st && String(p.classificationStatus || "") !== st) return;
    if (q) {
      const hay = `${p.title || ""} ${p.subjectName || ""} ${p.subjectCode || ""} ${p.originalFilename || ""} ${p.branch || ""}`.toLowerCase();
      if (!hay.includes(q)) return;
    }
    docs.push({
      id: i + 1,
      archive_id: null,
      doc_kind: "question_paper",
      original_filename: p.originalFilename,
      title: p.title,
      source_url: p.sourceUrl,
      r2_original_key: p.downloadUrl,
      programme: p.programme,
      branch: p.branch,
      academic_year: p.academicYear,
      regulation: p.regulation,
      student_year: p.studentYear,
      semester: p.semester,
      exam_type: p.examType,
      subject_name: p.subjectName,
      subject_code: p.subjectCode,
      exam_date: p.examDate,
      page_count: p.pageCount,
      ocr_confidence: p.classificationConfidence,
      classification_status: p.classificationStatus,
      conflict_notes: p.reviewNotes || null,
      is_duplicate: false,
      version: 1,
      updated_at: cat.generatedAt,
      previewUrl: p.downloadUrl,
    });
  });
  return { mode: "static", documents: docs.slice(0, 100) };
}

function staticQuickLinks(category = "") {
  // Mirrors the 12 official links rendered in public/index.html plus the
  // question-paper portal. app.js merges these with the static page list
  // (dedupe by destination URL), so the homepage list is never reduced.
  const raw = [
    [1, "Admissions", "admissions", "https://www.adityatekkali.edu.in/admissions.php", false],
    [2, "Fee Payment Steps", "fee_payment", "https://adityatekkali.edu.in/Files/Circulars/STUDENTS%20PORTAL%20FEE%20PAYMENTS.pdf", false],
    [3, "Student Registration Form", "downloads", "https://adityatekkali.edu.in/circulars/Registration_form_New.pdf", false],
    [4, "Downloads", "downloads", "https://www.adityatekkali.edu.in/download.php", false],
    [5, "Anti-Ragging", "anti_ragging", "https://www.adityatekkali.edu.in/antiragging.php", false],
    [6, "Grievance Cell", "grievance", "https://www.adityatekkali.edu.in/grievances.php", false],
    [7, "Careers", "careers", "https://www.adityatekkali.edu.in/careers.php", false],
    [8, "Examination Portal", "examination", "https://exams.adityatekkali.edu.in/", false],
    [9, "Student Portal & Online Fee Payment", "portal", "https://aitam.beessoftware.cloud/studentselfservice", true],
    [10, "OPAC - Library", "library", "http://182.71.120.142:8081/", false],
    [11, "Student Verification", "portal", "https://adityatekkali.directverify.in/", false],
    [12, "Alumni Portal", "portal", "https://alumni.adityatekkali.edu.in/", false],
    [13, "Official AITAM Question Paper Portal", "examination", "https://exams.adityatekkali.edu.in/qpdownloads.php", false],
  ];
  const links = raw.map(([id, label, cat, url, requiresAuth]) => ({
    id,
    label,
    category: cat,
    source_page_url: "https://www.adityatekkali.edu.in/",
    destination_url: url,
    final_url: url,
    http_status: 200,
    link_kind: url.toLowerCase().split("?")[0].endsWith(".pdf") ? "pdf" : "external",
    requires_auth: requiresAuth,
    verification_blocked: false,
    is_outdated: false,
    outdated_reason: null,
    notes: label,
    last_checked_at: null,
  }));
  if (!category) return links;
  return links.filter((l) => l.category === category);
}

module.exports = {
  hasStaticCatalogue,
  loadCatalogue,
  cataloguePath,
  searchStaticPapers,
  searchStaticPhotoMatch,
  verifiedSubjectMatch,
  canonicalSubjectText,
  canonicalSubjectTokens,
  scoreSubject,
  staticStatusOverview,
  staticDocuments,
  staticQuickLinks,
};
