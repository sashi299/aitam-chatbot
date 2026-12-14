// Netlify Function: POST /.netlify/functions/chat
// Body: { messages: [{ role: "user" | "assistant", content: "..." }] }
// Returns: { reply, sources, suggestions, clarify, confidence, lowConfidence, answerMode, meta }

const crypto = require("crypto");
const { hasDatabase, query: dbQuery } = require("./lib/db");
const {
  isQuestionPaperQuery,
  extractQpFilters,
  searchQuestionPapers,
  hydratePapersWithSignedUrls,
  searchQuickLinks,
  buildExamContext,
} = require("./lib/qp-search");
const { hasStaticCatalogue, searchStaticPhotoMatch } = require("./lib/static-catalogue");
const KB = require("./lib/knowledge");
const { answer: pipelineAnswer } = require("./lib/pipeline");
const llm = require("./lib/llm");

const MAX_HISTORY = 8;
const MAX_INPUT_CHARS = 500;
const MAX_BODY_BYTES = 16384;
const MAX_PHOTO_BODY_BYTES = 6 * 1024 * 1024;

const RATE_LIMIT_MAX = Math.max(1, Number(process.env.RATE_LIMIT_MAX || 15));
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_HOURLY_MAX = Math.max(10, Number(process.env.RATE_LIMIT_HOURLY_MAX || 100));
const RATE_LIMIT_HOUR_MS = 60 * 60 * 1000;

const DEFAULT_ALLOWED_ORIGINS = [
  "https://aitam-chatbot-tekkali.netlify.app",
  "https://adityatekkali.edu.in",
  "https://www.adityatekkali.edu.in",
  "https://exams.adityatekkali.edu.in",
];
const EXTRA_ORIGINS = (process.env.ALLOWED_ORIGIN || "")
  .split(",")
  .map((s) => s.trim())
  .filter((s) => s && s !== "*");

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
    isLocal || DEFAULT_ALLOWED_ORIGINS.includes(origin) || EXTRA_ORIGINS.includes(origin);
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
  const xff = h["x-forwarded-for"] || h["X-Forwarded-For"] || "";
  return (
    h["x-nf-client-connection-ip"] ||
    (xff ? xff.split(",")[0].trim() : "") ||
    h["client-ip"] ||
    "local"
  );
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

function paperContext(papers, filters, exactCount, alternativeCount) {
  return (
    `VERIFIED QUESTION PAPERS IN DATABASE (filters=${JSON.stringify(filters)}, exact=${exactCount}, alternatives=${alternativeCount}):\n` +
    (papers.length
      ? papers
          .map(
            (p) =>
              `- [${String(p.matchType || "").toUpperCase()}] ${p.subjectName}${p.subjectCode ? ` (${p.subjectCode})` : ""} | Prog: ${p.programme} | Branch: ${p.branch} | Year/Sem: ${p.studentYear}-${p.semester} | Reg: ${p.regulation} | AY: ${p.academicYear} | Exam: ${p.examType} | Pages: ${p.pageCount} | Source: ${p.sourceUrl}`
          )
          .join("\n")
      : "(no matching original question paper found for those exact filters; say clearly that this exact paper is not indexed yet and do NOT invent questions or links)")
  );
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
        [code, subj, snip]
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

  const last = messages[messages.length - 1];
  if (!last || last.role !== "user") {
    return json(400, { error: "Last message must be a non-empty user message" }, cors.headers);
  }
  const prevUser = [...messages].reverse().filter((m) => m.role === "user")[1];

  try {
    // Warm knowledge core once; safe if KB is still missing (deterministic fallback).
    await KB.warm();

    let result;
    if (hasPhotoUpload) {
      result = await handlePhoto(payload, messages, last, prevUser);
    } else {
      let extraContext = "";
      let papers = [];
      let filters = null;
      // Question papers / syllabi / generic timetables: DB papers when
      // configured, otherwise catalog-metadata documents + archive links
      // (shared helper, also used by the independent evaluator).
      const examCtx = await buildExamContext(last.content, prevUser ? prevUser.content : "");
      if (examCtx.extraContext) {
        extraContext = examCtx.extraContext;
        papers = examCtx.papers || [];
        filters = examCtx.filters;
      }

      // Quick-links intent matched the site's portal/quick-link pages:
      // source them from the static catalogue when no Postgres is configured.
      if ((hasDatabase() || hasStaticCatalogue()) && /\b(portal|opac|library|anti-?ragging|grievance|career|verif|alumni|aicte|fee\s*payment|quick\s*link)\b/i.test(last.content)) {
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

      result = await pipelineAnswer({ messages, extraContext });

      if (papers.length) {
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
            result.reply = `${result.reply}\n\nVerified question papers found:\n${listed}`;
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
        meta: { questionId, ...(result.meta || {}) },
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
        suggestions: ["What programmes does AITAM offer?", "What is the fee structure?", "Where is AITAM located?"],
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
