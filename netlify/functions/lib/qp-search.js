const { hasDatabase, query } = require("./db");
const { hasR2, presignGet } = require("./r2");
const staticCatalogue = require("./static-catalogue");

const BRANCH_ALIASES = [
  [/\b(cse\s*[\(\[-]*\s*ds|csd|data\s+science|సిఎస్‌డి|డేటా\s*సైన్స్)\b/i, "CSD"],
  [/\b(cse\s*[\(\[-]*\s*cs\b|csc|cyber\s+security|సైబర్\s*సెక్యూరిటీ)\b/i, "CSC"],
  [/\b(cse\s*[\(\[-]*\s*(?:ai\s*&?\s*ml|aiml)|csm)\b/i, "CSM"],
  [/\b(aiml|ai\s*&?\s*ml|artificial\s+intelligence)\b/i, "AIML"],
  [/\b(cse|computer\s+science|సిఎస్‌ఇ)\b/i, "CSE"],
  [/\b(ece|electronics|ఇసిఇ)\b/i, "ECE"],
  [/\b(eee|electrical|ఇఇఇ)\b/i, "EEE"],
  [/\b(mech|mechanical|మెకానికల్)\b/i, "MECH"],
  [/\b(civil|సివిల్)\b/i, "CIVIL"],
  [/\b(information\s+technology|\bit\b(?=\s+(?:dept|branch|paper|papers|question|year|sem|syllabus|ar\d{2}|20\d{2}|[1-4]-[12])))/i, "IT"],
];

const PROGRAMME_ALIASES = [
  [/\bb\.?\s*tech\b|బీటెక్/i, "B.Tech"],
  [/\bm\.?\s*tech\b|ఎంటెక్/i, "M.Tech"],
  [/\bmba\b/i, "MBA"],
  [/\bmca\b/i, "MCA"],
  [/\bbba\b/i, "BBA"],
  [/\bbca\b/i, "BCA"],
  [/\b(diploma|polytechnic|డిప్లొమా)\b/i, "Polytechnic"],
];

const QP_INTENT_RE =
  /\b(question\s*papers?|old\s*papers?|previous\s*papers?|prev\s*papers?|past\s*papers?|model\s*papers?|question\s*bank|mid[-\s]*(?:i|ii|1|2)?\s*papers?|supple(?:mentary)?\s*papers?|semester\s*papers?|sem\s*papers?|qp|qps)\b|\b\d{2}[A-Z]{2,4}\d{2,5}[A-Z]?\b|\b(?:1st|2nd|3rd|4th|[1-4]\s*-\s*[12]|ar\d{2}|20\d{2}|cse|csd|csc|csm|aiml|ece|eee|mech|civil|mba|mca|bba|bca)\b.*\bpapers?\b|\bpapers?\b.*\b(?:kavali|kavala|ivvu|cheppandi|please|want|need|give|show)\b|ప్రశ్నాపత్ర|పాత\s*పేపర్|పేపర్లు|పేపర్/i;

function isQuestionPaperQuery(text) {
  return QP_INTENT_RE.test(String(text || ""));
}

function normalizeYearRoman(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "1" || s === "1ST" || s === "FIRST" || s === "I") return "I";
  if (s === "2" || s === "2ND" || s === "SECOND" || s === "II") return "II";
  if (s === "3" || s === "3RD" || s === "THIRD" || s === "III") return "III";
  if (s === "4" || s === "4TH" || s === "FOURTH" || s === "IV") return "IV";
  return "";
}

function normalizeSemRoman(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "1" || s === "1ST" || s === "FIRST" || s === "I") return "I";
  if (s === "2" || s === "2ND" || s === "SECOND" || s === "II") return "II";
  return "";
}

function extractQpFilters(text = "", prevText = "") {
  const combined = `${text} ${prevText}`.trim();
  const filters = {
    programme: "",
    branch: "",
    academicYear: "",
    regulation: "",
    studentYear: "",
    semester: "",
    examType: "",
    subjectCode: "",
    subject: "",
  };

  for (const [re, val] of PROGRAMME_ALIASES) {
    if (re.test(text) || (!filters.programme && re.test(combined))) {
      filters.programme = val;
      break;
    }
  }
  // Prefer branch from current message before falling back to previous user turn
  for (const [re, val] of BRANCH_ALIASES) {
    if (re.test(text)) {
      filters.branch = val;
      break;
    }
  }
  if (!filters.branch && prevText) {
    for (const [re, val] of BRANCH_ALIASES) {
      if (re.test(prevText)) {
        filters.branch = val;
        break;
      }
    }
  }

  const regMatch = combined.match(/\bAR\s*[-_]?\s*(\d{2})\b/i);
  if (regMatch) filters.regulation = `AR${regMatch[1]}`;

  const ayRange = combined.match(/\b(20\d{2})\s*[-–]\s*(\d{2,4})\b/);
  if (ayRange) {
    filters.academicYear = `${ayRange[1]}-${ayRange[2].slice(-2)}`;
  } else {
    const singleYr = text.match(/\b(20[12]\d)\b/);
    if (singleYr) filters.academicYear = singleYr[1];
  }

  const compactYs = combined.match(/\b([1-4])\s*-\s*([12])\b/);
  if (compactYs) {
    filters.studentYear = normalizeYearRoman(compactYs[1]);
    filters.semester = normalizeSemRoman(compactYs[2]);
  } else {
    const ym = combined.match(/\b(1st|2nd|3rd|4th|first|second|third|fourth|iv|iii|ii|i)\s*(?:year|yr|b\.?\s*tech)\b/i);
    if (ym) filters.studentYear = normalizeYearRoman(ym[1]);
    const sm = combined.match(/\b(1st|2nd|first|second|ii|i)\s*(?:sem|semester)\b/i);
    if (sm) filters.semester = normalizeSemRoman(sm[1]);
  }

  if (/\bmid\s*[-–]?\s*(?:ii|2)\b/i.test(combined)) filters.examType = "Mid-II";
  else if (/\bmid\s*[-–]?\s*(?:i|1)\b/i.test(combined)) filters.examType = "Mid-I";
  else if (/\bmid\b/i.test(combined)) filters.examType = "Mid";
  else if (/\bsupple(?:mentary)?\b/i.test(combined)) filters.examType = "Supplementary";
  else if (/\bregular\b/i.test(combined)) filters.examType = "Regular";

  const codeMatch = combined.match(/\b(\d{2}[A-Z]{2,4}\d{2,5}[A-Z]?)\b/i);
  if (codeMatch) filters.subjectCode = codeMatch[1].toUpperCase();

  // Extract residual subject keywords (e.g. DBMS, MFCS, Data Structures)
  const stopRe =
    /\b(give|me|show|all|available|previous|old|question|papers?|qp|mid|regular|supplementary|year|sem|semester|b\.?\s*tech|m\.?\s*tech|mba|mca|bba|bca|aitam|from|years?|ivvu|cheppandi|kavala|kavali|kavaali|ki|ku|ki|please|want|need|for|the|of|in|and|to|ar\d{2}|cse|csd|csc|csm|aiml|it|ece|eee|mech|civil|data\s*science|1st|2nd|3rd|4th|first|second|third|fourth)\b/gi;
  const residual = text
    .replace(stopRe, " ")
    .replace(/\b20\d{2}(?:[-–]\d{2,4})?\b/g, " ")
    .replace(/\b[1-4]\s*-\s*[12]\b/g, " ")
    .replace(/[^a-z0-9\s]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (residual.length >= 2 && residual.length <= 60) {
    filters.subject = residual;
  }

  return filters;
}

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
};

function expandSubjectTerms(subject) {
  const s = String(subject || "").trim().toLowerCase();
  if (!s) return "";
  const words = s.split(/\s+/).filter(Boolean);
  const expanded = words.map((w) => SUBJECT_SYNONYMS[w] || w);
  return [...new Set([...words, ...expanded.join(" ").split(/\s+/)])].join(" ");
}

async function hydratePapersWithSignedUrls(rows, matchType = "exact") {
  if (!rows.length) return [];
  const docIds = rows.map((r) => r.id);
  const pagesRes = await query(
    `select id, document_id, page_number, r2_image_key, r2_thumb_key, width, height
     from public.document_pages
     where document_id = any($1::bigint[])
     order by document_id asc, page_number asc`,
    [docIds]
  );

  const pagesByDoc = new Map();
  for (const p of pagesRes.rows) {
    if (!pagesByDoc.has(p.document_id)) pagesByDoc.set(p.document_id, []);
    pagesByDoc.get(p.document_id).push(p);
  }

  const r2Ready = hasR2();
  const out = [];
  for (const r of rows) {
    const rawPages = pagesByDoc.get(r.id) || [];
    const pages = await Promise.all(
      rawPages.map(async (p) => ({
        pageNumber: p.page_number,
        width: p.width,
        height: p.height,
        thumbUrl: r2Ready ? await presignGet(p.r2_thumb_key) : null,
        imageUrl: r2Ready ? await presignGet(p.r2_image_key) : null,
        downloadUrl: r2Ready
          ? await presignGet(p.r2_image_key, {
              downloadFilename: `${r.subject_code || r.original_filename || "paper"}_page_${p.page_number}.png`,
            })
          : null,
      }))
    );

    const downloadUrl = r2Ready
      ? await presignGet(r.r2_original_key, {
          downloadFilename: r.original_filename || "question_paper.pdf",
        })
      : null;

    out.push({
      id: Number(r.id),
      matchType,
      title: r.title,
      subjectName: r.subject_name || r.original_filename,
      subjectCode: r.subject_code || null,
      programme: r.programme,
      branch: r.branch,
      academicYear: r.academic_year,
      regulation: r.regulation,
      studentYear: r.student_year,
      semester: r.semester,
      examType: r.exam_type,
      examDate: r.exam_date || null,
      originalFilename: r.original_filename,
      sourceUrl: r.source_url,
      sourcePageUrl: r.source_page_url,
      pageCount: Number(r.page_count || pages.length),
      classificationStatus: r.classification_status,
      ocrConfidence: Number(r.ocr_confidence || 0),
      score: r.rank !== undefined ? Number(r.rank) : null,
      downloadUrl,
      pages,
    });
  }
  return out;
}

function buildFilterWhere(f, { relaxYear = false, relaxReg = false } = {}) {
  const conds = ["d.is_deleted = false", "d.is_duplicate = false", "d.doc_kind = 'question_paper'"];
  const params = [];
  const push = (val) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (f.programme && f.programme !== "unknown") {
    conds.push(`lower(d.programme) = lower(${push(f.programme)})`);
  }
  if (f.branch && f.branch !== "unknown" && f.branch !== "ALL") {
    const p = push(f.branch.toUpperCase());
    // Strict branch isolation: never mix CSD & CSE unless document explicitly lists multi-branch or ALL
    conds.push(`(upper(d.branch) = ${p} or upper(d.branch) = 'ALL' or upper(d.branch) ~ ('(^|/)' || ${p} || '(/|$)'))`);
  }
  if (!relaxYear && f.academicYear && f.academicYear !== "unknown") {
    if (/^\d{4}$/.test(f.academicYear)) {
      conds.push(`d.academic_year like ${push(`${f.academicYear}%`)}`);
    } else {
      conds.push(`d.academic_year = ${push(f.academicYear)}`);
    }
  }
  if (!relaxReg && f.regulation && f.regulation !== "unknown") {
    conds.push(`upper(d.regulation) = upper(${push(f.regulation)})`);
  }
  if (f.studentYear && f.studentYear !== "unknown") {
    conds.push(`upper(d.student_year) = upper(${push(f.studentYear)})`);
  }
  if (f.semester && f.semester !== "unknown") {
    conds.push(`upper(d.semester) = upper(${push(f.semester)})`);
  }
  if (f.examType && f.examType !== "unknown") {
    conds.push(`d.exam_type ilike ${push(`%${f.examType}%`)}`);
  }
  if (f.subjectCode) {
    conds.push(`upper(d.subject_code) = upper(${push(f.subjectCode)})`);
  }

  let subjectExpr = "";
  const expanded = expandSubjectTerms(f.subject);
  if (expanded) {
    const p = push(expanded);
    const pLike = push(`%${f.subject}%`);
    conds.push(`(d.search_vector @@ websearch_to_tsquery('english', ${p}) or coalesce(d.subject_name,'') ilike ${pLike} or d.ocr_text ilike ${pLike})`);
    subjectExpr = `ts_rank(d.search_vector, websearch_to_tsquery('english', ${p}))`;
  }

  return { whereSql: conds.join(" and "), params, subjectExpr };
}

async function searchQuestionPapers(rawFilters = {}, limit = 8) {
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 8));
  if (!hasDatabase()) {
    const staticRes = staticCatalogue.searchStaticPapers(rawFilters, safeLimit);
    if (staticRes.configured) return staticRes;
    return { configured: false, exactCount: 0, alternativeCount: 0, papers: [] };
  }
  const f = {
    programme: (rawFilters.programme || "").trim(),
    branch: (rawFilters.branch || "").trim(),
    academicYear: (rawFilters.academicYear || "").trim(),
    regulation: (rawFilters.regulation || "").trim(),
    studentYear: (rawFilters.studentYear || "").trim(),
    semester: (rawFilters.semester || "").trim(),
    examType: (rawFilters.examType || "").trim(),
    subjectCode: (rawFilters.subjectCode || "").trim(),
    subject: (rawFilters.subject || rawFilters.q || "").trim(),
  };

  const runSearch = async (opts) => {
    const { whereSql, params, subjectExpr } = buildFilterWhere(f, opts);
    params.push(safeLimit);
    const rankSel = subjectExpr ? `${subjectExpr} as rank` : `d.classification_confidence as rank`;
    const sql = `
      select d.id, d.title, d.subject_name, d.subject_code, d.programme, d.branch,
             d.academic_year, d.regulation, d.student_year, d.semester, d.exam_type,
             d.exam_date, d.original_filename, d.source_url, d.source_page_url,
             d.r2_original_key, d.page_count, d.classification_status, d.ocr_confidence,
             ${rankSel}
      from public.documents d
      where ${whereSql}
      order by rank desc, d.academic_year desc, d.id desc
      limit $${params.length}
    `;
    const res = await query(sql, params);
    return res.rows;
  };

  let rows = await runSearch({});
  if (rows.length > 0) {
    const papers = await hydratePapersWithSignedUrls(rows, "exact");
    return { configured: true, exactCount: papers.length, alternativeCount: 0, papers };
  }

  // Fallback alternatives only when user requested specific year/regulation and exact match wasn't found
  if (f.academicYear || f.regulation) {
    rows = await runSearch({ relaxYear: true, relaxReg: Boolean(f.regulation) });
    if (rows.length > 0) {
      const papers = await hydratePapersWithSignedUrls(rows, "alternative");
      return { configured: true, exactCount: 0, alternativeCount: papers.length, papers };
    }
  }

  // The hosted static catalogue keeps search working even when PostgreSQL has
  // no matching row (or was never configured).
  const staticRes = staticCatalogue.searchStaticPapers(rawFilters, safeLimit);
  if (staticRes.configured && staticRes.papers.length) return staticRes;

  return { configured: true, exactCount: 0, alternativeCount: 0, papers: [] };
}

async function searchQuickLinks(category = "") {
  if (!hasDatabase()) return staticCatalogue.staticQuickLinks(category);
  const params = [];
  let where = "";
  if (category) {
    params.push(category);
    where = "where category = $1";
  }
  const res = await query(
    `select id, label, category, source_page_url, destination_url, final_url,
            http_status, link_kind, requires_auth, verification_blocked, is_outdated,
            outdated_reason, notes, last_checked_at
     from public.quick_links
     ${where}
     order by category asc, id asc
     limit 150`,
    params
  );
  return res.rows;
}

module.exports = {
  isQuestionPaperQuery,
  extractQpFilters,
  searchQuestionPapers,
  hydratePapersWithSignedUrls,
  searchQuickLinks,
};
