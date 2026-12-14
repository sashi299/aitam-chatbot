#!/usr/bin/env node
/*
 * Run the generated AITAM question suite through the real production pipeline.
 *
 *   node scripts/run_generated_tests.js                 # holdout, deterministic (no credits)
 *   node scripts/run_generated_tests.js --split all --limit 200
 *   node scripts/run_generated_tests.js --llm           # small LLM smoke run
 *
 * Reports:
 *   reports/generated_eval.json
 *   reports/generated_eval.md
 *
 * Exit code 1 when the held-out retrieval targets are missed.
 */
const fs = require("fs");
const path = require("path");

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v === undefined ? true : v];
  })
);
const useLLM = Boolean(args.llm);
if (!process.env.DISABLE_LLM) process.env.DISABLE_LLM = useLLM ? "0" : "1";

const ROOT = path.resolve(__dirname, "..");
const pipeline = require(path.join(ROOT, "netlify", "functions", "lib", "pipeline.js"));
const KB = require(path.join(ROOT, "netlify", "functions", "lib", "knowledge.js"));

const PRIORITY = new Set([
  "faculty",
  "leadership",
  "programs",
  "departments",
  "fees",
  "hostel",
  "transport",
  "placements",
  "admissions",
  "contact",
]);

function readJson(p, fb) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (_) {
    return fb;
  }
}

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[₹$]/g, "")
    .replace(/[^a-z0-9.,\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function canonUrl(u) {
  return String(u || "")
    .replace(/^http:\/\//, "https://")
    .replace(/\/+$/, "")
    .replace(/^https:\/\/www\./, "https://");
}

function pct(n, d) {
  return d ? `${((100 * n) / d).toFixed(1)}%` : "—";
}

function mean(arr) {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

async function main() {
  const file = path.join(ROOT, "tests", "generated", "questions.json");
  const suite = readJson(file, null);
  if (!suite || !Array.isArray(suite.items)) {
    console.error("No tests/generated/questions.json. Run: npm run tests:generate");
    process.exit(1);
  }
  const split = String(args.split || "holdout");
  let items = suite.items.filter((it) => split === "all" || it.split === split);
  if (args.category) {
    const cats = String(args.category).split(",");
    items = items.filter((it) => cats.includes(it.category));
  }
  if (args.limit) items = items.slice(0, Number(args.limit));

  const t0 = Date.now();
  const core = await KB.loadCore();
  const coldStartMs = Date.now() - t0;
  const byId = new Map((core ? core.cards : []).map((c) => [c.id, c]));

  const results = [];
  let idx = 0;
  const concurrency = Math.max(1, Number(args.concurrency || 6));

  async function worker() {
    while (idx < items.length) {
      const it = items[idx++];
      const started = Date.now();
      let res;
      try {
        res = await pipeline.answer({ messages: [{ role: "user", content: it.question }] });
      } catch (err) {
        res = {
          reply: "",
          sources: [],
          meta: { candidates: [] },
          confidence: 0,
          lowConfidence: true,
          answerMode: "exception",
          error: String((err && err.message) || err),
        };
      }
      const latency = Date.now() - started;
      const exp = it.expected || {};
      const topIds = (res.meta && res.meta.candidates ? res.meta.candidates : []).slice(0, 4);
      const topUrls = topIds.map((id) => canonUrl(byId.get(id) && byId.get(id).url));
      const topSections = new Set(topIds.map((id) => (byId.get(id) || {}).section).filter(Boolean));
      const srcUrls = (res.sources || []).map((s) => canonUrl(s.url));
      const srcSections = new Set((res.sources || []).map((s) => s.section).filter(Boolean));
      const expUrls = (exp.urls || []).map(canonUrl);
      const expSections = exp.sections || [];

      const urlTop4 = expUrls.some((u) => topUrls.includes(u));
      const urlSrc = expUrls.some((u) => srcUrls.includes(u));
      const secTop4 = expSections.some((s) => topSections.has(s));
      const secSrc = expSections.some((s) => srcSections.has(s));
      const retrievalHit = expUrls.length ? urlTop4 || urlSrc : secTop4 || secSrc;

      const replyNorm = norm(res.reply);
      const mustMiss = (exp.mustInclude || []).filter((m) => m && !replyNorm.includes(norm(m)));
      const answered = Boolean(
        res.reply &&
          res.reply.trim().length > 20 &&
          !/could not find a clear answer|temporarily|try again in a moment/i.test(res.reply)
      );
      const correct = retrievalHit && mustMiss.length === 0 && answered;

      results.push({
        id: it.id,
        question: it.question,
        category: it.category,
        language: it.language,
        sourceType: it.sourceType,
        split: it.split,
        latency,
        retrievalHit,
        urlTop4,
        urlSrc,
        secTop4,
        secSrc,
        answered,
        correct,
        mustMiss,
        answerMode: res.answerMode,
        confidence: res.confidence,
        lowConfidence: res.lowConfidence,
        sourceUrls: srcUrls.slice(0, 3),
        topIds,
        reply: String(res.reply || "").slice(0, 500),
      });
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const groups = new Map();
  for (const r of results) {
    if (!groups.has(r.category)) groups.set(r.category, []);
    groups.get(r.category).push(r);
  }
  const summary = [];
  for (const [category, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const n = list.length;
    summary.push({
      category,
      total: n,
      retrievalRecall: Number((list.filter((r) => r.retrievalHit).length / n).toFixed(4)),
      sourceRecall: Number((list.filter((r) => r.urlSrc || r.secSrc).length / n).toFixed(4)),
      correctness: Number((list.filter((r) => r.correct).length / n).toFixed(4)),
      answered: Number((list.filter((r) => r.answered).length / n).toFixed(4)),
      lowConfidence: Number((list.filter((r) => r.lowConfidence).length / n).toFixed(4)),
      p50ms: percentile(list.map((r) => r.latency), 50),
      p95ms: percentile(list.map((r) => r.latency), 95),
    });
  }

  const overall = {
    total: results.length,
    retrievalRecall: Number((results.filter((r) => r.retrievalHit).length / Math.max(results.length, 1)).toFixed(4)),
    sourceRecall: Number((results.filter((r) => r.urlSrc || r.secSrc).length / Math.max(results.length, 1)).toFixed(4)),
    correctness: Number((results.filter((r) => r.correct).length / Math.max(results.length, 1)).toFixed(4)),
    answered: Number((results.filter((r) => r.answered).length / Math.max(results.length, 1)).toFixed(4)),
    lowConfidence: Number((results.filter((r) => r.lowConfidence).length / Math.max(results.length, 1)).toFixed(4)),
    p50ms: percentile(results.map((r) => r.latency), 50),
    p95ms: percentile(results.map((r) => r.latency), 95),
  };

  const languageSummary = {};
  for (const lang of ["en", "te", "tanglish"]) {
    const l = results.filter((r) => r.language === lang);
    languageSummary[lang] = {
      total: l.length,
      retrievalRecall: Number((l.filter((r) => r.retrievalHit).length / Math.max(l.length, 1)).toFixed(4)),
      correctness: Number((l.filter((r) => r.correct).length / Math.max(l.length, 1)).toFixed(4)),
    };
  }

  const failures = results
    .filter((r) => !r.retrievalHit)
    .sort((a, b) => a.category.localeCompare(b.category) || a.question.localeCompare(b.question));

  const report = {
    generatedAt: new Date().toISOString(),
    mode: useLLM ? "llm" : "deterministic",
    split,
    coldStartMs,
    overall,
    priority: summary.filter((s) => PRIORITY.has(s.category)),
    byCategory: summary,
    byLanguage: languageSummary,
    failures: failures.slice(0, 80),
    results,
  };

  fs.mkdirSync(path.join(ROOT, "reports"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "reports", "generated_eval.json"), JSON.stringify(report, null, 1));

  const lines = [];
  lines.push(`# Generated question evaluation (${report.mode})`);
  lines.push("");
  lines.push(`- Split: **${split}** · questions: **${overall.total}** · cold start: **${coldStartMs} ms**`);
  lines.push(`- Retrieval recall@4: **${(100 * overall.retrievalRecall).toFixed(1)}%** · source recall: **${(100 * overall.sourceRecall).toFixed(1)}%**`);
  lines.push(`- Answer correctness: **${(100 * overall.correctness).toFixed(1)}%** · answered: **${(100 * overall.answered).toFixed(1)}%** · low confidence: **${(100 * overall.lowConfidence).toFixed(1)}%**`);
  lines.push(`- Latency p50/p95: **${overall.p50ms} ms / ${overall.p95ms} ms**`);
  lines.push("");
  lines.push("| Category | Total | Recall@4 | Source recall | Correct | Low conf | p95 ms |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|");
  for (const s of summary) {
    lines.push(
      `| ${s.category} | ${s.total} | ${(100 * s.retrievalRecall).toFixed(1)}% | ${(100 * s.sourceRecall).toFixed(1)}% | ${(100 * s.correctness).toFixed(1)}% | ${(100 * s.lowConfidence).toFixed(1)}% | ${s.p95ms} |`
    );
  }
  lines.push("");
  lines.push("## Language");
  lines.push("| Language | Total | Recall@4 | Correct |");
  lines.push("|---|---:|---:|---:|");
  for (const [lang, s] of Object.entries(languageSummary)) {
    lines.push(`| ${lang} | ${s.total} | ${(100 * s.retrievalRecall).toFixed(1)}% | ${(100 * s.correctness).toFixed(1)}% |`);
  }
  lines.push("");
  lines.push(`## Retrieval failures (${failures.length})`);
  lines.push("");
  lines.push("| Category | Question | Top sources |");
  lines.push("|---|---|---|");
  for (const f of failures.slice(0, 40)) {
    lines.push(`| ${f.category} | ${f.question.replace(/\|/g, "/")} | ${(f.sourceUrls[0] || f.topIds[0] || "—").replace(/\|/g, "/")} |`);
  }
  lines.push("");
  fs.writeFileSync(path.join(ROOT, "reports", "generated_eval.md"), lines.join("\n"));

  console.log(`\nGenerated eval (${report.mode}, ${split}): ${overall.total} questions`);
  console.log(
    `recall@4 ${pct(overall.retrievalRecall * overall.total, overall.total)} · source ${pct(overall.sourceRecall * overall.total, overall.total)} · correct ${pct(overall.correctness * overall.total, overall.total)} · p95 ${overall.p95ms}ms`
  );
  for (const s of summary) {
    const flag = PRIORITY.has(s.category) ? " *" : "";
    console.log(
      `  ${s.category.padEnd(16)} n=${String(s.total).padStart(4)} recall=${(100 * s.retrievalRecall).toFixed(1).padStart(5)}% correct=${(100 * s.correctness).toFixed(1).padStart(5)}%${flag}`
    );
  }

  // Gate only on held-out retrieval recall (never weaken to make it pass).
  const gate = split !== "all" && split === "holdout";
  const misses = [];
  if (gate) {
    if (overall.retrievalRecall < 0.9) misses.push(`overall recall ${(100 * overall.retrievalRecall).toFixed(1)}% < 90%`);
    for (const s of summary) {
      if (PRIORITY.has(s.category) && s.retrievalRecall < 0.95) {
        misses.push(`${s.category} recall ${(100 * s.retrievalRecall).toFixed(1)}% < 95%`);
      }
    }
  }
  if (misses.length) {
    console.error(`\nHeld-out targets missed:\n- ${misses.join("\n- ")}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
