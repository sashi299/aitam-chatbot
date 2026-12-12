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

let cached = null;
let cachedPath = null;

function candidatePaths() {
  return [
    path.resolve(process.cwd(), "data/catalogue.json"),
    path.resolve(__dirname, "../../data/catalogue.json"),
    path.resolve(__dirname, "../../../data/catalogue.json"),
    path.resolve(process.env.LAMBDA_TASK_ROOT || ".", "data/catalogue.json"),
    path.resolve(__dirname, "data/catalogue.json"),
  ];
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
};

function norm(value) {
  return String(value == null ? "" : value)
    .toUpperCase()
    .replace(/\s+/g, " ")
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
  f.subject = String(raw.subject || raw.q || "").trim();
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
  const name = norm(p.subjectName);
  const pcode = norm(p.subjectCode);
  const hay = haystack(p);
  if (code) {
    if (pcode === code) score += 140;
    else if (pcode.replace(/[^A-Z0-9]/g, "").includes(code)) score += 60;
  }
  const phrase = norm(subject).replace(/[^A-Z0-9 ]/g, "");
  if (phrase) {
    const compact = phrase.replace(/\s+/g, " ").trim();
    if (name === compact) score += 120;
    else if (name && name.includes(compact)) score += 70;
    else if (compact.includes(name) && name.length >= 4) score += 55;
    const terms = subjectTerms(subject);
    if (terms.length) {
      let hits = 0;
      for (const t of terms) if (hay.includes(norm(t))) hits += 1;
      score += Math.round((hits / terms.length) * 45);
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

function mapPaper(p, matchType) {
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
  return out;
}

function runFilter(papers, f, opts = {}) {
  const relaxYear = Boolean(opts.relaxYear);
  const relaxReg = Boolean(opts.relaxReg);
  const requireSubject = Boolean(opts.requireSubject);
  const scored = [];
  for (const p of papers) {
    if (!matchesProgramme(p, f.programme)) continue;
    if (!matchesBranch(p, f.branch)) continue;
    if (!relaxYear && !matchesYear(p, f.academicYear)) continue;
    if (!relaxReg && !matchesRegulation(p, f.regulation)) continue;
    if (!matchesYearSem(p, f.studentYear, f.semester)) continue;
    if (!matchesExam(p, f.examType)) continue;
    const score = scoreSubject(p, f.subject, f.subjectCode);
    if (f.subjectCode && norm(p.subjectCode) !== f.subjectCode && score < 60) continue;
    if (requireSubject && !f.subjectCode && f.subject && score < 18) continue;
    scored.push({ p, score: score + scoreRecency(p) });
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return String(b.p.academicYear || "").localeCompare(String(a.p.academicYear || ""));
  });
  return scored.map((x) => x.p);
}

function searchStaticPapers(rawFilters = {}, limit = 8) {
  const cat = loadCatalogue();
  if (!cat) return { configured: false, exactCount: 0, alternativeCount: 0, papers: [] };
  const f = cleanFilters(rawFilters);
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 8));
  const papers = cat.papers;

  const hasAnyFilter = Boolean(
    f.programme || f.branch || f.academicYear || f.regulation || f.studentYear ||
    f.semester || f.examType || f.subjectCode || f.subject
  );

  if (!hasAnyFilter) {
    const recent = papers
      .slice()
      .sort((a, b) => String(b.academicYear || "").localeCompare(String(a.academicYear || "")))
      .slice(0, safeLimit);
    return {
      configured: true,
      exactCount: recent.length,
      alternativeCount: 0,
      papers: recent.map((p) => mapPaper(p, "recent")),
      source: "static",
    };
  }

  let matched = runFilter(papers, f, { requireSubject: true });
  let matchType = "exact";
  if (!matched.length && f.subjectCode) {
    // A code from a photo/old regulation may not match exactly; retry by subject text.
    matched = runFilter(papers, { ...f, subjectCode: "" }, { requireSubject: false });
  }
  if (!matched.length && (f.academicYear || f.regulation)) {
    matched = runFilter(papers, f, { relaxYear: true, requireSubject: true });
    matchType = "alternative";
  }
  if (!matched.length && f.regulation) {
    matched = runFilter(papers, f, { relaxYear: true, relaxReg: true, requireSubject: true });
    matchType = "alternative";
  }
  if (!matched.length && (f.studentYear || f.semester || f.branch || f.programme)) {
    matched = runFilter(
      papers.filter((p) => !f.branch || matchesBranch(p, f.branch)),
      { ...f, academicYear: "", regulation: "", studentYear: "", semester: "", examType: "", subjectCode: "" },
      { requireSubject: false }
    );
    matchType = "alternative";
  }

  matched = matched.slice(0, safeLimit);
  return {
    configured: true,
    exactCount: matchType === "exact" ? matched.length : 0,
    alternativeCount: matchType === "alternative" ? matched.length : 0,
    papers: matched.map((p) => mapPaper(p, matchType)),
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
  let matched = runFilter(cat.papers, cleanFilters(f), { requireSubject: true });
  if (!matched.length && subject) {
    matched = runFilter(cat.papers, cleanFilters({ subject }), { requireSubject: true });
  }
  matched = matched.slice(0, Math.max(1, Math.min(10, Number(limit) || 6)));
  return {
    configured: true,
    papers: matched.map((p) => mapPaper(p, "photo_match")),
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
  staticStatusOverview,
  staticDocuments,
  staticQuickLinks,
};
