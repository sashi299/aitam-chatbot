// Netlify Function: POST /.netlify/functions/chat
// Body: { messages: [{ role: "user" | "assistant", content: "..." }] }
// Returns: { reply, sources, suggestions, clarify, confidence, lowConfidence, answerMode, meta }

const crypto = require("crypto");
const { hasDatabase, query: dbQuery } = require("./lib/db");
const {
  isQuestionPaperQuery,
  looksLikeQpShorthand,
  extractQpFilters,
  searchQuestionPapers,
  hydratePapersWithSignedUrls,
  searchQuickLinks,
  buildExamContext,
  buildQpClarification,
  buildQpClarificationIfNeeded,
  qpIntentForContext,
  isQpFollowUp,
  buildSubjectCodeContext,
} = require("./lib/qp-search");
const { hasStaticCatalogue, loadCatalogue, searchStaticPhotoMatch } = require("./lib/static-catalogue");
const KB = require("./lib/knowledge");
const T = require("./lib/text");
const { answer: pipelineAnswer } = require("./lib/pipeline");
const C = require("./lib/conversation");
const S = require("./lib/suggestions");
const llm = require("./lib/llm");

const MAX_HISTORY = 8;
const MAX_INPUT_CHARS = 500;
const MAX_BODY_BYTES = 16384;
const MAX_PHOTO_BODY_BYTES = 6 * 1024 * 1024;

// Defaults are sized for a shared campus NAT (many students behind one
// public IP): generous enough for normal back-and-forth chatting, still
// tight enough to stop runaway loops. Per-instance buckets remain a
// best-effort guard, not a billing boundary.
const RATE_LIMIT_MAX = Math.max(1, Number(process.env.RATE_LIMIT_MAX || 30));
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_HOURLY_MAX = Math.max(10, Number(process.env.RATE_LIMIT_HOURLY_MAX || 600));
const RATE_LIMIT_HOUR_MS = 60 * 60 * 1000;

const DEFAULT_ALLOWED_ORIGINS = [
  "https://aitam-chatbot-tekkali.netlify.app",
  "https://aitam-chatbot.vercel.app",
  "https://adityatekkali.edu.in",
  "https://www.adityatekkali.edu.in",
  "https://exams.adityatekkali.edu.in",
];
// Vercel preview deployments of this project (aitam-chatbot-<hash>.vercel.app).
const VERCEL_PREVIEW_ORIGIN_RE = /^https:\/\/aitam-chatbot(?:-[a-z0-9-]+)?\.vercel\.app$/i;
const EXTRA_ORIGINS = (process.env.ALLOWED_ORIGIN || "")
  .split(",")
  .map((s) => s.trim())
  .filter((s) => s && s !== "*");

function lastRequestText(messages) {
  const last = Array.isArray(messages) && messages.length ? messages[messages.length - 1] : null;
  return String((last && last.content) || "").trim();
}

const FALLBACK_CONTACT =
  "AITAM admissions: 92466 57908 / 92466 57913 · https://adityatekkali.edu.in/contact.php";

function getAllowedCorsHeaders(event) {
  const origin = (event.headers && (event.headers.origin || event.headers.Origin)) || "";
  if (!origin) {
    return {
      allowed: true,
      headers: {
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        Vary: "Origin",
      },
    };
  }
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  const isAllowed =
    isLocal ||
    DEFAULT_ALLOWED_ORIGINS.includes(origin) ||
    EXTRA_ORIGINS.includes(origin) ||
    VERCEL_PREVIEW_ORIGIN_RE.test(origin);
  if (!isAllowed) return { allowed: false, headers: { Vary: "Origin" } };
  return {
    allowed: true,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      Vary: "Origin",
    },
  };
}

/* ---------------- rate limiter (per warm instance, per IP) ---------------- */

const RATE_BUCKETS = new Map();

function getClientIp(event) {
  const h = event.headers || {};
  const first = (v) => (Array.isArray(v) ? v[0] : v || "").split(",")[0].trim();
  // Platform-set client IP headers first (not client-spoofable). Vercel sets
  // x-vercel-forwarded-for; Netlify sets x-nf-client-connection-ip.
  const platform =
    first(h["x-vercel-forwarded-for"]) ||
    first(h["x-nf-client-connection-ip"]) ||
    first(h["cf-connecting-ip"]) ||
    first(h["x-real-ip"]);
  if (platform) return platform;
  const xff = h["x-forwarded-for"] || h["X-Forwarded-For"] || "";
  const parts = String(xff).split(",").map((s) => s.trim()).filter(Boolean);
  // Last hop is the proxy nearest this function (hardest for a client to
  // spoof by sending its own X-Forwarded-For header).
  return parts[parts.length - 1] || first(h["client-ip"]) || "local";
}

function checkRateLimit(ip) {
  const now = Date.now();
  const minCutoff = now - RATE_LIMIT_WINDOW_MS;
  const hourCutoff = now - RATE_LIMIT_HOUR_MS;
  if (RATE_BUCKETS.size > 500) {
    for (const [k, arr] of RATE_BUCKETS.entries()) {
      const fresh = arr.filter((t) => t > hourCutoff);
      if (fresh.length) RATE_BUCKETS.set(k, fresh);
      else RATE_BUCKETS.delete(k);
    }
  }
  const timestamps = (RATE_BUCKETS.get(ip) || []).filter((t) => t > hourCutoff);
  const recentMin = timestamps.filter((t) => t > minCutoff);
  if (recentMin.length >= RATE_LIMIT_MAX) {
    RATE_BUCKETS.set(ip, timestamps);
    const retrySec = Math.max(1, Math.ceil((recentMin[0] + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retrySec };
  }
  if (timestamps.length >= RATE_LIMIT_HOURLY_MAX) {
    RATE_BUCKETS.set(ip, timestamps);
    const retrySec = Math.max(60, Math.ceil((timestamps[0] + RATE_LIMIT_HOUR_MS - now) / 1000));
    return { allowed: false, retrySec };
  }
  timestamps.push(now);
  RATE_BUCKETS.set(ip, timestamps);
  return { allowed: true, retrySec: 0 };
}

const json = (statusCode, obj, corsHeaders = {}, extraHeaders = {}) => ({
  statusCode,
  headers: {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...corsHeaders,
    ...extraHeaders,
  },
  body: JSON.stringify(obj),
});

function friendlyRateLimit(retrySec) {
  return {
    reply: `You're sending questions a bit quickly. Please wait ${retrySec}s and try again.\n\n${FALLBACK_CONTACT}`,
    sources: [],
    suggestions: [],
    clarify: null,
    confidence: 0,
    lowConfidence: true,
    answerMode: "rate-limited",
  };
}

const PAPER_ARCHIVE_PAGE = "https://adityatekkali.edu.in/examcellpreviousquestionpapers.php";
const QP_DOWNLOADS_PAGE = "https://exams.adityatekkali.edu.in/qpdownloads.php";

function paperScope(p) {
  if (p.matchType === "alternative") return "alternative";
  if (p.scope) return p.scope;
  const raw = String(
    Array.isArray(p.branches) && p.branches.length ? p.branches.join("/") : p.branch || ""
  ).toUpperCase();
  if (raw === "ALL") return "common";
  if (raw.includes("/")) return "multi";
  return "exact";
}

function paperSourceUrl(p) {
  return (
    p.officialSourcePageUrl ||
    (p.sourcePageUrl && !/github\.io|githubusercontent\.com/i.test(p.sourcePageUrl) ? p.sourcePageUrl : "") ||
    PAPER_ARCHIVE_PAGE
  );
}

function paperSources(papers) {
  const seen = new Set();
  const out = [];
  for (const p of papers) {
    const url = paperSourceUrl(p);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      title: `${p.subjectName || "Question paper"}${p.subjectCode ? ` (${p.subjectCode})` : ""}`,
      url,
    });
    if (out.length === 3) break;
  }
  return out;
}

function paperLine(p) {
  const bits = [
    p.regulation,
    p.academicYear,
    p.examDate,
    p.examType,
    p.pageCount ? `${p.pageCount} page${p.pageCount === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return `• ${p.subjectName}${p.subjectCode ? ` (${p.subjectCode})` : ""} — ${bits.join(", ")}`;
}

function slotLabel(filters = {}) {
  const branch = filters.branch ? String(filters.branch).toUpperCase() : "";
  const slot =
    filters.studentYear && filters.semester
      ? `${filters.studentYear}-${filters.semester}`
      : filters.studentYear
        ? `${filters.studentYear} year`
        : filters.semester
          ? `${filters.semester} semester`
          : "";
  return [branch, slot].filter(Boolean).join(" • ");
}

/**
 * Deterministic paper listing: grouped by scope so a common-to-all paper is
 * never presented as a branch-exclusive "exact" match, with the real unique
 * total and an honest coverage sentence.
 */
function buildPapersReply(papers, filters = {}, totals = null) {
  const groups = { exact: [], multi: [], common: [], alternative: [] };
  for (const p of papers) {
    const scope = paperScope(p);
    (groups[scope] || groups.exact).push(p);
  }
  const total = Math.max(papers.length, Number((totals && totals.total) || 0));
  const label = slotLabel(filters);
  const shown = papers.length < total ? ` (showing ${papers.length})` : "";
  const header = `${label ? `${label} — ` : ""}${total} unique question paper${total === 1 ? "" : "s"} indexed${shown}`;
  const parts = [`**${header}**`];
  const pushGroup = (title, list, max) => {
    if (!list.length) return;
    parts.push(`\n**${title}** (${list.length})`);
    parts.push(list.slice(0, max).map(paperLine).join("\n"));
    if (list.length > max) parts.push(`…and ${list.length - max} more in the paper cards below.`);
  };
  pushGroup("Exact branch match", groups.exact, 6);
  pushGroup("Shared with other branches", groups.multi, 4);
  pushGroup("Common to all branches", groups.common, 4);
  pushGroup("Alternative papers (different year/semester)", groups.alternative, 4);

  if (groups.alternative.length) {
    parts.push(
      "\nThese are **alternatives** — no paper matched every requested filter. They are not the exact paper you asked for."
    );
  }
  if (!groups.exact.length && !groups.multi.length && groups.common.length) {
    parts.push(
      `\nNo ${filters.branch ? String(filters.branch).toUpperCase() : "branch"}-exclusive paper is indexed for this year/semester yet — only these common papers are currently verified in the AITAM archive.`
    );
  }
  parts.push(
    `\nOpen the cards below for page previews and the archived PDF. Official archive: ${PAPER_ARCHIVE_PAGE}`
  );
  return parts.join("\n");
}

// A pure paper listing ("csd 2-1 papers", "DBMS old papers") is fully
// answered by the verified catalogue rows: routing it through the LLM only
// adds seconds of latency and risks the model re-labelling common papers,
// collapsing distinct exam sessions or printing asset-host URLs as sources.
// Compound questions (teacher + papers, syllabus units, fees, ...) keep the
// full pipeline.
function isPurePaperListing(text, prevText = "") {
  const t = String(text || "");
  if (
    /\b(syllabi|syllabus|curriculum|units?|teach\w*|teachers?|faculty|hod|principal|fees?|hostel|placements?|admissions?|eligib\w+|timetables?|library|transport|notifications?)\b/i.test(t)
  ) {
    return false;
  }
  const hasPaperWord = /\b(?:question\s*)?papers?\b/i.test(t) || isQuestionPaperQuery(t);
  if (hasPaperWord) {
    if (/\b(who|email|phone|contact)\b/i.test(t) && !/\bpapers?\b/i.test(t)) return false;
    return true;
  }
  // No "papers" word: shorthand searches ("2024 DBMS CSE 2-1", "23CST202")
  // and short follow-ups that only add a search dimension to the previous
  // paper ask ("DBMS papers" -> "CSE 3-2") are still pure listings once
  // verified papers were found for the combined filters. Page/download
  // follow-ups ("show page 2") keep the full pipeline: they act on an
  // already-selected paper rather than requesting a new listing.
  if (/\bsubjects?\b/i.test(t)) return false;
  if (looksLikeQpShorthand(t)) return true;
  if (
    prevText &&
    t.length <= 60 &&
    !/\b(page\s*\d+|download|open|pdf)\b/i.test(t) &&
    isQpFollowUp(t) &&
    qpIntentForContext(t, prevText)
  ) {
    return true;
  }
  return false;
}

function paperFollowUps(filters = {}) {
  const branch = filters.branch ? String(filters.branch).toUpperCase() : "";
  const out = [];
  if (branch) out.push(`${branch} 2-2 papers`);
  out.push("CSE 2-1 papers", "2024 old papers", "CSD subjects");
  return S.list([...new Set(out)].slice(0, 3), { kind: "contextual-followup", targetCategory: "question-papers" }, 3);
}

async function handlePhoto(payload, messages, last, prevUser) {
  const base = {
    reply: "",
    sources: [],
    suggestions: [],
    clarify: null,
    confidence: 0.2,
    lowConfidence: true,
    answerMode: "photo",
  };
  let extracted = { confidence: 0, subjectCode: null, subjectName: null, questionsSnippet: "" };
  if (llm.available()) {
    const mime = /^image\/(png|jpeg|jpg|webp)$/i.test(payload.imageMime || "") ? payload.imageMime : "image/jpeg";
    try {
      const raw = await llm.generate({
        contents: [
          {
            role: "user",
            parts: [
              { inlineData: { mimeType: mime, data: payload.imageBase64 } },
              {
                text:
                  "Inspect this question-paper photo (even if cropped, rotated or slightly blurry). " +
                  'Do NOT invent missing text. Return strict JSON: {"confidence":0..1,"subjectCode":string|null,"subjectName":string|null,"branch":string|null,"regulation":string|null,"questionsSnippet":string}.',
              },
            ],
          },
        ],
        temperature: 0,
        maxOutputTokens: 700,
        timeoutMs: 9000,
        budgetMs: 14000,
      });
      extracted = JSON.parse(String(raw).replace(/^```(?:json)?\s*|\s*```$/gi, "").trim());
    } catch (_) {
      // OCR/vision is best-effort.
    }
  }

  let papers = [];
  if (hasDatabase() && (extracted.subjectCode || extracted.subjectName)) {
    try {
      const code = extracted.subjectCode ? String(extracted.subjectCode).toUpperCase() : null;
      const subj = extracted.subjectName ? String(extracted.subjectName) : null;
      const snip = String(extracted.questionsSnippet || "").slice(0, 600);
      const res = await dbQuery(
        `select d.id, d.title, d.subject_name, d.subject_code, d.programme, d.branch,
                d.academic_year, d.regulation, d.student_year, d.semester, d.exam_type,
                d.exam_date, d.original_filename, d.source_url, d.source_page_url,
                d.r2_original_key, d.page_count, d.classification_status, d.ocr_confidence,
                ((case when $1::text is not null and upper(d.subject_code) = $1::text then 2.0 else 0 end) +
                 ts_rank(d.search_vector, plainto_tsquery('english', coalesce($2,'') || ' ' || coalesce($3,'')))) as rank
         from public.documents d
         where d.is_deleted = false and d.is_duplicate = false and d.doc_kind = 'question_paper'
           and (($1::text is not null and upper(d.subject_code) = $1::text)
                or d.search_vector @@ plainto_tsquery('english', coalesce($2,'') || ' ' || coalesce($3,'')))
         order by rank desc limit 5`,
        [code, subj, snip],
        { queryTimeoutMs: 8000 }
      );
      papers = await hydratePapersWithSignedUrls(res.rows, "photo_match");
    } catch (_) {
      papers = [];
    }
  }
  // No Postgres: fall back to the static GitHub-Pages catalogue photo match.
  if (!papers.length && hasStaticCatalogue() && (extracted.subjectCode || extracted.subjectName)) {
    try {
      papers = searchStaticPhotoMatch(extracted, 5).papers || [];
    } catch (_) {
      papers = [];
    }
  }

  const extraContext =
    `PHOTO OCR IDENTIFICATION:\n${JSON.stringify(extracted)}\n` +
    `MATCHED ARCHIVED PAPERS (${papers.length}):\n` +
    (papers.length
      ? papers.map((p) => `- ${p.subjectName} (${p.subjectCode || "no code"}) | ${p.branch} | ${p.academicYear} | ${p.examType} | Pages: ${p.pageCount} | Source: ${p.sourceUrl}`).join("\n")
      : "(no matching archived question paper found in database)");

  const result = await pipelineAnswer({ messages, extraContext });
  return {
    ...base,
    ...result,
    sources: result.sources && result.sources.length ? result.sources : base.sources,
    papers: papers.length ? papers : undefined,
    extracted,
    answerMode: "photo",
    confidence: papers.length ? 0.8 : extracted && extracted.confidence ? 0.35 : 0.15,
    lowConfidence: !papers.length,
  };
}

function syllabusValue(parts) {
  return parts.filter(Boolean).join(" ");
}

/**
 * Parse a syllabus course-structure table segment ("BH 25BHT101
 * Communicative English 3 0 0 3") into {code, name} rows, verbatim from the
 * official document text. Used for the deterministic (no-LLM) syllabus
 * answer so the fallback lists real subjects instead of a document header.
 */
function parseCourseRows(segment) {
  const text = String(segment || "").replace(/\s+/g, " ");
  const rows = [];
  const re = /\b\d{2}[A-Z]{2,4}\d{3,4}[A-Z]?\b/g;
  const matches = [...text.matchAll(re)];
  for (let i = 0; i < matches.length; i++) {
    const code = matches[i][0].toUpperCase();
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    let raw = text.slice(start, end);
    // Cut at the next category token or Total row that precedes the next code.
    const catCut = raw.search(/\s(?:BH|BS|ES|PC|HS|MC|IP|SC|PCC|ESC|HMC)\s+\d{2}[A-Z]{2,4}\d{3,4}/i);
    if (catCut > 0) raw = raw.slice(0, catCut);
    const totalCut = raw.search(/\bTotal\b/i);
    if (totalCut > 0) raw = raw.slice(0, totalCut);
    const legendCut = raw.search(/\bL\s*[-–]\s*Lectures?\b/i);
    if (legendCut > 0) raw = raw.slice(0, legendCut);
    // Strip trailing L-T-P-C numbers, stray digits, and the next row's
    // category token (BH/ES/PC...) that precedes the next course code.
    let toks = raw.trim().split(/\s+/).filter(Boolean);
    const CAT = new Set(["BH", "BS", "ES", "PC", "HS", "MC", "IP", "SC"]);
    while (toks.length && (/^[\d.]+$/.test(toks[toks.length - 1]) || CAT.has(toks[toks.length - 1]))) toks.pop();
    toks = toks.filter((t) => !/^[\d.]+$/.test(t) || /\d/.test(t) && /[A-Za-z]/.test(t));
    toks = toks.filter((t) => !/^[\d.]+$/.test(t));
    const name = toks.join(" ").replace(/\s+/g, " ").trim();
    if (name.length < 3 || name.length > 90 || !/[A-Za-z]/.test(name)) continue;
    if (/^(total|category|course\s*code|course\s*name)$/i.test(name)) continue;
    if (rows.some((r) => r.code === code && r.name.toLowerCase() === name.toLowerCase())) continue;
    rows.push({ code, name });
  }
  return rows;
}

/**
 * Build a deterministic subject list from syllabus chunks: segment the text
 * by "I Year I Semester" style headings, keep the requested year/semester
 * (or all segments for an all-years request), and parse course rows.
 */
function buildSyllabusDirectReply(scoredChunks, filters, allYears) {
  const yearNumWanted = { I: "1", II: "2", III: "3", IV: "4" }[filters.studentYear] || "";
  const semNumWanted = { I: "1", II: "2" }[filters.semester] || "";
  const roman = { "1": "I", "2": "II", "3": "III", "4": "IV" };
  const wantedYears = allYears ? ["I", "II", "III", "IV"] : yearNumWanted ? [roman[yearNumWanted]] : ["I", "II", "III", "IV"];
  const wantedSems = allYears || !semNumWanted ? ["I", "II"] : [roman[semNumWanted]];
  const groups = new Map(); // heading -> rows
  for (const { text } of scoredChunks || []) {
    const raw = String(text);
    // Heading styles in the indexed PDFs: spaced B.Tech headings, glued OCR
    // headings ("IYEARIISEMESTER"), reversed structure headings
    // ("SEMESTER-I") and standalone semester headings in programme
    // documents (MBA/MCA structure tables carry no year heading).
    let heads = [...raw.matchAll(/\b(I|II|III|IV)\s+Year\s+(I|II)\s+Semester\b/g)].map((m) => ({ index: m.index, y: m[1], s: m[2] }));
    if (!heads.length) {
      heads = [...raw.matchAll(/(I|II|III|IV)YEAR(I|II|III|IV)SEMESTER/g)].map((m) => ({ index: m.index, y: m[1], s: m[2] }));
    }
    if (!heads.length) {
      const semYear = { I: "I", II: "I", III: "II", IV: "II" };
      heads = [...raw.matchAll(/SEMESTER\s*[-–]?\s*(III|IV|II|I)\b/g)].map((m) => ({ index: m.index, y: semYear[m[1]] || "I", s: m[1] }));
      if (!heads.length) {
        heads = [...raw.matchAll(/\b(III|IV|II|I)\s+SEMESTER\b/g)].map((m) => ({ index: m.index, y: semYear[m[1]] || "I", s: m[1] }));
      }
    }
    heads.sort((a, b) => a.index - b.index);
    if (!heads.length) {
      const rows = parseCourseRows(text);
      if (rows.length && !allYears) {
        const key = "Subjects";
        if (!groups.has(key)) groups.set(key, []);
        for (const r of rows) if (!groups.get(key).some((x) => x.code === r.code && x.name === r.name)) groups.get(key).push(r);
      }
      continue;
    }
    for (let i = 0; i < heads.length; i++) {
      const y = heads[i].y;
      const segText = String(text).slice(heads[i].index, i + 1 < heads.length ? heads[i + 1].index : undefined);
      const s = heads[i].s;
      if (!wantedYears.includes(y) || !wantedSems.includes(s)) continue;
      const key = `${y} Year ${s} Semester`;
      const rows = parseCourseRows(segText);
      if (!rows.length) continue;
      if (!groups.has(key)) groups.set(key, []);
      for (const r of rows) {
        if (!groups.get(key).some((x) => x.code === r.code && x.name === r.name)) groups.get(key).push(r);
      }
    }
  }
  if (!groups.size) return null;
  const scope = [filters.branch, allYears ? "all years" : "", filters.regulation].filter(Boolean).join(" ");
  let reply = `Subjects for ${scope} (from the official syllabus document):`;
  let total = 0;
  for (const [heading, rows] of groups) {
    if (total >= 28) break;
    const showRows = rows.slice(0, Math.max(0, 28 - total));
    if (!showRows.length) continue;
    if (groups.size > 1 || allYears) reply += `\n${heading}:`;
    reply += `\n${showRows.map((r) => `• ${r.name} (${r.code})`).join("\n")}`;
    total += showRows.length;
  }
  reply += `\n\nOpen the official syllabus document below for units, credits and the complete list.`;
  return reply;
}

/**
 * Syllabus / subject-list intent ("CSE 1st year syllabus", "CSD 2-1 subjects",
 * "4th year ECE subjects"). Data-driven: clarifies ONE missing dimension at
 * a time (branch -> year/semester -> regulation) with options derived from
 * the indexed catalogue/KB cards, otherwise grounds the answer in the
 * matching syllabus cards for exactly that branch/year/semester/regulation.
 */
async function handleSyllabusIntent(text, prevText) {
  const isSyllabusWord = /\b(syllabus|syllabi|curriculum)\b/i.test(text);
  const filters = extractQpFilters(text, prevText);
  // "all 4 years CSE syllabus" / "complete syllabus": the student explicitly
  // wants every year, so year/semester (and regulation) must NOT be asked.
  const allYearsRequested =
    /\ball\s+(?:the\s+)?(?:4\s+)?years?\b|\bcomplete\s+(?:4\s+)?years?\b|\bfull\s+syllabus\b|\b4\s*years?\s+(?:complete|full|all)\b|\banni\s+years?\b/i.test(text);
  // An explicit paper request owns the turn even when it also says
  // "subjects" ("CSD 2-1 all subjects question papers" is a broad paper
  // listing, not a subject-list request). Without the word "syllabus",
  // defer entirely to the question-paper pathway.
  const isPaperAsk = /\b(?:question\s*)?papers?\b|\bprevious\s+papers?\b|\bold\s+papers?\b/i.test(text);
  if (!isSyllabusWord && isPaperAsk) return null;
  const subjectsIntent =
    /\bsubjects?\b/i.test(text) &&
    (filters.branch || filters.studentYear || filters.semester || /[1-4]\s*-\s*[12]/.test(text) ||
      /\b(naa|my|mee|your)\s+branch\b/i.test(text + " " + (prevText || "")));
  const unitsIntent = /\bunits?\b/i.test(text);
  if (!isSyllabusWord && !subjectsIntent && !unitsIntent) return null;

  const ysDigit =
    filters.studentYear && filters.semester
      ? `${{ I: "1", II: "2", III: "3", IV: "4" }[filters.studentYear] || "1"}-${{ I: "1", II: "2" }[filters.semester] || "1"}`
      : filters.studentYear
        ? `${filters.studentYear} year`
        : filters.semester
          ? `${filters.semester} semester`
          : "";

  // Subject-units intent ("DBMS units", "operating systems unit topics"):
  // ground in the detailed syllabus pages (subject heading + UNIT-I...),
  // which are now indexed per page. Falls through when no unit table for
  // that subject is indexed, instead of guessing.
  if (unitsIntent) {
    const rawSubject = String(filters.subject || "")
      .replace(/\bunits?\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    const PHRASES = {
      dbms: "database management systems",
      mfcs: "mathematical foundation in computer science",
      os: "operating systems",
      cn: "computer networks",
      daa: "design and analysis of algorithms",
      coa: "computer organization and architecture",
      co: "computer organization",
      se: "software engineering",
      cd: "compiler design",
      toc: "theory of computation",
      flat: "formal languages and automata theory",
      oop: "object oriented programming",
    };
    const phrase = (PHRASES[rawSubject.toLowerCase()] || rawSubject).toLowerCase();
    const phraseToks = phrase.split(/\s+/).filter((w) => w.length > 2);
    if (rawSubject && phraseToks.length) {
      try {
        const docsAll = await KB.loadDocs();
        const allChunks = (docsAll && docsAll.chunks) || [];
        const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const proxRe = new RegExp(`${esc}[\\s\\S]{0,1800}?UNIT\\s*[-–—]?\\s*(?:I{1,3}|IV|V)\\b`, "i");
        const codeRe = new RegExp(`${esc}[\\s\\S]{0,500}?subject code`, "i");
        const branchTok = filters.branch ? String(filters.branch).toLowerCase() : "";
        let best = null;
        for (const ch of allChunks) {
          if (ch.section !== "syllabus") continue;
          const txt = String(ch.text || "");
          const low = txt.toLowerCase();
          if (!phraseToks.some((t) => low.includes(t))) continue;
          const unitHeads = [...txt.matchAll(/UNIT\s*[-–—]?\s*(?:I{1,3}|IV|V)\b/gi)].length;
          if (unitHeads < 2) continue;
          const prox = proxRe.test(txt) || codeRe.test(txt);
          if (!prox) continue;
          let score = unitHeads + 5;
          if (codeRe.test(txt)) score += 3;
          const titleUrl = `${ch.title || ""} ${ch.url || ""}`.toLowerCase();
          if (branchTok && titleUrl.includes(branchTok)) score += 3;
          const regM = titleUrl.match(/ar[-_ ]?(\d{2})/i);
          if (regM) score += parseInt(regM[1], 10) / 100;
          if (!best || score > best.score) best = { ch, score };
        }
        if (best) {
          // Units may continue on the next page of the same document.
          const sameDoc = allChunks
            .filter((c) => c.docId === best.ch.docId && c.page)
            .sort((a, b) => a.page - b.page);
          let combined = String(best.ch.text || "");
          if (sameDoc.length && best.ch.page) {
            for (const c of sameDoc) {
              if (c.page > best.ch.page && c.page <= best.ch.page + 2) combined += `\n${c.text}`;
            }
          }
          let flat = combined.replace(/\s+/g, " ");
          // Stop at the next subject's heading ("... Subject Code:") so the
          // following subject's units are never attributed to this subject.
          const nextSubject = flat.slice(500).search(/\b[A-Z][A-Za-z&() ]{5,70}\s+Subject Code:/);
          if (nextSubject > 0) flat = flat.slice(0, 500 + nextSubject);
          // IV must be tried before I{1,3}, or "UNIT-IV" parses as "UNIT-I".
          const unitRe = /UNIT\s*[-–—]?\s*(IV|I{1,3}|V)\s*[:\-]?\s*/gi;
          const heads = [...flat.matchAll(unitRe)];
          const units = [];
          for (let i = 0; i < heads.length && units.length < 6; i++) {
            const start = heads[i].index + heads[i][0].length;
            let end = i + 1 < heads.length ? heads[i + 1].index : flat.length;
            const seg = flat.slice(start, end);
            const cut = seg.search(/\b(Text Books?|Reference Books?|Course Outcomes)\b|\bL T P C\b|\bAR\s*[-–]\s*\d{2}\s+Aditya Institute/i);
            const body = (cut > 0 ? seg.slice(0, cut) : seg).trim();
            if (body.length < 15) continue;
            units.push(`UNIT-${heads[i][1]}: ${body.slice(0, 320)}`);
          }
          if (units.length >= 2) {
            const subjectLabel = phrase.replace(/\b\w/g, (c) => c.toUpperCase());
            return {
              extraContext:
                `SUBJECT UNITS LOOKUP (${subjectLabel}):\n${units.join("\n")}\n` +
                "Answer with these unit headings/topics only, from the official syllabus document. Do not invent units.",
              sources: [{ title: best.ch.title || "Syllabus document", url: best.ch.url }],
              directReply:
                `Units for ${subjectLabel} (from the official syllabus document${best.ch.page ? `, page ${best.ch.page}` : ""}):\n${units.join("\n")}\n\n` +
                "Open the syllabus document below for the complete unit contents, course outcomes and reference books. Tell me your branch/regulation if you need the units for a specific regulation.",
            };
          }
        }
      } catch (_) {}
    }
  }

  if (!filters.branch) {
    const counts = new Map();
    try {
      const cat = loadCatalogue();
      for (const p of (cat && cat.papers) || []) {
        const b = String(p.branch || "").trim().toUpperCase();
        if (!b || b === "UNKNOWN" || b === "ALL" || b.includes("/")) continue;
        counts.set(b, (counts.get(b) || 0) + 1);
      }
    } catch (_) {}
    let branches = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([b]) => b);
    if (!branches.length) branches = ["CSE", "ECE", "EEE", "MECH", "CIVIL", "CSD"];
    return {
      clarify: {
        question: "Which branch's syllabus do you need?",
        buttons: branches.map((b) => ({
          label: b,
          value: syllabusValue([b, ysDigit, filters.regulation, allYearsRequested ? "all years" : "", "syllabus"]),
        })),
      },
    };
  }

  if (!filters.studentYear && !filters.semester && !allYearsRequested) {
    const ysOptions = ["1-1", "1-2", "2-1", "2-2", "3-1", "3-2", "4-1", "4-2"];
    return {
      clarify: {
        question: `Which year/semester for ${filters.branch}?`,
        buttons: ysOptions.map((ys) => ({
          label: ys,
          value: syllabusValue([filters.branch, ys, filters.regulation, "syllabus"]),
        })),
      },
    };
  }

  // Regulation options come from the indexed catalogue for this exact
  // branch + year/semester (newest first), not from incidental card text.
  // An explicit all-years request covers every regulation's documents, so
  // do not block it with a regulation question either. When the student
  // gave branch + year/semester but no regulation, answer with the NEWEST
  // regulation's list and state the assumption explicitly (instead of
  // blocking on an extra question); they can ask for another regulation.
  let assumedRegulation = "";
  if (!filters.regulation && !allYearsRequested) {
    const regCounts = new Map();
    try {
      const cat = loadCatalogue();
      for (const p of (cat && cat.papers) || []) {
        const branches = String(p.branch || "")
          .toUpperCase()
          .split("/")
          .map((s) => s.trim());
        if (!branches.includes(filters.branch)) continue;
        if (filters.studentYear && String(p.studentYear || "") !== filters.studentYear) continue;
        if (filters.semester && String(p.semester || "") !== filters.semester) continue;
        const reg = String(p.regulation || "").toUpperCase();
        if (!/^AR\d+$/.test(reg)) continue;
        regCounts.set(reg, (regCounts.get(reg) || 0) + 1);
      }
    } catch (_) {}
    const regs = [...regCounts.keys()].sort(
      (a, b) => parseInt(b.slice(2), 10) - parseInt(a.slice(2), 10),
    );
    if (regs.length >= 2) {
      assumedRegulation = regs[0];
      filters.regulation = regs[0];
    }
  }

  const searchCardsSafe = async (q) => {
    try {
      const r = await KB.searchCards(T.normalizeQuery(q), { k: 6, raw: q });
      return Array.isArray(r) ? r : [];
    } catch (_) {
      return [];
    }
  };
  const cardOf = (r) => (r && r.card ? r.card : r || {});
  const cardBody = (c) => String(c.text || c.body || c.summary || "").replace(/\s+/g, " ").trim();
  const cardTitle = (c) => c.title || c.url || "document";

  let cards = await searchCardsSafe(
    syllabusValue([filters.branch, "syllabus", filters.studentYear, filters.semester]),
  );
  const regs = new Set();
  for (const r of cards) {
    const c = cardOf(r);
    const compact = `${cardTitle(c)} ${c.url || ""} ${cardBody(c).slice(0, 500)}`
      .toLowerCase()
      .replace(/[-_ ]/g, "");
    for (const m of compact.matchAll(/ar(\d{2})/g)) regs.add(`AR${m[1]}`);
  }
  if (!filters.regulation && !allYearsRequested && regs.size >= 2) {
    return {
      clarify: {
        question: `Which regulation for ${filters.branch}${ysDigit ? ` ${ysDigit}` : ""}?`,
        buttons: [...regs]
          .sort()
          .reverse()
          .slice(0, 4)
          .map((reg) => ({
            label: reg,
            value: syllabusValue([filters.branch, ysDigit, reg, "syllabus"]),
          })),
      },
    };
  }

  const q = syllabusValue([filters.branch, filters.regulation, "syllabus", filters.studentYear, filters.semester]);
  const targeted = await searchCardsSafe(q);
  if (targeted.length) cards = targeted;
  const cardCtx = cards
    .slice(0, 4)
    .map((r) => {
      const c = cardOf(r);
      return `- ${cardTitle(c)} (${c.url || ""}): ${cardBody(c).slice(0, 900)}`;
    })
    .filter((l) => l.length > 40)
    .join("\n");
  // PDF doc chunks carry the actual course-structure tables (card snippets
  // are only document headers), so ground the answer in those chunks.
  let docCtx = "";
  const docSources = [];
  try {
    const hits = await KB.searchDocs(T.normalizeQuery(q), { k: 6, maxPerDoc: 2, force: true });
    docCtx = (Array.isArray(hits) ? hits : [])
      .map((h) => {
        const ch = (h && h.chunk) || {};
        if (ch.title && ch.url) docSources.push({ title: ch.title, url: ch.url });
        return `- ${ch.title || "document"} (${ch.url || ""}): ${String(ch.text || "")
          .replace(/\s+/g, " ")
          .slice(0, 1800)}`;
      })
      .filter((l) => l.length > 80)
      .join("\n");
  } catch (_) {}
  const directSources = [];
  // Direct scan: chunks from syllabus docs whose title names this branch
  // (and regulation), scored by year/semester markers + subject-code rows.
  // The window around the matching heading carries the semester table.
  let directCtx = "";
  let directReply = "";
  try {
    const branchTitleTokens = {
      CSE: ["cse"],
      CSD: ["csd"],
      CSC: ["csc"],
      CSM: ["csm"],
      AIML: ["aiml"],
      ECE: ["ece"],
      EEE: ["eee"],
      MECH: ["mech", "mechanical"],
      CIVIL: ["civil", "ce"],
      IT: ["it"],
    }[filters.branch] || [String(filters.branch).toLowerCase()];
    const regToken = filters.regulation ? String(filters.regulation).toLowerCase() : "";
    const yearNum = { I: "1", II: "2", III: "3", IV: "4" }[filters.studentYear] || "";
    const semNum = { I: "1", II: "2" }[filters.semester] || "";
    const yearRe = yearNum
      ? new RegExp(`(${yearNum}(?:st|nd|rd|th)?\\s*(?:b\\.?\\s*tech|year)|${filters.studentYear}\\s*(?:b\\.?\\s*tech|year))`, "i")
      : null;
    const semRe = semNum
      ? new RegExp(
          `(${semNum}(?:st|nd|rd|th)?\\s*sem|${filters.semester}\\s*sem|sem(?:ester)?\\s*[-–]?\\s*${filters.semester}\\b|${semNum === "1" ? "first" : "second"}\\s+sem)`,
          "i",
        )
      : null;
    const docs = await KB.loadDocs();
    const scored = [];
    for (const ch of (docs && docs.chunks) || []) {
      const titleCompact = String(ch.title || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const titleTokens = String(ch.title || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      if (!branchTitleTokens.some((t) => titleTokens.includes(t))) continue;
      if (regToken && !titleCompact.includes(regToken)) continue;
      // Exam notifications/timetables are not syllabus documents: their
      // subject-code lists must never be parsed as a course structure.
      if (/notification|timetable|time\s*table/i.test(String(ch.title || ""))) continue;
      const text = String(ch.text || "").replace(/\s+/g, " ");
      if (text.length < 120) continue;
      let score = 0;
      if (/course\s*structure|program\s*structure/i.test(text)) score += 1;
      const codeHits = text.match(/\b\d{2}[A-Z]{2,4}\d{3,4}[A-Z]?\b/g) || [];
      if (codeHits.length) score += 2;
      // A structure table lists many course codes with titles; subject-detail
      // pages mention one code. Prefer the table so the deterministic
      // subject list is built from verbatim course rows.
      if (codeHits.length >= 5) score += 3;
      if (/subject\s*code\s+title/i.test(text)) score += 2;
      const ym = yearRe ? text.match(yearRe) : null;
      const sm = semRe ? text.match(semRe) : null;
      if (ym) score += 3;
      if (sm) score += 2;
      if (!score) continue;
      // Prefer a year heading whose following window names the semester.
      let anchor = -1;
      if (yearRe) {
        const all = [...text.matchAll(new RegExp(yearRe.source, "gi"))];
        for (const m of all) {
          if (!semRe || new RegExp(semRe.source, "i").test(text.slice(m.index, m.index + 900))) {
            anchor = m.index;
            break;
          }
        }
        if (anchor < 0 && all.length) anchor = all[0].index;
      }
      if (anchor < 0) anchor = sm ? sm.index : text.search(/\b\d{2}[A-Z]{2,4}\d{3,4}[A-Z]?\b/);
      scored.push({ ch, text, score, anchor: Math.max(0, anchor) });
    }
    scored.sort((a, b) => b.score - a.score);
    for (const { ch } of scored.slice(0, 3)) {
      if (ch.title && ch.url) directSources.push({ title: ch.title, url: ch.url });
    }
    directCtx = scored
      .slice(0, 3)
      .map(
        ({ ch, text, anchor }) =>
          `- ${ch.title || "document"} (${ch.url || ""}): ${text.slice(
            Math.max(0, anchor - 250),
            anchor + 1600,
          )}`,
      )
      .join("\n");
    // Deterministic subject list (verbatim course rows) for the no-LLM
    // fallback path; the LLM path still answers from extraContext.
    try {
      directReply =
        buildSyllabusDirectReply(
          scored.slice(0, 3).map(({ text, anchor }) => ({ text: text.slice(Math.max(0, anchor - 250), anchor + 6000) })),
          filters,
          allYearsRequested,
        ) || "";
    } catch (_) {}
  } catch (_) {}
  // Programme-dimension branches (MBA/MCA/BBA/BCA/M.Tech) whose detailed
  // semester subject table is not indexed yet (e.g. MCA: only the AR26
  // regulations document is indexed): answer honestly with the official
  // syllabus/regulations document instead of grounding on timetable or
  // notification chunks that generic search happens to return.
  if (!directCtx && filters.programme && filters.programme !== "B.Tech") {
    const scopeFb = [filters.branch, ysDigit, filters.regulation].filter(Boolean).join(" ");
    const branchTok = String(filters.branch || "").toLowerCase();
    const pool = [
      ...docSources,
      ...cards.map((r) => cardOf(r)).filter((c) => c.title && c.url),
    ];
    const docHit = pool.find((s) => {
      const hay = `${s.title || ""} ${s.url || ""}`.toLowerCase();
      return (
        hay.includes(branchTok) &&
        /syllabus|regulation|autonomous/i.test(hay) &&
        !/timetable|time\s*table|notification/i.test(hay)
      );
    });
    if (docHit) {
      return {
        extraContext:
          `SYLLABUS LOOKUP (${scopeFb}): the detailed semester subject table for this programme is not indexed in the chatbot knowledge base yet. ` +
          `The official syllabus/regulations document is: ${docHit.title} (${docHit.url}). ` +
          "Say exactly that, share the link, and do not list subjects from memory or from timetables/notifications.",
        sources: [{ title: docHit.title, url: docHit.url }],
        directReply:
          `The detailed ${scopeFb} subject list is in the official syllabus document below (${docHit.title}). ` +
          "It is not indexed in the chatbot yet, so I cannot list the subjects reliably here — please open the document for the complete semester-wise list.",
      };
    }
    return null;
  }
  const ctx = [directCtx, docCtx, cardCtx].filter(Boolean).join("\n");
  if (!ctx) return null;
  // Sources shown in the UI: prefer the branch/regulation syllabus docs
  // found by the direct scan; fall back to doc hits, then top cards.
  const seenSrc = new Set();
  const syllabusSources = [];
  const srcPool = directSources.length ? directSources : docSources;
  for (const s of srcPool) {
    if (seenSrc.has(s.url)) continue;
    seenSrc.add(s.url);
    syllabusSources.push(s);
    if (syllabusSources.length >= 3) break;
  }
  if (!syllabusSources.length) {
    for (const r of cards.slice(0, 3)) {
      const c = cardOf(r);
      if (c.url && !seenSrc.has(c.url)) {
        seenSrc.add(c.url);
        syllabusSources.push({ title: cardTitle(c), url: c.url });
      }
    }
  }
  const scope = [filters.branch, ysDigit, filters.regulation].filter(Boolean).join(" ");
  const assumeNote = assumedRegulation
    ? `\n\nNote: you did not specify a regulation, so this shows the ${assumedRegulation} subjects (the latest regulation available for this semester). If you are under a different regulation, ask for it by number (e.g. "${filters.branch} ${ysDigit} AR20 syllabus").`
    : "";
  return {
    extraContext:
      `SYLLABUS LOOKUP (${scope}):\n${ctx}\n` +
      (allYearsRequested
        ? "Instructions: the student asked for ALL years. List subjects year-wise and semester-wise for exactly this branch from the syllabus text above, including each subject's course code in parentheses, and clearly note any year/semester whose table is not present in the text (do not invent it)."
        : "Instructions: list the subjects for exactly this branch/year/semester" +
          (filters.regulation ? " and regulation" : "") +
          " from the syllabus text above, including each subject's course code from the table in parentheses. Keep to that semester only; do not mix other years or regulations. ") +
      (assumedRegulation
        ? `The student did not name a regulation; the ${assumedRegulation} list is shown. State this assumption in one short sentence at the start (e.g. "Showing the latest regulation (${assumedRegulation}) subjects:"). `
        : "") +
      "If the text does not contain that semester's subject table, say the detailed list is in the official syllabus document and share its link.",
    sources: syllabusSources,
    directReply: directReply ? directReply + assumeNote : null,
  };
}

// Exported for local/unit verification of the syllabus grounding path.
exports._handleSyllabusIntent = handleSyllabusIntent;

exports.handler = async (event) => {
  const cors = getAllowedCorsHeaders(event);
  if (!cors.allowed) return json(403, { error: "Origin not allowed" }, cors.headers);
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: cors.headers, body: "" };
  if (event.httpMethod !== "POST") return json(405, { error: "Use POST" }, cors.headers);

  const questionId = (() => {
    try {
      return crypto.randomUUID();
    } catch (_) {
      return `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    }
  })();

  const ip = getClientIp(event);
  const rl = checkRateLimit(ip);
  if (!rl.allowed) {
    return json(429, { ...friendlyRateLimit(rl.retrySec), meta: { questionId } }, cors.headers, {
      "Retry-After": String(rl.retrySec),
    });
  }

  const ctype = (event.headers && (event.headers["content-type"] || event.headers["Content-Type"])) || "";
  if (ctype && !ctype.toLowerCase().includes("application/json")) {
    return json(415, { error: "Content-Type must be application/json" }, cors.headers);
  }

  const rawBodyLen = typeof event.body === "string" ? event.body.length : 0;
  if (rawBodyLen > MAX_PHOTO_BODY_BYTES) return json(413, { error: "Request body too large" }, cors.headers);

  let payload;
  try {
    payload = JSON.parse(event.body || "{}");
  } catch (_) {
    return json(400, { error: "Invalid JSON body" }, cors.headers);
  }

  const hasPhotoUpload = Boolean(payload && typeof payload.imageBase64 === "string" && payload.imageBase64.length > 0);
  if (!hasPhotoUpload && rawBodyLen > MAX_BODY_BYTES) return json(413, { error: "Request body too large" }, cors.headers);

  if (!payload || typeof payload !== "object" || !Array.isArray(payload.messages)) {
    return json(400, { error: "Body must include a messages array" }, cors.headers);
  }

  const messages = payload.messages
    .filter((m) => m && typeof m.content === "string" && (m.role === "user" || m.role === "assistant"))
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, MAX_INPUT_CHARS) }))
    .filter((m) => m.content.length > 0)
    .slice(-MAX_HISTORY);

  // Optional structured selection metadata from the widget. Older clients
  // simply omit it (plain strings remain valid), in which case the turn
  // analyzer falls back to text heuristics.
  let selection = null;
  try {
    selection = C.cleanSelection(payload.selection || payload.selectedSuggestion || payload.suggestion || null);
  } catch (_) {
    selection = null;
  }
  const turn = C.analyzeTurn({ messages, selection });
  const turnQuery = turn.queryText || lastRequestText(messages);

  const last = messages[messages.length - 1];
  if (!last || last.role !== "user") {
    return json(400, { error: "Last message must be a non-empty user message" }, cors.headers);
  }
  const prevUser = [...messages].reverse().filter((m) => m.role === "user")[1];

  try {
    // The KB core (cards/index/entities snapshots) is loaded lazily: pure
    // question-paper listings are answered from Postgres/the bundled
    // catalogue and must not pay a cold KB load before they can respond.
    // Paths that need the KB (syllabus grounding, the full pipeline) warm
    // it explicitly below; KB search helpers also self-load as a backstop.
    let kbWarmed = false;
    const warmKb = async () => {
      if (!kbWarmed) {
        await KB.warm();
        kbWarmed = true;
      }
    };

    let result;
    if (hasPhotoUpload) {
      result = await handlePhoto(payload, messages, last, prevUser);
    } else {
      let extraContext = "";
      let papers = [];
      let paperTotals = null;
      let filters = null;
      let clarifyOverride = null;
      let syllabusSources = null;
      let syllabusDirectReply = null;
      // Question papers / syllabi / generic timetables: DB papers when
      // configured, otherwise catalog-metadata documents + archive links
      // (shared helper, also used by the independent evaluator).
      const prevContent = prevUser ? prevUser.content : "";
      // Effective context for this turn: structured selection metadata (plus
      // the standalone/follow-up analyzer) decides whether the previous user
      // turn is carried forward. A new-topic selection/query NEVER inherits
      // pending clarification filters or the old branch/programme context.
      const turnPrev = turn.turnKind === "new-topic" ? "" : prevContent;
      // Clarification preflight: a broad paper ask that still lacks branch
      // ("papers", "2-1 sem old questions") is answered from catalogue
      // counts alone. Searching papers first would fetch and hydrate a
      // broad result set whose papers are then discarded behind the
      // clarification — a pure latency cost on the slowest path.
      let preflightClarify = null;
      try {
        preflightClarify = buildQpClarificationIfNeeded(turnQuery, turnPrev);
      } catch (_) {}
      const examCtx = preflightClarify
        ? { extraContext: "", papers: [], filters: extractQpFilters(turnQuery, turnPrev) }
        : await buildExamContext(turnQuery, turnPrev);
      if (examCtx.extraContext) {
        extraContext = examCtx.extraContext;
        papers = examCtx.papers || [];
        filters = examCtx.filters;
        paperTotals = { total: examCtx.totalUnique, hasMore: examCtx.hasMore, counts: examCtx.counts };
      }

      // Broad question-paper requests (no subject/branch/year-semester yet):
      // ask ONE clarification with branch options counted from the catalogue.
      if (examCtx.filters) {
        try {
          clarifyOverride = preflightClarify || buildQpClarification(turnQuery, turnPrev, examCtx);
        } catch (_) {}
      }

      // "What is the subject code for X?" -> catalogue code groups.
      // Pure code questions (no "paper" word) get a direct deterministic
      // answer from the indexed catalogue, so it stays correct even when
      // the LLM is unavailable; paper requests keep the papers context.
      let subjectCodeDirect = null;
      if (!clarifyOverride) {
        try {
          const cc = await buildSubjectCodeContext(turnQuery, turnPrev);
          if (cc && cc.extraContext && !extraContext) extraContext = cc.extraContext;
          const isCodeQuestion =
            /\b(subject\s*code|codes?)\b/i.test(turnQuery) && !/\bpapers?\b/i.test(turnQuery);
          if (cc && (cc.lines || cc.notFound) && isCodeQuestion && !papers.length) {
            subjectCodeDirect = cc;
          }
        } catch (_) {}
      }

      // Syllabus / subject-list requests: clarify genuinely missing
      // dimensions one at a time, else ground in matching syllabus cards.
      const syllabusLikely =
        /\b(syllabus|syllabi|curriculum)\b/i.test(turnQuery) ||
        (/\b(subjects?|units?)\b/i.test(turnQuery) && !/\b(?:question\s*)?papers?\b/i.test(turnQuery));
      if (!clarifyOverride) {
        if (syllabusLikely) await warmKb();
        try {
          const syl = await handleSyllabusIntent(turnQuery, turnPrev);
          if (syl) {
            if (syl.clarify) clarifyOverride = syl.clarify;
            else if (syl.extraContext) {
              extraContext = (extraContext ? extraContext + "\n\n" : "") + syl.extraContext;
              if (Array.isArray(syl.sources) && syl.sources.length) syllabusSources = syl.sources;
              if (syl.directReply) syllabusDirectReply = syl.directReply;
            }
          }
        } catch (_) {}
      }

      // Quick-links intent matched the site's portal/quick-link pages:
      // source them from the static catalogue when no Postgres is configured.
      if ((hasDatabase() || hasStaticCatalogue()) && /\b(portal|opac|library|anti-?ragging|grievance|career|verif|alumni|aicte|fee\s*payment|quick\s*link)\b/i.test(turnQuery)) {
        try {
          const qlinks = await searchQuickLinks("");
          if (qlinks.length) {
            extraContext +=
              (extraContext ? "\n\n" : "") +
              "VERIFIED QUICK LINKS:\n" +
              qlinks.slice(0, 25).map((l) => `- ${l.label}: ${l.destination_url}${l.requires_auth ? " (login required)" : ""}`).join("\n");
          }
        } catch (_) {}
      }

      if (clarifyOverride) {
        result = {
          reply: clarifyOverride.question,
          sources: [],
          suggestions: [],
          clarify: clarifyOverride,
          confidence: 0.6,
          lowConfidence: false,
          answerMode: "clarify",
          meta: {},
        };
      } else if (subjectCodeDirect) {
        result = subjectCodeDirect.notFound
          ? {
              reply: `I couldn't find a subject code for "${subjectCodeDirect.subject}" in the indexed question-paper archive yet. Try the full subject name, or tell me your branch and regulation.`,
              sources: [],
              suggestions: [],
              clarify: null,
              confidence: 0.5,
              lowConfidence: true,
              answerMode: "subject-code",
              meta: { subject: subjectCodeDirect.subject },
            }
          : {
              reply:
                `Subject code for ${subjectCodeDirect.subject}:\n` +
                subjectCodeDirect.lines.map((l) => `• ${l}`).join("\n") +
                "\n\nCodes can differ by branch and regulation — tell me yours if you need one specific code.",
              sources: [],
              suggestions: [`${subjectCodeDirect.subject} question papers`],
              clarify: null,
              confidence: 0.9,
              lowConfidence: false,
              answerMode: "subject-code",
              meta: { subject: subjectCodeDirect.subject },
            };
      } else if (
        syllabusDirectReply &&
        !/\b(?:question\s*)?papers?\b/i.test(turnQuery) &&
        T.normalizeQuery(turnQuery).language === "en"
      ) {
        // English syllabus/subject-list asks with a verified deterministic
        // reply (verbatim course rows parsed from the official syllabus
        // document) answer directly: routing them through the LLM first
        // burned the full LLM budget on the slowest cases (observed live:
        // 18s for "all 4 years CSE syllabus") before falling back to this
        // exact reply. Telugu/Tanglish asks keep the LLM path so the
        // answer can be rendered in the student's language, with this
        // reply as the grounded fallback. Compound paper+syllabus asks
        // keep the pipeline so neither half is dropped.
        const sylBranch = filters && filters.branch ? String(filters.branch).toUpperCase() : "";
        result = {
          reply: syllabusDirectReply,
          sources: syllabusSources || [],
          suggestions: sylBranch
            ? [`Who is the HOD of ${sylBranch}?`, `${sylBranch} faculty`, `${sylBranch} question papers`]
            : [],
          clarify: null,
          confidence: 0.8,
          lowConfidence: false,
          answerMode: "syllabus-direct",
          meta: {},
        };
      } else if (
        papers.length &&
        papers[0].matchType !== "catalog" &&
        !syllabusDirectReply &&
        !syllabusSources &&
        isPurePaperListing(turnQuery, turnPrev)
      ) {
        // Deterministic verified listing — no LLM call (see isPurePaperListing).
        result = {
          reply: buildPapersReply(papers, filters || {}, paperTotals),
          sources: paperSources(papers),
          suggestions: paperFollowUps(filters || {}),
          clarify: null,
          confidence: 0.85,
          lowConfidence: false,
          answerMode: "papers-direct",
          meta: {},
        };
      } else {
        await warmKb();
        result = await pipelineAnswer({ messages, extraContext, selection });
      }

      // Bare page/PDF follow-ups with no prior paper in this conversation
      // ("show page 2" as the first message) have nothing to act on: say so
      // and offer real paper searches instead of returning an unrelated page.
      const barePaperFollowUp =
        /^\s*(?:show|open|inka|inkoka|next\s+)?\s*(?:page\s*\d+|\d+\s*(?:st|nd|rd|th)?\s*page|download\s+pdf|pdf\s+download|download\s+chey|pdf\s+ivvu)\b/i.test(turn.text || "") ||
        /^\s*(?:show|open|chupinchu|inka)[\s\S]{0,24}\bpage\s*\d+\b/i.test(turn.text || "");
      const prevIsPaperAsk = turnPrev && (isQuestionPaperQuery(turnPrev) || /\bpapers?\b/i.test(turnPrev));
      if (barePaperFollowUp && !papers.length && !prevIsPaperAsk && !clarifyOverride && !subjectCodeDirect) {
        result = {
          reply:
            "I don't have a question paper selected yet in this conversation. Ask for a paper first (for example: “MFCS papers” or “CSD 2-1 DBMS papers”), and then you can say “show page 2” or “download PDF” to open that paper.",
          sources: [],
          suggestions: ["MFCS papers", "DBMS question papers", "2024 old papers"],
          clarify: null,
          confidence: 0.4,
          lowConfidence: true,
          answerMode: "no-paper-context",
          meta: {},
        };
      }

      // Syllabus answers cite the exact branch/regulation documents used
      // for grounding, not unrelated top-ranked search hits.
      if (syllabusSources && syllabusSources.length && !clarifyOverride && !subjectCodeDirect) {
        result.sources = syllabusSources;
      }

      // Deterministic fallbacks when no LLM answer was produced: an
      // extractive reply for a syllabus/paper query is usually a document
      // header or an unrelated page, so replace it with the verbatim
      // subject list / verified paper listing instead. LLM answers
      // (answerMode "llm"/"entity*") are never overridden.
      const fallbackModes = ["extractive", "no-data", "error-fallback"];
      if (syllabusDirectReply && !clarifyOverride && !subjectCodeDirect && fallbackModes.includes(result.answerMode)) {
        result.reply = syllabusDirectReply;
        result.answerMode = "syllabus-direct";
        result.confidence = 0.8;
        result.lowConfidence = false;
        result.clarify = null;
      }
      if (papers.length && !clarifyOverride && !subjectCodeDirect && fallbackModes.includes(result.answerMode)) {
        result.reply = buildPapersReply(papers, filters || {}, paperTotals);
        result.answerMode = "papers-direct";
        result.sources = paperSources(papers);
        result.suggestions = paperFollowUps(filters || {});
        result.confidence = 0.85;
        result.lowConfidence = false;
        result.clarify = null;
      }

      // LLM answers that merely ask "which regulation/year/branch?" despite
      // grounded syllabus context (e.g. "all 4 years CSE syllabus") are
      // replaced with the deterministic subject list. Genuine clarify
      // overrides above already handled the missing-filter cases.
      if (
        syllabusDirectReply &&
        !clarifyOverride &&
        !subjectCodeDirect &&
        !fallbackModes.includes(result.answerMode) &&
        result.answerMode !== "syllabus-direct" &&
        (result.reply || "").length < 600 &&
        /\b(which|specify|choose|select|tell me|what)\b[\s\S]{0,50}?\b(regulation|year|branch|semester)\b/i.test(result.reply || "")
      ) {
        result.reply = syllabusDirectReply;
        result.answerMode = "syllabus-direct";
        result.confidence = 0.8;
        result.lowConfidence = false;
        result.clarify = null;
      }

      // Paper answers cite the papers themselves, not unrelated retrieval
      // hits that happen to share vocabulary (e.g. research-paper PDFs).
      if (
        papers.length &&
        !clarifyOverride &&
        !subjectCodeDirect &&
        !syllabusSources &&
        ["llm", "entity-llm"].includes(result.answerMode)
      ) {
        const paperSources3 = paperSources(papers);
        const currentUrls = new Set((result.sources || []).map((s) => s.url));
        if (paperSources3.length && !paperSources3.some((s) => currentUrls.has(s.url))) {
          result.sources = paperSources3;
        }
      }

      if (papers.length && !clarifyOverride && !subjectCodeDirect) {
        result.papers = papers;
        // Catalog-fallback hits are already listed by the LLM from the
        // metadata context; only append the "verified papers" listing for
        // real database hits to avoid mislabelling catalog documents.
        if (papers[0].matchType !== "catalog") {
          const listed = papers
            .slice(0, 4)
            .map((p) => `• ${p.subjectName}${p.subjectCode ? ` (${p.subjectCode})` : ""} — ${p.branch}, ${p.academicYear}, ${p.examType}`)
            .join("\n");
          if (!result.reply.includes(papers[0].subjectName)) {
            result.reply = `${result.reply}\n\nVerified question papers found (${papers.length} unique):\n${listed}`;
          }
        }
      }
    }

    if (!result.reply) {
      result.reply = `I could not answer that right now. Please try again or contact the college.\n\n${FALLBACK_CONTACT}`;
      result.answerMode = result.answerMode || "empty-fallback";
      result.lowConfidence = true;
    }

    return json(
      200,
      {
        reply: result.reply,
        sources: result.sources || [],
        suggestions: result.suggestions || [],
        clarify: result.clarify || null,
        confidence: Number(result.confidence || 0),
        lowConfidence: Boolean(result.lowConfidence),
        answerMode: result.answerMode || "unknown",
        meta: {
          questionId,
          ...(result.meta || {}),
          ...(selection
            ? {
                selection: {
                  kind: selection.kind || "new-topic",
                  intentId: selection.intentId || "",
                  context: selection.context || null,
                  targetCategory: selection.targetCategory || "",
                },
                turnKind: turn.turnKind,
              }
            : {}),
        },
        ...(result.papers ? { papers: result.papers } : {}),
        ...(result.extracted ? { extracted: result.extracted } : {}),
      },
      cors.headers
    );
  } catch (err) {
    console.error("Chat error:", String((err && err.message) || err).replace(/AQ\.[A-Za-z0-9_-]+/g, "[REDACTED]").slice(0, 300));
    // Never return a blank/error-only response: degrade to contact + suggestions.
    return json(
      200,
      {
        reply:
          "I hit a temporary problem answering that. Please try again in a moment, or contact AITAM directly.\n\n" +
          FALLBACK_CONTACT,
        sources: [],
        suggestions: S.list(
          ["What programmes does AITAM offer?", "What is the fee structure?", "Where is AITAM located?"],
          { kind: "new-topic", targetCategory: "general" },
          3
        ),
        clarify: null,
        confidence: 0.1,
        lowConfidence: true,
        answerMode: "error-fallback",
        meta: { questionId },
      },
      cors.headers
    );
  }
};
