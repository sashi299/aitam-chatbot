#!/usr/bin/env node
"use strict";
// LLM-enabled load test (review point 3): spawns the real dev server with the
// live Gemini env (filtered GEMINI_* only; values never printed), then fires
// bursts of 10 and 30 simultaneous users at POST /.netlify/functions/chat.
// Each virtual user sends one question with a distinct x-forwarded-for.
// The chat handler's own per-IP rate limit is raised for the test server
// (disclosed in output) so we measure pipeline/LLM capacity, not the limiter.
// Reports per level: success rate (HTTP 200 + non-blank reply), fallback rate
// (deterministic extractive/error/no-data answerMode, i.e. LLM unavailable,
// throttled or timed out), answerMode distribution, p50/p95 latency.
const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const PORT = 8899;
const BASE = `http://127.0.0.1:${PORT}`;

function loadGeminiEnv() {
  const candidates = [
    path.join(ROOT, ".env"),
    path.resolve(ROOT, "..", ".env"),
    "C:/Users/hp/Downloads/aitam-chatbot/aitam-chatbot/.env",
  ];
  const extra = {};
  let loaded = 0;
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*(GEMINI_API_KEYS?|GEMINI_API_KEY_2|GEMINI_MODEL)\s*=\s*(.+?)\s*$/);
      if (!m || extra[m[1]]) continue;
      extra[m[1]] = m[2].replace(/^["']|["']$/g, "");
      loaded += 1;
    }
    if (loaded) break;
  }
  return { extra, loaded };
}

const QUESTIONS = [
  "Tell me about studying CSE at AITAM for a student coming from Srikakulam district",
  "How is campus life and placements explained for ECE students at AITAM?",
  "Explain the admission process for a diploma student who wants lateral entry into B.Tech",
  "What should a parent know about hostel and transport facilities at AITAM?",
  "Describe briefly how semester exams and supplementary exams work at AITAM",
  "Why do students choose AITAM over other colleges in the Tekkali and Srikakulam area?",
  "Tell me something about the Mechanical department achievements and labs",
  "What kind of training does the placement cell give from second year onwards?",
  "Explain in simple words how CAT-B and counselling admissions differ at AITAM",
  "Tell me about scholarships and fee reimbursement for first-generation learners",
  "How does the library support students preparing for competitive exams?",
  "Describe the CSE department facilities for projects and hackathons",
];

function request(userIdx, question) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const body = JSON.stringify({ messages: [{ role: "user", content: question }] });
    const req = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        path: "/.netlify/functions/chat",
        method: "POST",
        timeout: 90000,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          "x-forwarded-for": `10.0.${Math.floor(userIdx / 250)}.${(userIdx % 250) + 1}`,
        },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          let parsed = {};
          try { parsed = JSON.parse(data); } catch (_) {}
          resolve({
            status: res.statusCode,
            ms: Date.now() - t0,
            answerMode: parsed.answerMode || "",
            replyLen: String(parsed.reply || "").trim().length,
            error: parsed.error ? String(parsed.error).slice(0, 120) : "",
          });
        });
      }
    );
    req.on("timeout", () => { req.destroy(); resolve({ status: 0, ms: Date.now() - t0, answerMode: "timeout", replyLen: 0, error: "client timeout" }); });
    req.on("error", (e) => resolve({ status: 0, ms: Date.now() - t0, answerMode: "conn-error", replyLen: 0, error: String(e.message || e).slice(0, 120) }));
    req.end(body);
  });
}

function stats(values) {
  if (!values.length) return { p50: 0, p95: 0, max: 0 };
  const v = [...values].sort((a, b) => a - b);
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  return { p50: Math.round(q(0.5)), p95: Math.round(q(0.95)), max: v[v.length - 1] };
}

async function waitForServer(proc, timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (proc.exitCode !== null) throw new Error(`dev server exited early (code ${proc.exitCode})`);
    const ok = await new Promise((resolve) => {
      const req = http.get(`${BASE}/`, (res) => { res.resume(); resolve(res.statusCode === 200); });
      req.on("error", () => resolve(false));
      req.setTimeout(3000, () => { req.destroy(); resolve(false); });
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("dev server did not become ready in time");
}

(async () => {
  const { extra, loaded } = loadGeminiEnv();
  const env = { ...process.env, ...extra, RATE_LIMIT_MAX: "100000", RATE_LIMIT_HOURLY_MAX: "1000000" };
  delete env.DISABLE_LLM;
  const proc = spawn(process.execPath, [path.join(ROOT, "scripts/dev_server.js"), `--port=${PORT}`], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  proc.stdout.on("data", (d) => (serverLog += d));
  proc.stderr.on("data", (d) => (serverLog += d));

  const results = { generatedAt: new Date().toISOString(), geminiVarsLoaded: loaded, port: PORT, levels: {} };
  try {
    await waitForServer(proc);
    for (const users of [10, 30]) {
      const jobs = [];
      for (let i = 0; i < users; i++) {
        jobs.push(request(i, QUESTIONS[i % QUESTIONS.length]));
      }
      const out = await Promise.all(jobs);
      const modes = {};
      for (const r of out) modes[r.answerMode || "unknown"] = (modes[r.answerMode || "unknown"] || 0) + 1;
      const success = out.filter((r) => r.status === 200 && r.replyLen > 0).length;
      const fallback = out.filter((r) => ["extractive", "error-fallback", "no-data", "timeout", "conn-error", "rate-limited"].includes(r.answerMode)).length;
      results.levels[String(users)] = {
        users,
        success,
        successRate: Number((success / users).toFixed(4)),
        fallback,
        fallbackRate: Number((fallback / users).toFixed(4)),
        answerModes: modes,
        latencyMs: stats(out.map((r) => r.ms)),
        statuses: out.reduce((a, r) => ((a[String(r.status)] = (a[String(r.status)] || 0) + 1), a), {}),
      };
      console.log(`users=${users} success=${success}/${users} fallback=${fallback} p50=${results.levels[String(users)].latencyMs.p50}ms p95=${results.levels[String(users)].latencyMs.p95}ms modes=${JSON.stringify(modes)}`);
      // Brief cool-down between levels so free-tier RPM does not carry over.
      await new Promise((r) => setTimeout(r, 15000));
    }
  } finally {
    proc.kill("SIGTERM");
    setTimeout(() => { try { proc.kill("SIGKILL"); } catch (_) {} }, 3000).unref();
  }
  fs.mkdirSync(path.join(ROOT, "reports"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "reports/load_test_llm.json"), JSON.stringify(results, null, 2), "utf8");
  const md = [
    "# LLM-enabled Load Test", "",
    `Generated: ${results.generatedAt} · Gemini env vars loaded into test server: ${loaded} (values never printed) · Per-IP chat rate limit raised on the test server only (RATE_LIMIT_MAX=100000) so pipeline/LLM capacity is measured; production defaults unchanged.`,
    "Each virtual user = 1 simultaneous POST with a distinct x-forwarded-for; questions are open-ended (LLM path). Success = HTTP 200 + non-blank reply. Fallback = deterministic extractive/error/no-data/timeout mode (LLM throttled/timed out/unavailable).", "",
    "| Users | Success | Success rate | Fallback | Fallback rate | p50 | p95 | Max | Answer modes |", "|---:|---:|---:|---:|---:|---:|---:|---:|---|",
  ];
  for (const lvl of Object.values(results.levels)) {
    md.push(`| ${lvl.users} | ${lvl.success}/${lvl.users} | ${(lvl.successRate * 100).toFixed(1)}% | ${lvl.fallback} | ${(lvl.fallbackRate * 100).toFixed(1)}% | ${lvl.latencyMs.p50}ms | ${lvl.latencyMs.p95}ms | ${lvl.latencyMs.max}ms | ${JSON.stringify(lvl.answerModes)} |`);
  }
  fs.writeFileSync(path.join(ROOT, "docs/load_test_llm.md"), md.join("\n") + "\n", "utf8");
  console.log("wrote reports/load_test_llm.json and docs/load_test_llm.md");
})().catch((e) => { console.error("FATAL", String((e && e.message) || e).slice(0, 300)); process.exit(2); });
