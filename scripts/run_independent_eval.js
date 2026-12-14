#!/usr/bin/env node
"use strict";
// Independent evaluation runner (review request).
//
// - Loads GEMINI_* vars from a local .env WITHOUT printing/committing values.
// - DISABLE_LLM is removed: this exercises the REAL production path
//   (entity -> retrieval -> Gemini route/answer -> fallback).
// - Sequential + throttled (default 4s spacing after LLM-touching answers,
//   ~15 RPM ceiling) to respect free-tier RPM. 429/503s are recorded as
//   fallback events (pipeline console.error + extractive answerMode).
// - Writes incremental JSONL (resumable with --resume), then a summary JSON
//   and a human-readable Markdown table (core16 + seeded random 50 of 150).
//
// Usage:
//   node scripts/run_independent_eval.js [--only=core16|ind150|all] [--run=baseline]
//     [--out=reports/independent_eval_baseline] [--delayMs=4000] [--resume]
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const SECRET_VALUES = new Set();

function loadGeminiEnv() {
  const candidates = [
    path.join(ROOT, ".env"),
    path.resolve(ROOT, "..", ".env"),
    "C:/Users/hp/Downloads/aitam-chatbot/aitam-chatbot/.env",
  ];
  let loaded = 0;
  let source = "";
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/^\s*(GEMINI_API_KEYS?|GEMINI_API_KEY_2|GEMINI_MODEL)\s*=\s*(.+?)\s*$/);
      if (!m) continue;
      const key = m[1];
      const val = m[2].replace(/^["']|["']$/g, "");
      if (!val || process.env[key]) continue;
      process.env[key] = val;
      if (key !== "GEMINI_MODEL") SECRET_VALUES.add(val);
      if (key === "GEMINI_API_KEYS") val.split(",").forEach((v) => SECRET_VALUES.add(v.trim()));
      loaded += 1;
    }
    if (loaded) { source = file; break; }
  }
  delete process.env.DISABLE_LLM;
  return { loaded, source };
}

function scrub(text) {
  let out = String(text || "");
  for (const v of SECRET_VALUES) if (v && v.length > 8) out = out.split(v).join("[REDACTED]");
  out = out.replace(/AQ\.[A-Za-z0-9_-]{8,}/g, "[REDACTED]").replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED]");
  return out;
}

function parseArgs(argv) {
  const o = { only: "all", run: "baseline", out: "", delayMs: 4000, resume: false };
  for (const a of argv) {
    if (a.startsWith("--only=")) o.only = a.slice(7);
    else if (a.startsWith("--run=")) o.run = a.slice(6);
    else if (a.startsWith("--out=")) o.out = a.slice(6);
    else if (a.startsWith("--delayMs=")) o.delayMs = Number(a.slice(10)) || 0;
    else if (a === "--resume") o.resume = true;
  }
  if (!o.out) o.out = `reports/independent_eval_${o.run}`;
  return o;
}

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mdCell(s, max = 260) {
  let t = String(s || "").replace(/\s+/g, " ").trim();
  if (t.length > max) t = t.slice(0, max) + "…";
  return t.replace(/\|/g, "\\|");
}

function stats(values) {
  if (!values.length) return { p50: 0, p95: 0, max: 0 };
  const v = [...values].sort((a, b) => a - b);
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  return { p50: Math.round(q(0.5)), p95: Math.round(q(0.95)), max: Math.round(v[v.length - 1]) };
}

(async () => {
  const opts = parseArgs(process.argv.slice(2));
  const envInfo = loadGeminiEnv();
  const setPath = path.join(ROOT, "tests/independent/queries.json");
  const setHash = crypto.createHash("sha256").update(fs.readFileSync(setPath)).digest("hex");
  const set = JSON.parse(fs.readFileSync(setPath, "utf8"));
  let items = set.items.filter((i) => opts.only === "all" || i.set === opts.only);

  const outJsonl = path.join(ROOT, opts.out + ".jsonl");
  const done = new Set();
  if (opts.resume && fs.existsSync(outJsonl)) {
    for (const line of fs.readFileSync(outJsonl, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { done.add(JSON.parse(line).id); } catch (_) {}
    }
    items = items.filter((i) => !done.has(i.id));
    console.log(`resume: skipping ${done.size} done, ${items.length} remaining`);
  } else if (fs.existsSync(outJsonl)) {
    fs.unlinkSync(outJsonl);
  }
  fs.mkdirSync(path.dirname(outJsonl), { recursive: true });

  // Require pipeline AFTER env load (llm.js snapshots keys at load time).
  delete require.cache[require.resolve(path.join(ROOT, "netlify/functions/lib/llm.js"))];
  const pipeline = require(path.join(ROOT, "netlify/functions/lib/pipeline"));
  const llm = require(path.join(ROOT, "netlify/functions/lib/llm.js"));
  // Same exam-document pre-context the production chat handler builds
  // (DB papers when configured, else catalog metadata + archive links),
  // so QP/syllabus/timetable items exercise the real chat path.
  const { buildExamContext } = require(path.join(ROOT, "netlify/functions/lib/qp-search"));

  const results = [];
  if (opts.resume && fs.existsSync(outJsonl)) {
    for (const line of fs.readFileSync(outJsonl, "utf8").split(/\r?\n/)) {
      if (line.trim()) { try { results.push(JSON.parse(line)); } catch (_) {} }
    }
  }

  console.log(`run=${opts.run} set=${opts.only} items=${items.length} llmAvailable=${llm.available()} geminiVarsLoaded=${envInfo.loaded} setSha256=${setHash.slice(0, 12)}…`);
  const ws = fs.createWriteStream(outJsonl, { flags: "a" });
  const origError = console.error;

  for (const item of items) {
    const messages = [...(item.context || []).map((c) => ({ role: "user", content: c })), { role: "user", content: item.query }];
    const errLines = [];
    console.error = (...args) => { errLines.push(args.map(String).join(" ")); };
    const t0 = Date.now();
    let r = null;
    let thrown = "";
    try {
      const prevUser = (item.context || []).slice(-1)[0] || "";
      const examCtx = await buildExamContext(item.query, prevUser);
      r = await pipeline.answer({ messages, extraContext: examCtx.extraContext || "" });
    } catch (e) {
      thrown = scrub(String((e && e.message) || e)).slice(0, 300);
    }
    console.error = origError;
    const latencyMs = Date.now() - t0;
    const reply = scrub((r && r.reply) || "");
    const sources = ((r && r.sources) || []).map((s) => ({ id: s.id || "", url: s.url || "", title: s.title || "" }));
    const low = reply.toLowerCase();
    const factsAll = item.factsAll || [];
    const factsAny = item.factsAny || [];
    let factOk = null;
    if (factsAll.length) factOk = factsAll.every((f) => low.includes(String(f).toLowerCase()));
    else if (factsAny.length) factOk = factsAny.some((f) => low.includes(String(f).toLowerCase()));
    let sourceOk = null;
    if ((item.expectedUrls || []).length) {
      const norm = (u) => String(u || "").replace(/\/$/, "").toLowerCase();
      const have = new Set(sources.map((s) => norm(s.url)));
      sourceOk = item.expectedUrls.some((u) => have.has(norm(u)));
    }
    const correct = factOk !== null ? factOk : Boolean(sourceOk);
    const llmTouched = r && ["llm", "entity-llm", "clarify"].includes(r.answerMode);
    const rec = {
      id: item.id, set: item.set, category: item.category, style: item.style,
      query: scrub(item.query), context: item.context || [],
      reply: reply.slice(0, 4000), answerMode: (r && r.answerMode) || "threw",
      confidence: r ? r.confidence : 0, lowConfidence: r ? Boolean(r.lowConfidence) : true,
      sources, suggestions: r ? (r.suggestions || []).length : 0,
      clarify: r && r.clarify ? scrub(r.clarify.question).slice(0, 240) : "",
      latencyMs, correct, factOk, sourceOk,
      expectedUrls: item.expectedUrls || [], factsAny, factsAll,
      llmError: errLines.map((l) => scrub(l)).join(" | ").slice(0, 400),
      fallbackEvent: errLines.length > 0 || thrown !== "",
      thrown,
      blank: !reply.trim(),
    };
    results.push(rec);
    ws.write(JSON.stringify(rec) + "\n");
    console.log(`${rec.correct ? "OK " : "BAD"} ${item.id} [${rec.answerMode}${rec.fallbackEvent ? "/FB" : ""} ${latencyMs}ms] ${scrub(item.query).slice(0, 60)}`);
    if ((llmTouched || rec.fallbackEvent) && opts.delayMs > 0) {
      await new Promise((res) => setTimeout(res, opts.delayMs));
    }
  }
  console.error = origError;
  ws.end();

  const summarize = (list) => ({
    total: list.length,
    correct: list.filter((r) => r.correct).length,
    rate: list.length ? Number((list.filter((r) => r.correct).length / list.length).toFixed(4)) : 0,
  });
  const byCat = {};
  for (const r of results) {
    byCat[r.category] = byCat[r.category] || { total: 0, correct: 0 };
    byCat[r.category].total += 1;
    if (r.correct) byCat[r.category].correct += 1;
  }
  const modes = {};
  for (const r of results) modes[r.answerMode] = (modes[r.answerMode] || 0) + 1;
  const summary = {
    run: opts.run, only: opts.only, generatedAt: new Date().toISOString(),
    setSha256: setHash, llmAvailableAtStart: llm.available(), geminiVarsLoaded: envInfo.loaded,
    sourceEnvFile: envInfo.source ? path.basename(envInfo.source) : "",
    overall: summarize(results),
    core16: summarize(results.filter((r) => r.set === "core16")),
    ind150: summarize(results.filter((r) => r.set === "ind150")),
    byCategory: byCat,
    answerModes: modes,
    fallbackEvents: results.filter((r) => r.fallbackEvent).length,
    blankReplies: results.filter((r) => r.blank).length,
    lowConfidence: results.filter((r) => r.lowConfidence).length,
    latencyMsOverall: stats(results.map((r) => r.latencyMs)),
    failures: results.filter((r) => !r.correct).map((r) => r.id),
  };
  fs.writeFileSync(path.join(ROOT, opts.out + "_summary.json"), JSON.stringify(summary, null, 2), "utf8");

  // Seeded random 50 of ind150 for the human table.
  const ind = results.filter((r) => r.set === "ind150");
  const rnd = mulberry32(20261214);
  const shuffled = [...ind];
  for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
  const sampleIds = new Set(shuffled.slice(0, 50).map((r) => r.id));
  const tableRows = results.filter((r) => r.set === "core16" || sampleIds.has(r.id));
  const md = [];
  md.push(`# Independent Eval — ${opts.run}`, "", `Generated: ${summary.generatedAt} · Set SHA256: \`${setHash.slice(0, 16)}…\` · LLM available: ${summary.llmAvailableAtStart} · Gemini env vars loaded (values never printed): ${envInfo.loaded}`, "");
  md.push(`Overall correct: **${summary.overall.correct}/${summary.overall.total} (${(summary.overall.rate * 100).toFixed(1)}%)** · core16: ${summary.core16.correct}/${summary.core16.total} · ind150: ${summary.ind150.correct}/${summary.ind150.total} · fallback events: ${summary.fallbackEvents} · blank: ${summary.blankReplies} · p95: ${summary.latencyMsOverall.p95}ms`, "");
  md.push("Answer modes:", JSON.stringify(modes), "", "## Per-category", "", "| Category | Correct/Total |", "|---|---|");
  for (const [k, v] of Object.entries(byCat).sort()) md.push(`| ${k} | ${v.correct}/${v.total} |`);
  md.push("", "## Human-readable results (core16 + random 50 of ind150, seed 20261214)", "", "| # | Query | Answer | Correct? | Source | Mode |", "|---|---|---|---|---|---|");
  tableRows.forEach((r, idx) => {
    const src = r.sources[0] ? `${r.sources[0].title ? mdCell(r.sources[0].title, 60) + " — " : ""}${mdCell(r.sources[0].url, 80)}` : "-";
    md.push(`| ${idx + 1} | ${mdCell((r.context[0] ? `[ctx: ${r.context[0]}] ` : "") + r.query, 90)} | ${mdCell(r.reply, 300)} | **${r.correct ? "yes" : "NO"}** | ${src} | ${r.answerMode}${r.fallbackEvent ? " (fallback)" : ""} |`);
  });
  md.push("", "## Every failure (all 166)", "");
  for (const r of results.filter((x) => !x.correct)) {
    md.push(`- **${r.id}** (${r.set}/${r.category}/${r.style}) "${r.query}" — mode=${r.answerMode} factOk=${r.factOk} sourceOk=${r.sourceOk} expectedUrls=${(r.expectedUrls || []).join(", ") || "—"} factsAny=${(r.factsAny || []).join(" | ") || "—"} llmError=${r.llmError || "—"}`);
    md.push(`  - answer: ${mdCell(r.reply, 240)}`);
    md.push(`  - sources: ${r.sources.map((s) => s.url).join(" ; ") || "—"}`);
  }
  fs.writeFileSync(path.join(ROOT, opts.out + ".md"), md.join("\n") + "\n", "utf8");
  console.log("SUMMARY " + JSON.stringify(summary.overall) + " core16=" + JSON.stringify(summary.core16) + " fallback=" + summary.fallbackEvents + " p95=" + summary.latencyMsOverall.p95 + "ms");
  console.log("wrote " + opts.out + ".jsonl / _summary.json / .md");
})().catch((e) => { console.error("FATAL", scrub(String((e && e.stack) || e)).slice(0, 500)); process.exit(2); });
