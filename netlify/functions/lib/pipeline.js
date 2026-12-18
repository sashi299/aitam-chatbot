// Answer pipeline: normalize -> deterministic entity -> page retrieval ->
// optional LLM routing/answering -> extractive fallback. Never returns blank.

const crypto = require("crypto");
const T = require("./text");
const KB = require("./knowledge");
const llm = require("./llm");
const C = require("./conversation");
const S = require("./suggestions");

const CACHE = new Map();
const CACHE_TTL_MS = 15 * 60 * 1000;
const CACHE_MAX = 400;
const INFLIGHT = new Map();

function cacheGet(key) {
  const hit = CACHE.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > CACHE_TTL_MS) {
    CACHE.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  if (CACHE.size > CACHE_MAX) {
    const oldest = [...CACHE.entries()].sort((a, b) => a[1].ts - b[1].ts).slice(0, 80);
    for (const [k] of oldest) CACHE.delete(k);
  }
  CACHE.set(key, { ts: Date.now(), value });
}

function logTraffic(event) {
  try {
    const traffic = require("./traffic");
    if (traffic && typeof traffic.logEvent === "function") traffic.logEvent(event);
  } catch (_) {
    // Traffic logging is optional; never break the chat path.
  }
}

// Combine ONLY genuine follow-ups with the previous user turn. Standalone
// one-word/topic queries ("R&D", "departments", "MBA", "hostel", "fees") and
// structured new-topic selections replace the active intent; structured
// clarification answers and contextual follow-ups know exactly what they
// refer to (see conversation.js).
function combinedQuestion(messages, last, selection = null) {
  if (selection) return C.analyzeTurn({ messages, selection }).queryText;
  return C.analyzeTurn({ messages: messages || [] }).queryText;
}

function cacheKey(question, queryText, nq, messages, selection, extraContext) {
  const turn = C.analyzeTurn({ messages, selection });
  const fp = C.contextFingerprint({ messages, selection, extraContext });
  const raw = [nq.language, nq.normalized, question, turn.turnKind, fp].join("|");
  return crypto.createHash("sha1").update(raw).digest("hex");
}

function dedupeSources(sources, limit = 3) {
  const out = [];
  for (const s of sources || []) {
    if (!s || !s.url) continue;
    if (out.some((x) => x.url === s.url)) continue;
    out.push({
      id: s.id || "",
      url: s.url,
      title: s.title || s.url,
      section: s.section || "",
      summary: s.summary || "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

function resultSources(results, limit = 3) {
  return dedupeSources(
    results.map((r) => ({
      id: r.card.id,
      url: r.card.url,
      title: r.card.title,
      section: r.card.section,
      summary: r.card.summary,
    })),
    limit
  );
}

function pageById(pages, id) {
  return pages.get(id) || null;
}

function cleanBody(text, title) {
  let t = String(text || "").replace(/\s+/g, " ").trim();
  const ti = String(title || "").replace(/\s+/g, " ").trim();
  if (ti && t.toLowerCase().startsWith(ti.toLowerCase())) t = t.slice(ti.length).trim();
  t = t.replace(/^(Home\s+|Quick Links\s+|Aitam \| Tekkali\s+)+/i, "").trim();
  return t;
}

function extractiveAnswer(nq, results, pages) {
  const top = results[0];
  if (!top) return null;
  const card = top.card;
  const page = pageById(pages, card.id);
  const body = cleanBody((page && page.text) || "", card.title);
  const tokens = new Set(T.lemmaTokens(nq.text || ""));
  const sentences = body.match(/[^.!?\n]+[.!?]?/g) || [];
  const scored = [];
  for (const s of sentences) {
    const line = s.replace(/\s+/g, " ").trim();
    if (line.length < 25 || line.length > 260) continue;
    const lt = new Set(T.lemmaTokens(line));
    let hits = 0;
    for (const t of tokens) if (lt.has(t)) hits += 1;
    if (hits) scored.push({ line, hits });
  }
  scored.sort((a, b) => b.hits - a.hits);
  const picked = [];
  for (const s of scored) {
    if (picked.some((p) => p.toLowerCase() === s.line.toLowerCase())) continue;
    picked.push(s.line);
    if (picked.length >= 4) break;
  }
  const intro = card.summary || (picked[0] || "").slice(0, 240);
  const bullets = picked.filter((p) => p !== intro).slice(0, 4);
  let reply = intro ? `${intro}` : "";
  if (bullets.length) reply += `\n${bullets.map((b) => `• ${b.replace(/^\W+/, "")}`).join("\n")}`;
  if (!reply) reply = `I found the relevant page “${card.title}”, but it has very little readable text.`;
  reply += `\n\nSource: ${card.url}`;
  return reply.trim();
}

function noDataAnswer(nq, entities, closest) {
  const c = KB.defaultContact(entities || {});
  const q = String((nq && nq.raw) || "").trim();
  const closestLines = (closest || [])
    .filter((r) => r && r.card && r.card.title)
    .slice(0, 3)
    .map((r) => `• ${r.card.title} — ${r.card.url}`);
  return (
    `I could not find a clear answer to this on the AITAM website right now.${q ? ` I searched the faculty directory, departments, programmes, fees, hostel, transport, placements, circulars/notices, syllabus documents, the question-paper index and the full text of the site's pages for “${q}”, and none of them mention it.` : ""}\n` +
    `• Try asking about admissions, fees, programmes, departments, faculty, hostel, transport, placements, exams or contact details.\n` +
    (closestLines.length ? `• Closest pages I found (may not answer it):\n${closestLines.join("\n")}\n` : "") +
    `• ${c.text} — the office can confirm anything not published on the website.\n\nSource: ${c.url}`
  );
}

/**
 * Pre-send grounding validation for LLM-produced text: every URL must be a
 * retrieved source (or a college-domain URL) and every code-shaped token
 * (employee IDs, subject codes, regulation codes) must literally appear in
 * the retrieved context. On any violation the caller falls back to the
 * deterministic/extractive answer, which is grounded by construction.
 */
function validateGroundedReply(reply, contextText, allowedUrls) {
  if (!reply) return true;
  const urls = String(reply).match(/https?:\/\/[^\s)"'\]]+/g) || [];
  const allowed = new Set(
    (allowedUrls || []).map((u) => String(u || "").split(/[?#]/)[0].replace(/\/+$/, ""))
  );
  const ctxUpper = String(contextText || "").toUpperCase();
  for (const rawUrl of urls) {
    const clean = rawUrl.replace(/[.,;:]+$/, "");
    const base = clean.split(/[?#]/)[0].replace(/\/+$/, "");
    // A URL is grounded only if it is a retrieved source or appears
    // verbatim in the retrieved context. (College-domain alone is not
    // enough: a hallucinated path would be a dead link.)
    let ok =
      allowed.has(base) ||
      [...allowed].some((a) => a && base.startsWith(a)) ||
      ctxUpper.includes(base.toUpperCase());
    if (!ok) return false;
  }
  // Code-shaped tokens: letter+digit alphanumerics (employee IDs like
  // A5AIML00T20, digit-led subject codes like 18CST204) plus AR\d\d
  // regulation codes. Every one must appear in the retrieved context.
  const replyNoUrls = String(reply).replace(/https?:\/\/[^\s)"'\]]+/g, " ");
  const codes = new Set([
    ...(replyNoUrls.toUpperCase().match(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,}\b/g) || []),
    ...(replyNoUrls.toUpperCase().match(/\bAR\d{2}\b/g) || []),
  ]);
  for (const code of codes) {
    if (!ctxUpper.includes(code.toUpperCase())) return false;
  }
  return true;
}

// End-to-end LLM budget for one answer: router, answer and language-rewrite
// calls share this deadline and can never stack into sequential 7s+18s+18s
// waits (the observed ~20s stalls). When the budget is exhausted the caller
// falls back to the deterministic/extractive answer, which is grounded by
// construction.
const LLM_TOTAL_BUDGET_MS = 12000;

async function rewriteInLanguage(question, facts, lang, budgetMs) {
  if (!llm.available()) return null;
  try {
    const rewritten = await llm.answerWithContext(question, facts, lang, {
      budgetMs: Math.max(1500, Math.min(6000, Number(budgetMs) || 5000)),
      timeoutMs: 5000,
    });
    return validateGroundedReply(rewritten, facts, []) ? rewritten : null;
  } catch (_) {
    return null;
  }
}

async function runAnswer({ messages, extraContext = "", selection = null }) {
  const llmDeadline = Date.now() + LLM_TOTAL_BUDGET_MS;
  const llmRemaining = () => llmDeadline - Date.now();
  const last = messages[messages.length - 1];
  const turn = C.analyzeTurn({ messages, selection });
  const question = String(last.content || "").trim();
  const queryText = turn.queryText || question;
  const nq = T.normalizeQuery(queryText);
  const lang = nq.language || "en";

  const core = await KB.loadCore();
  const entities = core ? core.entities : {};
  const [results, pages] = await Promise.all([
    KB.searchCards(nq, { k: 8, raw: queryText }),
    KB.loadPages(),
  ]);

  // 0. "Who teaches <subject>?" (including compounds like "who teaches DBMS
  // in CSE 3-2 and where is last year's paper") is a faculty-by-subject
  // question, not a person-name question: resolve it before the generic
  // person matcher so it cannot degenerate into a name clarification. The
  // paper half of a compound is appended by the caller from verified
  // paper results.
  if (/\b(who\s+teaches|teaches|teaching)\b/i.test(question)) {
    try {
      const fbs0 = await KB.facultyBySubject(nq, queryText);
      if (fbs0) {
        const reply = lang !== "en" && llm.available()
          ? (await rewriteInLanguage(question, `QUESTION: ${question}\nVERIFIED FACTS:\n${fbs0.reply}`, lang, llmRemaining())) || fbs0.reply
          : fbs0.reply;
        const depts0 = (fbs0.facts && fbs0.facts.departments) || [];
        return {
          reply,
          sources: dedupeSources(fbs0.sources || [], 3),
          suggestions: depts0.length === 1
            ? [`Who is the HOD of ${KB.deptLabel(depts0[0])}?`, `Who are the faculty in ${KB.deptLabel(depts0[0])}?`]
            : [`${(fbs0.facts && fbs0.facts.subjectLabel) || "Subject"} question papers`],
          clarify: null,
          confidence: fbs0.confidence || 0.8,
          lowConfidence: false,
          answerMode: "entity",
          meta: { language: lang, entityType: fbs0.type, candidates: results.slice(0, 5).map((r) => r.card.id) },
        };
      }
    } catch (_) {}
  }

  // 1. Deterministic entity answer (fast, exact, no key needed).
  const ent = KB.resolveEntities(core, nq, queryText, pages, { lastText: question });
  if (ent) {
    let reply = ent.reply;
    let answerMode = "entity";
    if (lang !== "en" && llm.available()) {
      const facts =
        `QUESTION: ${question}\nVERIFIED FACTS (answer only from these):\n${ent.reply}\n` +
        `Official source URL: ${(ent.sources && ent.sources[0] && ent.sources[0].url) || ""}`;
      const rewritten = await rewriteInLanguage(question, facts, lang, llmRemaining());
      if (rewritten) {
        reply = rewritten;
        answerMode = "entity-llm";
      }
    }
    const entSection = ent.sources && ent.sources[0] ? ent.sources[0].section : "";
    // Person answers cite only that person's profile/listing sources — never
    // same-section search runners-up (a different teacher's profile).
    const personAnswer = ent.type === "faculty-person" || ent.type === "faculty-ambiguous";
    const extraSources = personAnswer
      ? []
      : resultSources(results, 6).filter((s) => !entSection || !s.section || s.section === entSection);
    const sources = dedupeSources([...(ent.sources || []), ...extraSources], 3);
    // Person answers: follow-up chips must be about that person's department,
    // never generic BM25 runner-up questions (which can name another teacher).
    let entSuggestions;
    if (Array.isArray(ent.suggestions) && ent.suggestions.length) entSuggestions = ent.suggestions;
    else if (ent.clarify) entSuggestions = [];
    else if (personAnswer && ent.facts && ent.facts.department) {
      const d = KB.deptLabel(ent.facts.department);
      entSuggestions = [
        `Who is the HOD of ${d}?`,
        `Who are the faculty in ${d}?`,
        `${d} department details`,
      ];
    } else if (personAnswer) entSuggestions = [];
    else entSuggestions = KB.suggestionsFrom(results, nq, 3);
    return {
      reply,
      sources,
      suggestions: entSuggestions,
      clarify: ent.clarify || null,
      confidence: ent.confidence || 0.85,
      lowConfidence: Boolean(ent.lowConfidence),
      answerMode: ent.clarify ? "clarify" : answerMode,
      meta: {
        language: lang,
        entityType: ent.type,
        turnKind: turn.turnKind,
        candidates: results.slice(0, 5).map((r) => r.card.id),
      },
    };
  }

  // 1b. Faculty-by-subject ("professors database subject", "who teaches
  // DBMS"): list faculty whose official profiles name that area, without
  // claiming a course allocation. Deterministic, no LLM needed.
  try {
    const fbs = await KB.facultyBySubject(nq, queryText);
    if (fbs) {
      const reply = lang !== "en" && llm.available()
        ? (await rewriteInLanguage(question, `QUESTION: ${question}\nVERIFIED FACTS:\n${fbs.reply}`, lang, llmRemaining())) || fbs.reply
        : fbs.reply;
      const depts = (fbs.facts && fbs.facts.departments) || [];
      return {
        reply,
        sources: dedupeSources(fbs.sources || [], 3),
        suggestions: depts.length === 1
          ? [`Who is the HOD of ${KB.deptLabel(depts[0])}?`, `Who are the faculty in ${KB.deptLabel(depts[0])}?`]
          : [],
        clarify: null,
        confidence: fbs.confidence || 0.8,
        lowConfidence: false,
        answerMode: "entity",
        meta: { language: lang, entityType: fbs.type, candidates: results.slice(0, 5).map((r) => r.card.id) },
      };
    }
  } catch (_) {
    // Faculty-by-subject is best-effort; fall through to retrieval/LLM.
  }

  // 2. Optional LLM router when the head of the ranking is ambiguous.
  let routed = [];
  const margin = results.length > 1 ? results[0].score - results[1].score : results[0] ? results[0].score : 0;
  // Only spend router time when enough of the shared LLM budget remains for
  // the answer call itself; a slow router must never starve the answer.
  if (llm.available() && core && core.sitemap && results.length && margin < 0.12 && queryText.length > 12 && llmRemaining() > 6000) {
    try {
      const route = await llm.routeWithSitemap(queryText, core.sitemap, {
        budgetMs: Math.min(4000, llmRemaining() - 4000),
        timeoutMs: 3500,
      });
      for (const id of route.ids || []) {
        const card = core.byId.get(id);
        if (card && !routed.some((r) => r.card.id === id)) routed.push({ card, score: 1.0, bm25: 1, cosine: 0, routed: true });
      }
      if (route.clarify && (!results.length || results[0].score < 0.35)) {
        return {
          reply: route.clarify.question,
          // No source chips on a clarification: the retrieval score is too
          // weak for the matched pages to be presented as evidence.
          sources: [],
          suggestions: KB.suggestionsFrom(results, nq, 3),
          clarify: S.clarify(route.clarify, { intentId: "clarify", context: "router", targetCategory: "general" }),
          confidence: 0.3,
          lowConfidence: true,
          answerMode: "clarify",
          meta: { language: lang, candidates: results.slice(0, 5).map((r) => r.card.id) },
        };
      }
    } catch (_) {
      // Router is optional.
    }
  }
  const merged = [...routed, ...results.filter((r) => !routed.some((x) => x.card.id === r.card.id))];

  // 3. No relevant page at all -> help + closest pages + contact (never a dead end).
  if (!merged.length) {
    const clarify = KB.clarifyFor(nq, merged);
    const reply = noDataAnswer(nq, entities, merged);
    return {
      reply: clarify ? `${clarify.question}\n\n${reply}` : reply,
      sources: [],
      suggestions: KB.suggestionsFrom([], nq, 3),
      clarify: clarify || null,
      confidence: 0.15,
      lowConfidence: true,
      answerMode: "no-data",
      meta: { language: lang, candidates: [] },
    };
  }

  // 4. LLM answer over full pages (1-4) + gated PDF chunks.
  let reply = null;
  let answerMode = "llm";
  if (llm.available() && llmRemaining() > 1500) {
    try {
      const context = await KB.buildContext(nq, merged, { maxPages: 4, charBudget: 24000 });
      const hist = messages.slice(-5, -1).map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`).join("\n");
      const lead = [extraContext, hist ? `RECENT CONVERSATION:\n${hist}` : ""].filter(Boolean).join("\n\n---\n\n");
      const fullContext = lead ? `${lead}\n\n---\n\n${context}` : context;
      const answerBudget = llmRemaining();
      reply = await llm.answerWithContext(question, fullContext, lang, {
        budgetMs: answerBudget,
        timeoutMs: Math.min(7000, answerBudget),
      });
      if (reply && !validateGroundedReply(reply, fullContext, merged.map((r) => r.card.url))) {
        // Ungrounded URL/code slipped in: discard and use the grounded
        // deterministic/extractive answer below.
        reply = null;
      }
    } catch (err) {
      // 429/503/timeout -> deterministic answer below, never an error bubble.
      console.error("LLM answer failed:", String((err && err.message) || err).slice(0, 200));
      reply = null;
    }
  }

  let confidence = Math.min(0.9, Math.max(0.25, (merged[0].score || 0) * 0.85 + margin * 0.3));
  let gatedSources = null;
  if (!reply) {
    const topScore = merged.length ? merged[0].score || 0 : 0;
    if (topScore < 0.4) {
      // No retrieval result is strong enough to answer from: say so plainly
      // instead of presenting an unrelated weak match (and its source chips).
      reply = noDataAnswer(nq, entities, merged);
      answerMode = "no-data";
      confidence = 0.25;
      const c = KB.defaultContact(entities || {});
      gatedSources = c && c.url ? [{ id: "", url: c.url, title: "Contact", section: "", summary: "" }] : [];
    } else {
      reply = extractiveAnswer(nq, merged, pages) || noDataAnswer(nq, entities, merged);
      answerMode = "extractive";
      confidence = Math.min(confidence, 0.45);
    }
  }

  const clarify = !reply ? KB.clarifyFor(nq, merged) : KB.clarifyFor(nq, merged);
  const lowConfidence = confidence < 0.35;

  return {
    reply: reply.trim(),
    sources: gatedSources || resultSources(merged, 3),
    suggestions: KB.suggestionsFrom(merged, nq, 3),
    clarify: clarify || null,
    confidence: Number(confidence.toFixed(2)),
    lowConfidence,
    answerMode,
    meta: {
      language: lang,
      turnKind: turn.turnKind,
      candidates: merged.slice(0, 5).map((r) => r.card.id),
      topScore: merged[0] ? Number((merged[0].score || 0).toFixed(3)) : 0,
    },
  };
}

/**
 * Public entry point. Caches and dedupes identical questions.
 */
async function answer({ messages, extraContext = "", selection = null }) {
  const last = messages[messages.length - 1];
  const question = String((last && last.content) || "").trim();
  const sel = C.cleanSelection(selection);
  const turn = C.analyzeTurn({ messages, selection: sel });
  const queryText = turn.queryText || question;
  const nq = T.normalizeQuery(queryText);
  // Context-dependent answers must never collide with an unrelated later
  // short query: include a fingerprint of the previous turn, selection and
  // extra context in the cache key.
  const key = cacheKey(question, queryText, nq, messages, sel, extraContext);
  const cached = cacheGet(key);
  if (cached) return { ...cached, meta: { ...cached.meta, cached: true } };
  if (INFLIGHT.has(key)) return INFLIGHT.get(key);

  const job = (async () => {
    try {
      return await runAnswer({ messages, extraContext, selection: sel });
    } catch (err) {
      console.error("Pipeline error:", String((err && err.message) || err).slice(0, 300));
      const fb = {
        reply:
          "I hit a temporary problem answering that. Please try again, or contact AITAM admissions at 92466 57908 / 92466 57913.\n\nSource: https://adityatekkali.edu.in/contact.php",
        sources: [],
        suggestions: S.list(
          ["What programmes does AITAM offer?", "What is the fee structure?", "Where is AITAM?"],
          { kind: "new-topic", targetCategory: "general" },
          3
        ),
        clarify: null,
        confidence: 0.1,
        lowConfidence: true,
        answerMode: "error-fallback",
        meta: { language: nq.language },
      };
      return fb;
    }
  })();

  INFLIGHT.set(key, job);
  try {
    const result = await job;
    if (result) {
      // Every pipeline path (entity, faculty-by-subject, clarify, extractive,
      // fallback) reports the analyzer's turn kind for traceability.
      result.meta = { ...(result.meta || {}), turnKind: turn.turnKind };
    }
    if (result && result.reply) cacheSet(key, result);
    if (result.answerMode === "no-data") {
      // Knowledge-gap queue: true misses (searched everywhere, not on the
      // public site) are logged separately for content follow-up.
      try {
        logTraffic({
          kind: "knowledge-gap",
          question,
          normalized: nq.normalized,
          language: nq.language,
          answerMode: result.answerMode,
          confidence: result.confidence,
          lowConfidence: true,
          sourceIds: [],
          sourceUrls: [],
          clarify: "",
        });
      } catch (_) {}
    }
    logTraffic({
      kind: "chat",
      question,
      normalized: nq.normalized,
      language: nq.language,
      reply: result.reply,
      answerMode: result.answerMode,
      confidence: result.confidence,
      lowConfidence: result.lowConfidence,
      sourceIds: (result.sources || []).map((s) => s.id).filter(Boolean),
      sourceUrls: (result.sources || []).map((s) => s.url).filter(Boolean),
      clarify: result.clarify ? result.clarify.question : "",
    });
    return result;
  } finally {
    INFLIGHT.delete(key);
  }
}

module.exports = {
  answer,
  combinedQuestion,
  validateGroundedReply,
  cacheKey,
  analyzeTurn: C.analyzeTurn,
  contextFingerprint: C.contextFingerprint,
};
