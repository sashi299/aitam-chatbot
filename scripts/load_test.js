#!/usr/bin/env node
"use strict";

// Zero-dependency load test for the local chatbot.
//
//   node scripts/dev_server.js
//   node scripts/load_test.js [--users 30] [--requests 120] [--port 8888]
//
// Sends realistic AITAM questions (English/Telugu/Tanglish) with 30 virtual
// users. Each user gets a unique X-Forwarded-For so the per-IP rate limiter
// does not turn the test into a 429 storm.
//
// Writes reports/load_test.json and exits 1 when:
//   - error rate > 2%
//   - any successful (2xx) response has a blank reply
//   - p95 latency > 12000 ms

const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..");
const REPORT_DIR = path.join(REPO_ROOT, "reports");
const REPORT_FILE = path.join(REPORT_DIR, "load_test.json");
const SLOW_MS = 10000;
const P95_LIMIT_MS = 12000;
const ERROR_RATE_LIMIT_PCT = 2;

const QUESTIONS = [
  "What is the B.Tech CSE fee structure for 2026-27?",
  "Show me the AR-25 CSE Data Science syllabus.",
  "When is the next semester exam timetable released?",
  "What is the hostel fee for an AC room in the boys hostel?",
  "Which bus routes run from Srikakulam to AITAM?",
  "What are the placement packages for CSE students?",
  "How do I get admission through EAPCET counselling?",
  "కళాశాల ఫీజు ఎంత?",
  "ప్లేస్మెంట్ వివరాలు చెప్పండి",
  "పరీక్షల టైమ్ టేబుల్ ఎప్పుడు వస్తుంది?",
  "CSE fee entha undi?",
  "Hostel lo AC room fee entha?",
  "Exam timetable eppudu vastundi?",
  "Show previous question papers for the ADS subject.",
  "What is the contact number of the AITAM admissions office?",
];

function parseArgs(argv) {
  const args = {
    users: 30,
    requests: 120,
    port: Number(process.env.PORT) || 8888,
    timeoutMs: 30000,
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const [name, inline] = arg.includes("=") ? arg.split(/=(.*)/s) : [arg, null];
    const next = () => (inline !== null ? inline : argv[++i]);
    if (name === "--users") args.users = Number(next());
    else if (name === "--requests") args.requests = Number(next());
    else if (name === "--port") args.port = Number(next());
    else if (name === "--timeout") args.timeoutMs = Number(next());
  }
  if (!Number.isInteger(args.users) || args.users < 1) args.users = 30;
  if (!Number.isInteger(args.requests) || args.requests < 1) args.requests = 120;
  if (!Number.isInteger(args.port) || args.port < 1 || args.port > 65535) args.port = 8888;
  if (!Number.isFinite(args.timeoutMs) || args.timeoutMs < 1000) args.timeoutMs = 30000;
  return args;
}

const args = parseArgs(process.argv);
const BASE_URL = `http://127.0.0.1:${args.port}`;
const CHAT_URL = `${BASE_URL}/.netlify/functions/chat`;

function uniqueIp(userIndex) {
  const n = userIndex + 1;
  return `10.20.${Math.floor(n / 250) % 250}.${n % 250}`;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function formatTable(rows) {
  const width = Math.max(...rows.map(([label]) => label.length), 4);
  const lines = [`${"Metric".padEnd(width)}  Value`];
  lines.push(`${"-".repeat(width)}  ${"-".repeat(24)}`);
  for (const [label, value] of rows) lines.push(`${label.padEnd(width)}  ${value}`);
  return lines.join("\n");
}

async function main() {
  const startedAt = new Date();
  const startMs = Date.now();
  const statusCounts = {};
  const latencies = [];
  const failures = [];
  let blankReplies = 0;
  let slowOver10s = 0;
  let errorCount = 0;
  let completed = 0;

  const total = args.requests;
  const workerCount = Math.min(args.users, total);
  let cursor = 0;

  async function runOne(requestIndex, userIndex) {
    const question = QUESTIONS[requestIndex % QUESTIONS.length];
    const payload = { messages: [{ role: "user", content: question }] };
    const headers = {
      "Content-Type": "application/json",
      "X-Forwarded-For": uniqueIp(userIndex),
      "User-Agent": `AITAM-load-test/1.0 (user-${userIndex + 1})`,
      Origin: BASE_URL,
    };

    const requestStart = performance.now();
    let status = "network_error";
    let data = null;
    let parseError = null;
    let networkError = "";
    try {
      const res = await fetch(CHAT_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(args.timeoutMs),
      });
      status = String(res.status);
      const text = await res.text();
      try {
        data = JSON.parse(text);
      } catch (_) {
        parseError = "invalid_json";
      }
    } catch (err) {
      networkError = err && err.name === "TimeoutError" ? "timeout" : "fetch_failed";
      status = "network_error";
    }
    const latency = performance.now() - requestStart;

    completed += 1;
    statusCounts[status] = (statusCounts[status] || 0) + 1;
    latencies.push(latency);
    if (latency > SLOW_MS) slowOver10s += 1;

    const numericStatus = Number(status);
    const is2xx = numericStatus >= 200 && numericStatus < 300;
    const isError = !is2xx || Boolean(parseError);
    if (isError) {
      errorCount += 1;
      failures.push({
        request: requestIndex + 1,
        user: userIndex + 1,
        status,
        latencyMs: round1(latency),
        question,
        error: networkError || parseError || (data && data.error) || "",
      });
    }

    const reply = data && typeof data.reply === "string" ? data.reply.trim() : "";
    if (is2xx && !reply) {
      blankReplies += 1;
      failures.push({
        request: requestIndex + 1,
        user: userIndex + 1,
        status,
        latencyMs: round1(latency),
        question,
        error: "blank_reply",
      });
    }
  }

  async function worker(userIndex) {
    for (;;) {
      const index = cursor++;
      if (index >= total) return;
      await runOne(index, userIndex);
    }
  }

  const workers = [];
  for (let i = 0; i < workerCount; i++) workers.push(worker(i));
  await Promise.all(workers);

  const durationMs = Date.now() - startMs;
  const sorted = [...latencies].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  const latency = {
    min: round1(sorted[0] || 0),
    avg: round1(sorted.length ? sum / sorted.length : 0),
    p50: round1(percentile(sorted, 50)),
    p95: round1(percentile(sorted, 95)),
    max: round1(sorted[sorted.length - 1] || 0),
  };
  const errorRatePct = completed ? (errorCount / completed) * 100 : 0;
  const pass =
    errorRatePct <= ERROR_RATE_LIMIT_PCT && blankReplies === 0 && latency.p95 <= P95_LIMIT_MS;

  const summary = {
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    baseUrl: CHAT_URL,
    config: {
      users: args.users,
      workers: workerCount,
      requests: total,
      timeoutMs: args.timeoutMs,
    },
    durationMs,
    throughputRps: round1(durationMs > 0 ? (completed / durationMs) * 1000 : 0),
    totalRequests: completed,
    statusCounts,
    errorCount,
    errorRatePct: round1(errorRatePct),
    blankReplies,
    slowOver10s,
    latencyMs: latency,
    pass,
    thresholds: {
      maxErrorRatePct: ERROR_RATE_LIMIT_PCT,
      blankRepliesAllowed: 0,
      maxP95Ms: P95_LIMIT_MS,
    },
    questions: QUESTIONS,
    failures: failures.slice(0, 100),
  };

  try {
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    fs.writeFileSync(REPORT_FILE, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  } catch (err) {
    console.error(`Could not write ${REPORT_FILE}: ${err && err.message ? err.message : err}`);
  }

  const rows = [
    ["Target", CHAT_URL],
    ["Virtual users", String(args.users)],
    ["Requests", String(completed)],
    ["Duration", `${(durationMs / 1000).toFixed(1)}s`],
    ["Throughput", `${summary.throughputRps} req/s`],
    ["Status codes", JSON.stringify(statusCounts)],
    ["Errors", `${errorCount} (${summary.errorRatePct}%)`],
    ["Blank replies", String(blankReplies)],
    ["Slow >10s", String(slowOver10s)],
    ["p50", `${latency.p50} ms`],
    ["p95", `${latency.p95} ms`],
    ["max", `${latency.max} ms`],
    ["Report", REPORT_FILE],
  ];
  console.log(formatTable(rows));
  if (failures.length) {
    console.log("\nSample failures:");
    for (const failure of failures.slice(0, 5)) {
      console.log(
        `  #${failure.request} user ${failure.user} ${failure.status} ${failure.latencyMs}ms - ${failure.error || "error"}`
      );
    }
  }
  console.log(`\nResult: ${pass ? "PASS" : "FAIL"}`);

  process.exitCode = pass ? 0 : 1;
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
