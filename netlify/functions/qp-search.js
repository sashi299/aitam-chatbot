const { hasDatabase, query } = require("./lib/db");
const { extractQpFilters, searchQuestionPapers, hydratePapersWithSignedUrls, searchQuickLinks } = require("./lib/qp-search");
const { hasStaticCatalogue, searchStaticPhotoMatch } = require("./lib/static-catalogue");

const MAX_PHOTO_BODY = 6 * 1024 * 1024;

function corsHeaders(event) {
  const origin = (event.headers && (event.headers.origin || event.headers.Origin)) || "";
  const allowed =
    !origin ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
    /adityatekkali\.edu\.in$/i.test(origin) ||
    origin === "https://aitam-chatbot-tekkali.netlify.app";
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
  if (allowed && origin) headers["Access-Control-Allow-Origin"] = origin;
  return { allowed, headers };
}

function getApiKeys() {
  return [
    ...new Set(
      [...(process.env.GEMINI_API_KEYS || "").split(","), process.env.GEMINI_API_KEY || "", process.env.GEMINI_API_KEY_2 || ""]
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ];
}

async function extractPhotoMetadata(imageBase64, mimeType) {
  const keys = getApiKeys();
  if (!keys.length) throw new Error("Server missing GEMINI_API_KEY");
  const model = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
  const prompt =
    "Inspect this question-paper photo (even if cropped, rotated, or slightly blurry). " +
    "Do NOT invent unreadable text. Return strict JSON with keys:\n" +
    '  "confidence": number (0..1),\n' +
    '  "subjectCode": string or null,\n' +
    '  "subjectName": string or null,\n' +
    '  "branch": string or null,\n' +
    '  "regulation": string or null,\n' +
    '  "questionsSnippet": string of readable heading & first 2-4 questions';

  let lastErr;
  for (const key of keys) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({
            contents: [
              {
                role: "user",
                parts: [{ inlineData: { mimeType, data: imageBase64 } }, { text: prompt }],
              },
            ],
            generationConfig: { temperature: 0, maxOutputTokens: 900, thinkingConfig: { thinkingLevel: "minimal" } },
          }),
          signal: AbortSignal.timeout(12000),
        }
      );
      if (r.status === 429) continue;
      if (!r.ok) {
        lastErr = new Error(`Gemini Vision HTTP ${r.status}`);
        continue;
      }
      const data = await r.json();
      const raw = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
      const cleaned = raw.replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
      return JSON.parse(cleaned);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("Vision extraction failed");
}

exports.handler = async (event) => {
  const { allowed, headers } = corsHeaders(event);
  if (!allowed) return { statusCode: 403, headers, body: JSON.stringify({ error: "Origin not allowed" }) };
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers, body: "" };

  try {
    if (event.httpMethod === "GET") {
      const qs = event.queryStringParameters || {};
      if (qs.mode === "quicklinks") {
        const links = await searchQuickLinks(qs.category || "");
        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({
            configured: hasDatabase() || hasStaticCatalogue(),
            count: links.length,
            quickLinks: links,
          }),
        };
      }

      const nlFilters = qs.q ? extractQpFilters(qs.q) : {};
      const merged = {
        programme: qs.programme || nlFilters.programme || "",
        branch: qs.branch || nlFilters.branch || "",
        academicYear: qs.academicYear || nlFilters.academicYear || "",
        regulation: qs.regulation || nlFilters.regulation || "",
        studentYear: qs.studentYear || nlFilters.studentYear || "",
        semester: qs.semester || nlFilters.semester || "",
        examType: qs.examType || nlFilters.examType || "",
        subjectCode: qs.subjectCode || nlFilters.subjectCode || "",
        subject: qs.subject || nlFilters.subject || "",
      };
      const result = await searchQuestionPapers(merged, Number(qs.limit || 12));
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ filters: merged, ...result }),
      };
    }

    if (event.httpMethod === "POST") {
      if (typeof event.body === "string" && event.body.length > MAX_PHOTO_BODY) {
        return { statusCode: 413, headers, body: JSON.stringify({ error: "Image payload too large (max 4 MB)" }) };
      }
      const body = JSON.parse(event.body || "{}");
      if (!body.imageBase64) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "imageBase64 is required" }) };
      }
      const mimeType = /^image\/(png|jpeg|jpg|webp)$/i.test(body.mimeType || "") ? body.mimeType : "image/jpeg";
      const extracted = await extractPhotoMetadata(body.imageBase64, mimeType);
      if (!hasDatabase()) {
        const staticRes = searchStaticPhotoMatch(extracted, 6);
        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({
            configured: staticRes.configured,
            extracted,
            papers: staticRes.papers || [],
            note: staticRes.papers && staticRes.papers.length
              ? "Matched against the verified AITAM static catalogue."
              : "No matching archived question paper was found in the verified AITAM catalogue.",
          }),
        };
      }

      // Match by subject_code first, then FTS + trigram similarity on snippet/subjectName (never claiming match on 1 common word)
      const snippet = String(extracted.questionsSnippet || "").slice(0, 600);
      const code = extracted.subjectCode ? String(extracted.subjectCode).trim().toUpperCase() : null;
      const subj = extracted.subjectName ? String(extracted.subjectName).trim() : null;
      const rowsRes = await query(
        `
        select d.id, d.title, d.subject_name, d.subject_code, d.programme, d.branch,
               d.academic_year, d.regulation, d.student_year, d.semester, d.exam_type,
               d.exam_date, d.original_filename, d.source_url, d.source_page_url,
               d.r2_original_key, d.page_count, d.classification_status, d.ocr_confidence,
               (
                 (case when $1::text is not null and upper(d.subject_code) = $1::text then 2.0 else 0 end) +
                 ts_rank(d.search_vector, plainto_tsquery('english', coalesce($2, '') || ' ' || coalesce($3, ''))) +
                 greatest(similarity(coalesce(d.subject_name, ''), coalesce($2, '')), 0)
               ) as rank
        from public.documents d
        where d.is_deleted = false and d.is_duplicate = false and d.doc_kind = 'question_paper'
          and (
            ($1::text is not null and upper(d.subject_code) = $1::text)
            or d.search_vector @@ plainto_tsquery('english', coalesce($2, '') || ' ' || coalesce($3, ''))
            or ($2::text is not null and similarity(coalesce(d.subject_name, ''), $2::text) > 0.35)
          )
        order by rank desc, d.academic_year desc
        limit 6
        `,
        [code, subj, snippet]
      );

      // Require meaningful confidence or multi-signal overlap to avoid false exact-match claims
      const matched = await hydratePapersWithSignedUrls(rowsRes.rows, "photo_match");
      if (!matched.length) {
        const staticRes = searchStaticPhotoMatch(extracted, 6);
        if (staticRes.papers && staticRes.papers.length) {
          return {
            statusCode: 200,
            headers,
            body: JSON.stringify({ configured: true, extracted, papers: staticRes.papers, source: "static" }),
          };
        }
      }
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ configured: true, extracted, papers: matched }),
      };
    }

    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method not allowed" }) };
  } catch (err) {
    console.error("qp-search error:", err.message);
    return { statusCode: 500, headers, body: JSON.stringify({ error: "Search request failed" }) };
  }
};
