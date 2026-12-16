const { hasDatabase, query } = require("./db");
const { closestVocabToken } = require("./text");
const { hasR2, presignGet } = require("./r2");
const PS = require("./paper-scope");
const { hasStaticCatalogue, loadCatalogue, searchStaticPapers, staticQuickLinks } = require("./static-catalogue");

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
  /\b(question\s*papers?|old\s*(?:papers?|questions?)|previous\s*(?:papers?|questions?)|prev\s*(?:papers?|questions?)|model\s*(?:papers?|questions?)|mid[-\s]*(?:i|ii|1|2)?\s*papers?|supple(?:mentary)?\s*papers?|semester\s*papers?|sem\s*papers?|qp|qps)\b|\b(?:1st|2nd|3rd|4th|[1-4]\s*-\s*[12]|ar\d{2}|20\d{2}|cse|csd|csc|csm|aiml|ece|eee|mech|civil|mba|mca|bba|bca)\b.*\b(?:papers?|questions?)\b|ప్రశ్నాపత్ర|పాత\s*పేపర్|పేపర్లు|పేపర్/i;

const QP_NEGATIVE_RE =
  /\b(research\s*papers?|papers?\s*(?:presentation|publication|publishing|submission|presenting)|newspaper|wall\s*paper)\b/i;

function isQuestionPaperQuery(text) {
  const t = splitJoinedQpTokens(String(text || ""));
  if (QP_INTENT_RE.test(t)) return true;
  // Bare "paper(s)" in a short student message is a question-paper request
  // ("Maths paper kavali", "All Python papers") unless it clearly means a
  // research/presentation paper.
  return /\bpapers?\b/i.test(t) && !QP_NEGATIVE_RE.test(t);
}

/**
 * Shorthand paper searches carry no "paper" word at all but name a subject
 * (or a subject code) together with a search dimension:
 * "2024 DBMS CSE 2-1", "MFCS AR23", "23CST202".
 * Syllabus/subject-list and general-info queries are excluded.
 */
function looksLikeQpShorthand(text = "") {
  const t = splitJoinedQpTokens(String(text || "")).trim();
  if (!t || t.length > 60) return false;
  if (/\b(syllabus|syllabi|curriculum|subjects?)\b/i.test(t)) return false;
  if (
    /\b(fees?|hostel|transport|admission|eligib\w*|principal|hod|faculty|timings?|timetable|placements?|scholarship)\b/i.test(
      t,
    )
  ) {
    return false;
  }
  const f = extractQpFilters(t, "");
  if (f.subjectCode) return true;
  if (f.subject && (f.branch || f.academicYear || f.regulation || f.studentYear || f.semester)) return true;
  if (f.academicYear && f.branch && f.studentYear) return true;
  return false;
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

/**
 * Telugu-script branch names/acronyms and their generic transliterations
 * ("సీఎస్డీ" -> CSD, "sisdi" -> CSD, "సీఎస్ఈ" -> CSE, "sisi" -> CSE) mapped to
 * the Latin codes the BRANCH_ALIASES regexes understand. Students routinely
 * type branch codes in Telugu script; without this the paper search falls
 * back to an unfiltered all-branch listing. Replacements are applied to a
 * copy used only for branch detection — the raw text is otherwise untouched.
 */
function normalizeBranchMentions(input = "") {
  let t = String(input || "");
  const swap = (re, val) => {
    t = t.replace(re, ` ${val} `);
  };
  // Full Telugu branch phrases first.
  swap(/డేటా[\s‌-]*సైన్స్/g, "CSD");
  swap(/కంప్యూటర్[\s‌-]*సైన్స్/g, "CSE");
  swap(/సైబర్[\s‌-]*సెక్యూరిటీ/g, "CSC");
  swap(/ఆర్టిఫిషియల్[\s‌-]*ఇంటెలిజెన్స్/g, "CSM");
  swap(/ఇన్ఫర్మేషన్[\s‌-]*టెక్నాలజీ/g, "IT");
  // Telugu-script acronyms (long/short vowel and ZWNJ variants).
  swap(/సీఎస్‌[\u200c\s-]*డీ|సిఎస్‌[\u200c\s-]*డి|సీఎస్‌[\u200c\s-]*డి|సిఎస్‌[\u200c\s-]*డీ|సీఎస్డీ|సిఎస్‌డి/g, "CSD");
  swap(/సీఎస్‌[\u200c\s-]*ఈ|సిఎస్‌[\u200c\s-]*ఇ|సీఎస్‌[\u200c\s-]*ఇ|సిఎస్‌[\u200c\s-]*ఈ|సీఎస్ఈ|సిఎస్‌ఇ/g, "CSE");
  swap(/సీఎస్‌[\u200c\s-]*ఎం|సిఎస్‌[\u200c\s-]*ఎం|సీఎస్‌[\u200c\s-]*ం|సీఎస్ఎం/g, "CSM");
  swap(/సీఎస్‌[\u200c\s-]*సీ|సిఎస్‌[\u200c\s-]*సి|సీఎస్‌[\u200c\s-]*సి|సీఎస్‌సీ/g, "CSC");
  swap(/ఈసీఈ|ఈసిఇ|ఇసిఇ/g, "ECE");
  swap(/ఈఈఈ|ఇఈఈ/g, "EEE");
  swap(/మెకానికల్|మెకానిక‌ల్/g, "MECH");
  swap(/సివిల్/g, "CIVIL");
  swap(/ఐటీ|ఐ\.టీ/g, "IT");
  // Transliterated forms produced by the generic Telugu transliterator.
  swap(/\bsisdi\b|\bsiesdi\b/gi, "CSD");
  swap(/\bsisi\b|\bsiesi\b/gi, "CSE");
  swap(/\bsisem\b|\bsiesam\b|\bsiesem\b/gi, "CSM");
  swap(/\bsisc\b|\bsiesasi\b/gi, "CSC");
  return t;
}

/**
 * Split joined student tokens that glue a search dimension to a word:
 * "csd2-1papers" -> "csd 2-1 papers", "dbmspapers" -> "dbms papers",
 * "cse23cst208papers" -> "cse 23cst208 papers". Without this, word-boundary
 * regexes miss the branch, the slot and even the word "papers", and the ask
 * falls through to generic retrieval (observed live: an unrelated extractive
 * reply with zero papers). Splits are conservative:
 * - intact subject codes (23CST208), regulations (AR23) and ordinals (3rd)
 *   are never split;
 * - a trailing "paper(s)" is split only when the prefix carries a digit or
 *   is a known subject token (so "newspaper"/"wallpaper" stay intact);
 * - a branch-code prefix splits only before a digit or a known subject
 *   token (so "civilization" is not mangled into branch CIVIL);
 * - remaining letter<->digit boundaries split ("2024dbms" -> "2024 dbms").
 * Telugu-script tokens carry no ASCII letter/digit transitions and pass
 * through untouched.
 */
const JOINED_BRANCH_PREFIX_RE = /^(csd|cse|csc|csm|aiml|ece|eee|mech|civil|mba|mca|bba|bca)(.+)$/i;

function isIntactJoinedPart(part) {
  return (
    /^\d{2}[a-z]{2,4}\d{3}[a-z]?$/i.test(part) || // subject code
    /^ar\d{2}$/i.test(part) || // regulation
    /^\d+(?:st|nd|rd|th)$/i.test(part) || // ordinal
    /^[ivx]+$/i.test(part) // roman numeral slot
  );
}

function splitJoinedQpToken(token, vocab) {
  const m = String(token || "").match(/^([^a-z0-9-]*)([a-z0-9][a-z0-9-]*)([^a-z0-9-]*)$/i);
  if (!m || !/[a-z]/i.test(m[2])) return token;
  const [, head, core, tail] = m;
  if (isIntactJoinedPart(core)) return token;
  let parts = [core];
  for (let pass = 0; pass < 3; pass++) {
    const next = [];
    let changed = false;
    for (const part of parts) {
      if (isIntactJoinedPart(part) || !/[a-z]/i.test(part)) {
        next.push(part);
        continue;
      }
      // Trailing paper-word glue.
      const pm = part.match(/^(.{2,}?)(papers?)$/i);
      if (pm && !/^(news|wall|research)$/i.test(pm[1])) {
        const pre = pm[1].toLowerCase();
        if (/\d/.test(pre) || vocab.has(pre)) {
          next.push(pm[1], pm[2]);
          changed = true;
          continue;
        }
      }
      // Branch-code prefix glued to a digit or a known subject token.
      const bm = part.match(JOINED_BRANCH_PREFIX_RE);
      if (bm) {
        const rest = bm[2];
        if (/^[0-9]/.test(rest) || vocab.has(rest.toLowerCase())) {
          next.push(bm[1], rest);
          changed = true;
          continue;
        }
      }
      // Letter<->digit boundaries.
      if (/[a-z]\d|\d[a-z]/i.test(part)) {
        const split = part.replace(/([a-z])(\d)/gi, "$1 $2").replace(/(\d)([a-z])/gi, "$1 $2");
        if (split !== part) {
          next.push(...split.split(" "));
          changed = true;
          continue;
        }
      }
      next.push(part);
    }
    parts = next;
    if (!changed) break;
  }
  return head + parts.join(" ") + tail;
}

function splitJoinedQpTokens(text) {
  const t = String(text || "");
  if (!/[a-z]/i.test(t)) return t;
  const vocab = subjectVocab();
  return t
    .split(/(\s+)/)
    .map((chunk) => (/^\s+$/.test(chunk) || !chunk ? chunk : splitJoinedQpToken(chunk, vocab)))
    .join("");
}

function extractQpFilters(text = "", prevText = "") {
  text = splitJoinedQpTokens(text);
  prevText = splitJoinedQpTokens(prevText);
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
  // Prefer branch from current message before falling back to previous user turn.
  // Telugu-script/transliterated branch mentions are normalized to Latin
  // codes first so "సీఎస్డీ 2-1 పేపర్లు" filters to CSD instead of all branches.
  const branchText = normalizeBranchMentions(text);
  const prevBranchText = normalizeBranchMentions(prevText);
  for (const [re, val] of BRANCH_ALIASES) {
    if (re.test(branchText)) {
      filters.branch = val;
      break;
    }
  }
  if (!filters.branch && prevText) {
    for (const [re, val] of BRANCH_ALIASES) {
      if (re.test(prevBranchText)) {
        filters.branch = val;
        break;
      }
    }
  }
  // Non-B.Tech programmes ARE the branch dimension in the archive: MBA/MCA/
  // BBA/BCA/M.Tech papers carry branch=<programme> in the catalogue/DB, so a
  // broad "MBA 1-2 papers" ask must list papers instead of stopping at the
  // branch clarification (which only makes sense for B.Tech, where CSE/ECE/
  // ... still needs naming). An explicitly named branch always wins.
  if (!filters.branch && filters.programme && filters.programme !== "B.Tech") {
    filters.branch = filters.programme;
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

  const codeMatch = combined.match(/\b(\d{2}[A-Z]{2,4}\d{3}[A-Z]?)\b/i);
  if (codeMatch) filters.subjectCode = codeMatch[1].toUpperCase();

  // Extract residual subject keywords (e.g. DBMS, MFCS, Data Structures).
  // Tanglish filler words are stripped so follow-ups like "Inka 2023 vi
  // chupinchu" do not become a bogus subject.
  const stopRe =
    /\b(give|me|show|all|available|previous|old|questions?|papers?|qp|mid|regular|supplementary|year|sem|semester|b\.?\s*tech|m\.?\s*tech|mba|mca|bba|bca|aitam|from|years?|ivvu|ivvandi|cheppandi|cheppu|cheyandi|kavala|kavali|kaavali|kavalante|please|want|need|needed|get|tell|for|the|of|in|and|to|ar\d{2}|cse|csd|csc|csm|aiml|it|ece|eee|mech|civil|data\s*science|1st|2nd|3rd|4th|first|second|third|fourth|inka|inkoka|avi|vi|adi|idhi|chupinchu|chupinchandi|chey|cheythu|cheyyi|cheyyandi|unnaya|unna|unnayi|undi|untundi|undha|unda|unnada|undaa|leka|kuda|mari|appudu|ippudu|entha|enta|ela|evaru|emiti|enti|download|open|page|pdf|subject|subjects|code|syllabus|syllabi|curriculum|what|which|there|have|recent|latest|last|kavalsina|naku|naaku|naa|nenu|vaddu|vaaddu|vaddhu|branch|branches|branchlu|is|my|mee|your|yours|ga|ante|ani|anna|study|studying|chaduvuthunna|chadutunna|chaduvutunna)\b/gi;
  const residualOf = (t) =>
    String(t || "")
      .replace(stopRe, " ")
      .replace(/\b20\d{2}(?:[-–]\d{2,4})?\b/g, " ")
      .replace(/\b[1-4]\s*-\s*[12]\b/g, " ")
      .replace(/[^a-z0-9\s]/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
  // Subject-code questions carry the subject after "for/of" (or before "code").
  const codeTail =
    text.match(/(?:subject\s*)?code\s+(?:for|of|enti)\s*[:\-]?\s*(.+)$/i) ||
    text.match(/^(.+?)\s+(?:subject\s+)?code\b/i);
  let residual = residualOf(codeTail ? codeTail[1] : text);
  // A digits-only residue ("show page 2" -> "2") is a page number, not a
  // subject: drop it so the previous turn's subject is inherited instead of
  // being blocked by a truthy but meaningless residue.
  if (residual && !/[a-z]/i.test(residual)) residual = "";
  residual = residual.split(/\s+/).filter((w) => w && !/^\d+$/.test(w)).join(" ").trim();
  if (!residual && prevText) residual = residualOf(prevText);
  if (residual.length >= 2 && residual.length <= 60) {
    filters.subject = canonicalSubjectText(residual);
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
  maths: "mathematics",
  math: "mathematics",
};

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

function expandSubjectTerms(subject) {
  const s = canonicalSubjectText(subject).toLowerCase();
  if (!s) return "";
  const words = s.split(/\s+/).filter(Boolean);
  const expanded = words.map((w) => SUBJECT_SYNONYMS[w] || w);
  return [...new Set([...words, ...expanded.join(" ").split(/\s+/)])].join(" ");
}

async function hydratePapersWithSignedUrls(rows, matchType = "exact", requestedBranch = "") {
  if (!rows.length) return [];
  const docIds = rows.map((r) => r.id);
  const pagesRes = await query(
    `select id, document_id, page_number, r2_image_key, r2_thumb_key, width, height
     from public.document_pages
     where document_id = any($1::bigint[])
     order by document_id asc, page_number asc`,
    [docIds],
    { queryTimeoutMs: 5000 }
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
    // document_pages stores the published asset URL in r2_image_key when R2 is
    // not configured (assets live on the question-paper GitHub Pages host).
    // Prefer the direct URL so page previews work without R2 credentials.
    const urlOf = (key) => (key && /^https?:\/\//i.test(key) ? key : null);
    const pages = await Promise.all(
      rawPages.map(async (p) => {
        const directImage = urlOf(p.r2_image_key);
        const directThumb = urlOf(p.r2_thumb_key);
        return {
          pageNumber: p.page_number,
          width: p.width,
          height: p.height,
          thumbUrl: directThumb || (r2Ready ? await presignGet(p.r2_thumb_key) : null),
          imageUrl: directImage || (r2Ready ? await presignGet(p.r2_image_key) : null),
          downloadUrl: r2Ready
            ? await presignGet(p.r2_image_key, {
                downloadFilename: `${r.subject_code || r.original_filename || "paper"}_page_${p.page_number}.png`,
              })
            : directImage,
        };
      })
    );

    const downloadUrl = r2Ready
      ? await presignGet(r.r2_original_key, {
          downloadFilename: r.original_filename || "question_paper.pdf",
        })
      : null;

    out.push(
      PS.decoratePaper(
        {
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
          set: r.paper_set || null,
          paperSet: r.paper_set || null,
          sourcePdf: r.source_pdf_path || r.archive_member_path || null,
          sourcePdfPath: r.source_pdf_path || r.archive_member_path || null,
          sourcePageNumberStart: r.source_page_start || null,
          sourcePageNumberEnd: r.source_page_end || null,
          originalFilename: r.original_filename,
          sourceUrl: r.source_url,
          sourcePageUrl: r.source_page_url,
          officialArchiveUrl: r.official_archive_url || null,
          officialSourcePdfUrl: r.official_source_pdf_url || null,
          pageCount: Number(r.page_count || pages.length),
          classificationStatus: r.classification_status,
          ocrConfidence: Number(r.ocr_confidence || 0),
          score: r.rank !== undefined ? Number(r.rank) : null,
          downloadUrl,
          pages,
        },
        requestedBranch
      )
    );
    // Preserve the caller's fallback label for alternatives/photo matches.
    if (matchType !== "exact") out[out.length - 1].matchType = matchType;
  }
  return out;
}

function buildFilterWhere(f, { relaxYear = false, relaxReg = false, relaxStudentYear = false, relaxSemester = false } = {}) {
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
  if (!relaxStudentYear && f.studentYear && f.studentYear !== "unknown") {
    conds.push(`upper(d.student_year) = upper(${push(f.studentYear)})`);
  }
  if (!relaxSemester && f.semester && f.semester !== "unknown") {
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
    // Subject matching without the acronym trap: the expanded tsquery
    // ("dbms database management systems") ANDed never matches a vector
    // carrying only the long name (no "dbms" token), which made Postgres
    // return zero rows for acronym queries. Match instead: the raw phrase
    // (ilike / tsquery), the expanded tsquery, or ALL synonym-expansion
    // tokens together (so "management" alone cannot pull in unrelated
    // Managerial Economics papers).
    const hay = `(coalesce(d.subject_name,'') || ' ' || coalesce(d.title,'') || ' ' || coalesce(d.original_filename,'') || ' ' || coalesce(d.subject_code,''))`;
    const parts = [];
    if (String(f.subject).trim().length > 2) {
      const pPhrase = push(`%${f.subject}%`);
      parts.push(`${hay} ilike ${pPhrase}`);
      parts.push(`d.search_vector @@ websearch_to_tsquery('english', ${push(f.subject)})`);
    }
    parts.push(`d.search_vector @@ websearch_to_tsquery('english', ${push(expanded)})`);
    const rawWords = new Set(String(f.subject).toLowerCase().split(/\s+/).filter(Boolean));
    const synonymTokens = expanded
      .split(/\s+/)
      .filter(Boolean)
      .filter((t) => t.length > 2 && !rawWords.has(t));
    if (synonymTokens.length) {
      const andClauses = synonymTokens.map((t) => `${hay} ilike ${push(`%${t}%`)}`);
      parts.push(`(${andClauses.join(" and ")})`);
    }
    conds.push(`(${parts.join(" or ")})`);
    subjectExpr = `ts_rank(d.search_vector, websearch_to_tsquery('english', ${push(expanded)}))`;
  }

  return { whereSql: conds.join(" and "), params, subjectExpr };
}

async function searchQuestionPapers(rawFilters = {}, limit = 8) {
  const f = {
    programme: (rawFilters.programme || "").trim(),
    branch: (rawFilters.branch || "").trim(),
    academicYear: (rawFilters.academicYear || "").trim(),
    regulation: (rawFilters.regulation || "").trim(),
    studentYear: (rawFilters.studentYear || "").trim(),
    semester: (rawFilters.semester || "").trim(),
    examType: (rawFilters.examType || "").trim(),
    subjectCode: (rawFilters.subjectCode || "").trim(),
    subject: canonicalSubjectText(rawFilters.subject || rawFilters.q || ""),
  };
  // Broad listing (branch + slot, no subject) needs more rows than a subject
  // lookup so the student sees every distinct paper, with an honest total.
  // The widget reveals them six at a time, so returning the full set avoids
  // silently hiding the "common to all branches" group behind the page limit.
  const broad = !f.subject && !f.subjectCode;
  const safeLimit = Math.max(1, Math.min(60, Number(limit) || (broad ? 60 : 8)));

  if (!hasDatabase()) {
    // Same classification/dedupe semantics from the bundled catalogue.
    try {
      const st = searchStaticPapers(f, safeLimit);
      if (st && st.configured) return { ...st, filters: f };
    } catch (_) {}
    return { configured: false, exactCount: 0, alternativeCount: 0, papers: [] };
  }

  const finish = (list, matchType) => {
    const papers = PS.sortPapers(PS.dedupePapers(list));
    const counts = PS.countScopes(papers);
    const shown = papers.slice(0, safeLimit);
    if (matchType !== "exact") {
      for (const p of shown) p.matchType = "alternative";
    }
    return {
      configured: true,
      matchType,
      filters: f,
      exactCount: matchType === "exact" ? counts.exactCount : 0,
      commonCount: matchType === "exact" ? counts.commonCount : 0,
      multiCount: matchType === "exact" ? counts.multi : 0,
      alternativeCount: matchType === "alternative" ? counts.total : 0,
      counts,
      totalUnique: counts.total,
      hasMore: counts.total > shown.length,
      limit: safeLimit,
      papers: shown,
    };
  };

  const fetchCap = 400;
  const runSearch = async (opts) => {
    const { whereSql, params, subjectExpr } = buildFilterWhere(f, opts);
    params.push(fetchCap);
    const rankSel = subjectExpr ? `${subjectExpr} as rank` : `d.classification_confidence as rank`;
    // to_jsonb keeps this query valid before/after the provenance columns are
    // added by scripts/migrate_db.js (missing key simply yields null).
    const sql = `
      select d.id, d.title, d.subject_name, d.subject_code, d.programme, d.branch,
             d.academic_year, d.regulation, d.student_year, d.semester, d.exam_type,
             d.exam_date, d.original_filename, d.source_url, d.source_page_url, d.archive_member_path,
             (to_jsonb(d)->>'official_archive_url') as official_archive_url,
             (to_jsonb(d)->>'official_source_pdf_url') as official_source_pdf_url,
             (to_jsonb(d)->>'paper_set') as paper_set,
             (to_jsonb(d)->>'source_pdf_path') as source_pdf_path,
             (to_jsonb(d)->>'source_page_start')::int as source_page_start,
             (to_jsonb(d)->>'source_page_end')::int as source_page_end,
             d.r2_original_key, d.page_count, d.classification_status, d.ocr_confidence,
             ${rankSel}
      from public.documents d
      where ${whereSql}
      order by rank desc, d.academic_year desc, d.id desc
      limit $${params.length}
    `;
    const res = await query(sql, params, { queryTimeoutMs: 5000 });
    return res.rows;
  };

  let rows = await runSearch({});
  if (rows.length > 0) {
    return finish(await hydratePapersWithSignedUrls(rows, "exact", f.branch), "exact");
  }

  // Fallback alternatives only when user requested specific dimensions and
  // exact match wasn't found. Stage A relaxes year/regulation (same slot);
  // stage B also relaxes the year/semester slot (e.g. DBMS papers exist at
  // III-I but not III-II) so the student gets labelled alternatives instead
  // of a dead-end "not indexed yet". The requested BRANCH is never relaxed.
  const wantsYear = Boolean(f.academicYear || f.regulation);
  const wantsSlot = Boolean(f.studentYear || f.semester);
  if (wantsYear || wantsSlot) {
    rows = await runSearch({ relaxYear: true, relaxReg: Boolean(f.regulation) });
    if (!rows.length && wantsSlot) {
      rows = await runSearch({
        relaxYear: true,
        relaxReg: true,
        relaxStudentYear: true,
        relaxSemester: true,
      });
    }
    if (rows.length > 0) {
      return finish(await hydratePapersWithSignedUrls(rows, "alternative", f.branch), "alternative");
    }
  }

  return {
    configured: true,
    matchType: "none",
    filters: f,
    exactCount: 0,
    commonCount: 0,
    multiCount: 0,
    alternativeCount: 0,
    counts: { exact: 0, multi: 0, common: 0, total: 0 },
    totalUnique: 0,
    hasMore: false,
    limit: safeLimit,
    papers: [],
  };
}

async function searchQuickLinks(category = "") {
  if (!hasDatabase()) {
    // No Postgres: serve quick links from the bundled static catalogue
    // (synced daily from the aitam-qp-data repo by GitHub Actions).
    try { return staticQuickLinks(category) || []; } catch (_) { return []; }
  }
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
    params,
    { queryTimeoutMs: 6000 }
  );
  return res.rows;
}

/* ---------------- Catalog metadata fallback (no QP database) ----------------
 * When DATABASE_URL is not configured (local/dev), question-paper and
 * syllabus queries previously dead-ended ("archive worker awaiting
 * credentials"). The KB PDF catalog (data/kb/pdf_catalog.json, built by the
 * crawl) carries URL + link label for every discovered PDF, so we can still
 * return real, verified documents by title/subject/regulation metadata —
 * without inventing links. Note: the crawl catalog contains circulars,
 * timetables and syllabi; actual exam question papers live in the separate
 * QP archive (Previous Question Papers page / qpdownloads), which we link.
 */
const fs = require("fs");
const path = require("path");

let PDF_CATALOG = null;
function loadPdfCatalog() {
  if (PDF_CATALOG) return PDF_CATALOG;
  const candidates = [process.env.PDF_CATALOG_PATH || ""].filter(Boolean);
  // Same layout tolerance as knowledge.js: walk up from this file and probe
  // one level of subdirectories (Netlify Lambda nests the project folder).
  let cur = __dirname;
  for (let i = 0; i < 7; i++) {
    candidates.push(path.join(cur, "data", "kb", "pdf_catalog.json"));
    try {
      for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
        if (e.isDirectory()) candidates.push(path.join(cur, e.name, "data", "kb", "pdf_catalog.json"));
      }
    } catch (_) {}
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  candidates.push(path.resolve(process.cwd(), "data/kb/pdf_catalog.json"));
  if (process.env.LAMBDA_TASK_ROOT) candidates.push(path.join(process.env.LAMBDA_TASK_ROOT, "data", "kb", "pdf_catalog.json"));
  for (const f of candidates) {
    try {
      if (fs.existsSync(f)) {
        PDF_CATALOG = JSON.parse(fs.readFileSync(f, "utf8"));
        return PDF_CATALOG;
      }
    } catch (_) {}
  }
  PDF_CATALOG = [];
  return PDF_CATALOG;
}

const CATALOG_STOP = new Set([
  "question", "papers", "paper", "previous", "old", "model", "mid", "semester", "sem",
  "exam", "exams", "examination", "btech", "mtech", "mba", "mca", "bba", "bca",
  "the", "and", "for", "pdf", "aitam", "college", "regulation", "syllabus", "syllabi",
  "curriculum", "timetable", "time", "table", "schedule",
]);

function catalogTokens(s) {
  return String(s || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !CATALOG_STOP.has(t));
}

function catalogKind(url, label) {
  const t = `${url} ${label}`.toLowerCase();
  if (/syllabus|syllabi|curriculum/.test(t)) return "syllabus";
  if (/timetable|time table/.test(t)) return "timetable";
  if (/circular|notification/.test(t)) return "circular";
  if (/result/.test(t)) return "result notice";
  return "exam document";
}

function searchCatalog(filters = {}, mode = "papers", limit = 6) {
  const catalog = loadPdfCatalog();
  if (!catalog.length) return [];
  const safeLimit = Math.max(1, Math.min(12, Number(limit) || 6));
  const subjectTerms = new Set(catalogTokens(expandSubjectTerms(filters.subject || filters.q || "")));
  const branch = String(filters.branch || "").toLowerCase();
  const regulation = String(filters.regulation || "").toLowerCase().replace(/\s+/g, "");
  const scored = [];
  for (const entry of catalog) {
    const url = String(entry.url || "");
    const label = String(entry.label || entry.title || "");
    let file = "";
    try { file = decodeURIComponent(url.split("/").pop() || ""); } catch (_) { file = url.split("/").pop() || ""; }
    const hay = `${label} ${file}`.toLowerCase();
    const hayTokens = new Set(catalogTokens(hay));
    let score = 0;
    for (const t of subjectTerms) if (hayTokens.has(t)) score += t.length > 5 ? 3 : 2;
    if (branch && hay.includes(branch)) score += 2;
    if (regulation && hay.replace(/[\s-_]/g, "").includes(regulation)) score += 2;
    if (mode === "syllabus" && /syllabus|syllabi|curriculum/.test(hay)) score += 8;
    if (mode === "timetable" && /timetable|time table/.test(hay)) score += 8;
    if (mode === "papers" && /syllabus|syllabi/.test(hay)) score += 1;
    if (score <= 0) continue;
    // Latest-first tiebreak for timetables/circulars dated in the URL path.
    const dateMatch = url.match(/\/(\d{4})\/(\d{2})\/(\d{2})/);
    const dateKey = dateMatch ? Number(`${dateMatch[1]}${dateMatch[2]}${dateMatch[3]}`) : 0;
    scored.push({ entry, url, label, file, score, dateKey, kind: catalogKind(url, label) });
  }
  scored.sort((a, b) => b.score - a.score || b.dateKey - a.dateKey);
  return scored.slice(0, safeLimit).map((s) => {
    const metaBits = [];
    const reg = (s.label.match(/\bAR\s?[-_]?\d{2}\b/i) || s.file.match(/\bAR\s?[-_]?\d{2}\b/i) || [])[0];
    if (reg) metaBits.push(reg.replace(/\s+/g, "").toUpperCase());
    if (branch && s.label.toLowerCase().includes(branch)) metaBits.push(branch.toUpperCase());
    return {
      id: `catalog:${s.url}`,
      matchType: "catalog",
      kind: s.kind,
      title: s.label || s.file,
      subjectName: s.label || s.file,
      subjectCode: null,
      programme: filters.programme || "",
      branch: filters.branch || "",
      academicYear: filters.academicYear || "",
      regulation: reg ? reg.replace(/\s+/g, "").toUpperCase() : filters.regulation || "",
      studentYear: filters.studentYear || "",
      semester: filters.semester || "",
      examType: s.kind === "timetable" ? "Timetable" : "",
      sourceUrl: s.url,
      sourcePageUrl: "https://adityatekkali.edu.in/examcellpreviousquestionpapers.php",
      metaLine: metaBits.join(", "),
      score: s.score,
    };
  });
}

function scopeLabel(p) {
  if (p.matchType === "alternative") return "ALTERNATIVE (different slot/year)";
  if (p.scope === "common") return "COMMON TO ALL BRANCHES";
  if (p.scope === "multi") return `SHARED (${(p.branches || []).join("/")})`;
  return "EXACT BRANCH MATCH";
}

function paperContext(papers, filters, exactCount, alternativeCount) {
  const honestyNote =
    exactCount === 0 && alternativeCount > 0
      ? "\nIMPORTANT: exact=0 means NO paper matches all requested filters (e.g. the requested academic year). Say clearly that the exact paper is not indexed yet, then offer the [ALTERNATIVE] papers explicitly labelled as alternatives from other years/regulations. Never present an alternative as a paper for the requested year."
      : "";
  const commonNote =
    exactCount === 0 && papers.some((p) => p.scope === "common")
      ? "\nIMPORTANT: every listed paper is COMMON TO ALL BRANCHES (branch ALL), not a branch-exclusive paper. State that no exclusive paper for the requested branch is indexed for this year/semester, and that only these common papers are currently verified."
      : "";
  return (
    `VERIFIED QUESTION PAPERS IN DATABASE (filters=${JSON.stringify(filters)}, branchSpecific=${exactCount}, alternatives=${alternativeCount}, totalUnique=${papers.length}):${honestyNote}${commonNote}\n` +
    (papers.length
      ? papers
          .map(
            (p) =>
              `- [${scopeLabel(p)}] ${p.subjectName}${p.subjectCode ? ` (${p.subjectCode})` : ""} | Branch: ${p.branch} | Year/Sem: ${p.studentYear}-${p.semester} | Reg: ${p.regulation} | AY: ${p.academicYear} | Exam: ${p.examType} | Pages: ${p.pageCount} | AITAM source: ${p.officialSourcePageUrl || p.sourcePageUrl || "not published"} | PDF: ${p.assetPdfUrl || p.downloadUrl || p.sourceUrl}`
          )
          .join("\n")
      : "(no matching original question paper found for those exact filters; say clearly that this exact paper is not indexed yet and do NOT invent questions or links)")
  );
}

const PREVIOUS_PAPERS_URL = "https://adityatekkali.edu.in/examcellpreviousquestionpapers.php";
const QP_DOWNLOADS_URL = "https://exams.adityatekkali.edu.in/qpdownloads.php";

/**
 * Shared exam-document pre-context used by chat.js (and by the independent
 * evaluator, so both exercise the identical path):
 * - question-paper intent + DB configured  -> verified DB papers
 * - otherwise (local/dev, syllabus, generic timetable) -> catalog metadata
 *   hits (real URLs/titles from the crawl catalog) + archive page links.
 */
/**
 * QP intent for this turn, including short multi-turn follow-ups
 * ("Inka 2023 vi chupinchu", "Naku CSD kavali", "Page 2 open chey") that
 * carry no paper keyword but continue the previous paper search.
 */
function qpIntentForContext(text = "", prevText = "") {
  let isQP = isQuestionPaperQuery(text) || looksLikeQpShorthand(text);
  const prevIsQp = prevText && (isQuestionPaperQuery(prevText) || looksLikeQpShorthand(prevText));
  if (!isQP && prevIsQp && String(text).length <= 60 && isQpFollowUp(text)) {
    isQP = true;
  }
  return isQP;
}

/**
 * Cheap clarification preflight: broad QP asks that still lack branch carry
 * their filters in `text` alone, so the branch question can be built from
 * the bundled catalogue counts BEFORE any database paper search runs.
 * Running the search first burned a broad 400-row fetch + page hydration on
 * asks ("papers", "2-1 sem old questions") whose papers are then discarded
 * in favour of the clarification.
 */
function buildQpClarificationIfNeeded(text = "", prevText = "") {
  if (!qpIntentForContext(text, prevText)) return null;
  return buildQpClarification(text, prevText, { filters: extractQpFilters(text, prevText) });
}

async function buildExamContext(text = "", prevText = "") {
  const isQP = qpIntentForContext(text, prevText);
  const isSyllabus = /\b(syllabus|syllabi|curriculum)\b/i.test(text);
  const isTimetable = /\b(timetable|time\s*table|exam\s*schedule)\b/i.test(text);
  if (!isQP && !isSyllabus && !isTimetable) return { extraContext: "", papers: [], filters: null };
  const filters = extractQpFilters(text, prevText);
  if (isQP && hasDatabase()) {
    try {
      // One overall deadline for the whole DB attempt (search + alternative
      // retry + page hydration can otherwise stack three 5s query timeouts
      // on a cold/slow DB and push the response past the platform edge
      // window — observed live as client fetch failures at ~19-26s on
      // broad listings that answer in <1s when warm). On deadline expiry
      // we fall through to the static catalogue below, which is a complete
      // verified mirror of the same papers. 6s is generous for a warm DB
      // (broad listings answer in <1s) and keeps cold-instance TTFB
      // comfortably inside the edge window.
      const dbAttempt = searchQuestionPapers(filters, filters.subject || filters.subjectCode ? 20 : 60);
      dbAttempt.catch(() => {});
      const qp = await Promise.race([
        dbAttempt,
        new Promise((_, rej) => setTimeout(() => rej(new Error("qp db deadline")), 6000)),
      ]);
      const papers = qp.papers || [];
      if (papers.length) {
        return {
          extraContext: paperContext(papers, filters, qp.exactCount, qp.alternativeCount),
          papers,
          filters,
          counts: qp.counts,
          totalUnique: qp.totalUnique,
          hasMore: qp.hasMore,
          matchType: qp.matchType,
        };
      }
      // DB miss (exact + alternatives): fall through to the static
      // catalogue below instead of dead-ending with an empty context.
    } catch (_) {
      // DB error: fall through to the static catalogue below.
    }
  }
  // Static question-paper catalogue (data/catalogue.json, ~1.6k papers with
  // assets on GitHub Pages, synced daily by the ingest-qp workflow): the
  // no-Postgres path that still returns verified per-paper records.
  if (isQP && hasStaticCatalogue()) {
    try {
      const st = searchStaticPapers(filters, filters.subject || filters.subjectCode ? 20 : 60);
      if (st && st.papers && st.papers.length) {
        return {
          extraContext:
            paperContext(st.papers, filters, st.exactCount, st.alternativeCount) +
            "\nSource: static question-paper catalogue. List these papers with their links; do not invent other papers.",
          papers: st.papers,
          filters,
          counts: st.counts,
          totalUnique: st.totalUnique,
          hasMore: st.hasMore,
          matchType: st.matchType,
        };
      }
    } catch (_) {}
  }
  const mode = isQP ? "papers" : isSyllabus ? "syllabus" : "timetable";
  const hits = searchCatalog(filters, mode, 6);
  // Catalog-metadata hits are context lines for the answerer, not verified
  // question papers: never attach syllabus/timetable catalog rows as the
  // response `papers` (the widget hides matchType "catalog" rows, but API
  // consumers would see unrelated documents labelled as papers).
  const papers = [];
  const lines = hits.map((h) => `- [${h.kind}] ${h.subjectName} — ${h.sourceUrl}${h.metaLine ? ` (${h.metaLine})` : ""}`);
  const extraContext = [
    `EXAM DOCUMENT CATALOG METADATA (filters=${JSON.stringify(filters)}):`,
    lines.length ? lines.join("\n") : "(no catalog document clearly matches those filters)",
    `Question-paper archive pages: ${PREVIOUS_PAPERS_URL} and ${QP_DOWNLOADS_URL}`,
    "Instructions: list only the catalog documents above that clearly match the request (title + link). Do NOT invent paper links or question content. If no exact paper is listed, say papers are archived by branch/semester/regulation on the Previous Question Papers page and ask for branch/semester/regulation when that would help.",
  ].join("\n");
  return { extraContext, papers, filters };
}

const ROMAN_TO_DIGIT = { I: "1", II: "2", III: "3", IV: "4" };

function isQpFollowUp(text = "") {
  const t = String(text || "");
  if (/\b(20\d{2}|ar\s*[-_]?\d{2}|[1-4]\s*-\s*[12]|pdf|page\s*\d*)\b/i.test(t)) return true;
  if (/\b\d{2}[A-Z]{2,4}\d{3}[A-Z]?\b/i.test(t)) return true;
  if (/\b(inka|inkoka|chupinchu|chupinchandi|avi|vi|adi|last|previous|old|show)\b/i.test(t)) return true;
  const normalized = normalizeBranchMentions(t);
  return BRANCH_ALIASES.some(([re]) => re.test(normalized));
}

function qpValueFromFilters(f, branch) {
  const parts = [];
  if (branch) parts.push(branch);
  if (f.studentYear && f.semester) {
    parts.push(`${ROMAN_TO_DIGIT[f.studentYear] || f.studentYear}-${ROMAN_TO_DIGIT[f.semester] || f.semester}`);
  } else if (f.studentYear) {
    parts.push(`${ROMAN_TO_DIGIT[f.studentYear] || f.studentYear}th year`);
  } else if (f.semester) {
    parts.push(`${ROMAN_TO_DIGIT[f.semester] || f.semester}th semester`);
  }
  if (f.regulation) parts.push(f.regulation);
  if (f.academicYear) parts.push(f.academicYear);
  if (f.examType === "Supplementary") parts.push("supplementary");
  parts.push("question papers");
  return parts.join(" ");
}

/**
 * Universal broad-query clarification: when a question-paper request has no
 * subject, subject code, branch or year/semester yet, ask ONE question.
 * Branch options are counted from the actual catalogue constrained by the
 * filters already supplied (year/regulation/exam type), never hardcoded.
 */
function buildQpClarification(text = "", prevText = "", examCtx = null) {
  const f = (examCtx && examCtx.filters) || extractQpFilters(text, prevText);
  if (!f || f.subject || f.subjectCode) return null;
  if (f.branch) return null;
  // A named non-B.Tech programme (MBA/MCA/BBA/BCA/M.Tech) already fixes the
  // archive dimension — extractQpFilters mirrors it into branch, and this
  // guard covers filter objects built by other paths.
  if (f.programme && f.programme !== "B.Tech") return null;
  // An explicit "all branches/years" ask ("all 2-1 papers") is a listing,
  // not a clarification: the student has already answered the branch
  // question by asking for everything.
  if (/\ball\b/i.test(String(text || ""))) return null;
  // Page/PDF follow-ups ("show page 2", "download PDF") continue the previous
  // paper search; asking for the branch again would discard that context.
  const prevIsQp = prevText && (isQuestionPaperQuery(prevText) || looksLikeQpShorthand(prevText));
  if (
    prevIsQp &&
    /\b(page\s*\d+|\d+\s*(?:st|nd|rd|th)?\s*page|download|pdf|open|chupinchu|inka)\b/i.test(String(text || ""))
  ) {
    return null;
  }

  let pool = [];
  try {
    const cat = loadCatalogue();
    pool = cat && Array.isArray(cat.papers) ? cat.papers : [];
  } catch (_) {}
  const counts = new Map();
  for (const p of pool) {
    if (f.academicYear && !String(p.academicYear || "").startsWith(f.academicYear)) continue;
    if (f.regulation && String(p.regulation || "").toUpperCase() !== String(f.regulation).toUpperCase()) continue;
    if (f.studentYear && String(p.studentYear || "").toUpperCase() !== String(f.studentYear).toUpperCase()) continue;
    if (f.semester && String(p.semester || "").toUpperCase() !== String(f.semester).toUpperCase()) continue;
    if (f.examType && !String(p.examType || "").toLowerCase().includes(String(f.examType).toLowerCase())) continue;
    const b = String(p.branch || "").trim().toUpperCase();
    if (!b || b === "UNKNOWN" || b === "ALL" || b.includes("/")) continue;
    counts.set(b, (counts.get(b) || 0) + 1);
  }
  let buttons = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([b]) => ({ label: b, value: qpValueFromFilters(f, b) }));
  if (!buttons.length) {
    buttons = ["CSE", "ECE", "EEE", "MECH", "CIVIL", "CSD"].map((b) => ({
      label: b,
      value: qpValueFromFilters(f, b),
    }));
  }
  const slot =
    f.studentYear && f.semester
      ? `${ROMAN_TO_DIGIT[f.studentYear] || f.studentYear}-${ROMAN_TO_DIGIT[f.semester] || f.semester}`
      : f.studentYear || f.semester || "";
  const scope = [slot, f.academicYear, f.regulation].filter(Boolean).join(" ");
  return {
    question:
      (scope
        ? `Previous papers (${scope}) are indexed for several branches. `
        : "Previous papers are indexed for every branch. ") +
      "Which branch are you studying?",
    buttons,
  };
}

/**
 * Subject-code lookup ("What is the subject code for DBMS?"): aggregates the
 * indexed catalogue (or DB) by code/regulation/branch. Data-driven; returns
 * extraContext for the answerer, or null when not a code question.
 */
async function buildSubjectCodeContext(text = "", prevText = "") {
  if (!/\b(subject\s*code|code\s+(?:for|of|enti)|codes?\b[^?]*\bfor\b)/i.test(String(text || ""))) {
    return null;
  }
  const f = extractQpFilters(text, prevText);
  const subject = String(f.subject || "").trim();
  if (!subject) return null;

  const searchFilters = {
    subject,
    branch: f.branch || "",
    regulation: f.regulation || "",
  };
  let papers = [];
  if (hasDatabase()) {
    try {
      const dbAttempt = searchQuestionPapers(searchFilters, 20);
      dbAttempt.catch(() => {});
      const r = await Promise.race([
        dbAttempt,
        new Promise((_, rej) => setTimeout(() => rej(new Error("qp db deadline")), 6000)),
      ]);
      papers = (r && r.papers) || [];
    } catch (_) {}
  }
  if (!papers.length && hasStaticCatalogue()) {
    try {
      const st = searchStaticPapers(searchFilters, 20);
      papers = (st && st.papers) || [];
    } catch (_) {}
  }
  if (!papers.length && (f.branch || f.regulation)) {
    // Scoped lookup found nothing; retry unscoped so the answer can say
    // which branch/regulation combinations actually carry this subject.
    try {
      const st = hasStaticCatalogue() ? searchStaticPapers({ subject }, 20) : null;
      if (st && st.papers && st.papers.length) papers = st.papers;
    } catch (_) {}
  }
  if (!papers.length) {
    return {
      extraContext: `SUBJECT CODE LOOKUP: subject="${subject}". No indexed paper record matches that subject yet. Say the code was not found in the indexed archive and do not invent one.`,
      papers: [],
      subject,
      lines: [],
      notFound: true,
    };
  }
  const groups = new Map();
  for (const p of papers) {
    const code = p.subjectCode || "(no code)";
    const key = `${code}|${p.regulation || ""}|${p.branch || ""}`;
    if (!groups.has(key)) {
      groups.set(key, {
        code,
        name: p.subjectName || subject,
        regulation: p.regulation || "unknown",
        branch: p.branch || "unknown",
        years: new Set(),
      });
    }
    if (p.academicYear && p.academicYear !== "unknown") groups.get(key).years.add(p.academicYear);
  }
  const lines = [...groups.values()]
    .slice(0, 8)
    .map(
      (g) =>
        `- ${g.name} — code ${g.code} | ${g.branch} | ${g.regulation} | academic years: ${
          [...g.years].join(", ") || "unknown"
        }`,
    );
  return {
    extraContext:
      `SUBJECT CODE LOOKUP (from the indexed catalogue, subject="${subject}"):\n${lines.join("\n")}\n` +
      "Answer with the code(s) above, grouped by branch/regulation when they differ. Do not invent codes.",
    papers: [],
    subject,
    lines: lines.map((l) => l.replace(/^- /, "")),
    notFound: false,
  };
}

module.exports = {
  isQuestionPaperQuery,
  looksLikeQpShorthand,
  extractQpFilters,
  normalizeBranchMentions,
  searchQuestionPapers,
  hydratePapersWithSignedUrls,
  searchQuickLinks,
  searchCatalog,
  buildExamContext,
  buildQpClarification,
  buildQpClarificationIfNeeded,
  qpIntentForContext,
  isQpFollowUp,
  splitJoinedQpTokens,
  canonicalSubjectText,
  buildSubjectCodeContext,
  expandSubjectTerms,
  paperContext,
};
