/**
 * Phase 6 live probe against the production deployment (real LLM on).
 *
 * Usage:
 *   node scripts/live_probe.js            # acceptance set + link checks
 *   node scripts/live_probe.js --load 30  # + N concurrent users load test
 *
 * Writes reports/live_probe.json. Origin header mimics the real frontend.
 */
const fs = require("fs");
const path = require("path");

const BASE = process.env.LIVE_BASE || "https://aitam-chatbot.vercel.app";
const LOAD_N = (() => {
  const i = process.argv.indexOf("--load");
  return i >= 0 ? parseInt(process.argv[i + 1] || "10", 10) : 0;
})();

async function ask(messages, timeoutMs = 45000) {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}/api/chat`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://aitam-chatbot.vercel.app",
      },
      body: JSON.stringify({ messages: messages.map((content) => ({ role: "user", content })) }),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch (_) {}
    return { status: res.status, ms: Date.now() - t0, body: body || { reply: text.slice(0, 300) } };
  } catch (err) {
    return { status: 0, ms: Date.now() - t0, body: { reply: "", error: String(err && err.message || err) } };
  } finally {
    clearTimeout(timer);
  }
}

async function headOk(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(url, { method: "HEAD", redirect: "follow", signal: ctrl.signal });
    return res.status;
  } catch (_) {
    try {
      const res = await fetch(url, { method: "GET", redirect: "follow", signal: ctrl.signal });
      return res.status;
    } catch (e) {
      return 0;
    }
  } finally {
    clearTimeout(timer);
  }
}

const QUESTIONS = [
  { section: "acceptance", q: ["dr b kiran kumar"] },
  { section: "acceptance", q: ["dr b kiran kumar", "subjects"] },
  { section: "acceptance", q: ["dr b kiran kumar", "papers"] },
  { section: "acceptance", q: ["కిరణ్ కుమార్"] },
  { section: "oneword", q: ["faculty"] },
  { section: "oneword", q: ["hod"] },
  { section: "oneword", q: ["dbms"] },
  { section: "oneword", q: ["silver jubilee"] },
  { section: "papers", q: ["CSE 3-2 DBMS question papers"] },
  { section: "papers", q: ["fos question papers"] },
  { section: "syllabus", q: ["CSE 3-2 syllabus subjects list"] },
  { section: "facts", q: ["Who is the principal of AITAM?"] },
  { section: "facts", q: ["B.Tech fees at AITAM"] },
  { section: "facts", q: ["What is the fee for CSE B.Tech?"] },
  { section: "facts", q: ["hostel facilities"] },
  { section: "telugu", q: ["cse hod evaru, fees entha"] },
  { section: "compound", q: ["who teaches DBMS in CSE 3-2 and where is last year paper"] },
];

function p95(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(0.95 * s.length))];
}

async function main() {
  const results = [];
  const latencies = [];
  const urlsToCheck = new Set();
  for (const item of QUESTIONS) {
    const r = await ask(item.q);
    latencies.push(r.ms);
    const b = r.body || {};
    const urls = [...(b.sources || []).map((s) => s.url), ...(b.papers || []).map((p) => p.url || p.pdfUrl)];
    urls.filter(Boolean).forEach((u) => urlsToCheck.add(u));
    const replyUrls = String(b.reply || "").match(/https?:\/\/[^\s)"'\]]+/g) || [];
    replyUrls.forEach((u) => urlsToCheck.add(u.replace(/[.,;:]+$/, "")));
    results.push({
      section: item.section,
      q: item.q[item.q.length - 1],
      history: item.q.length > 1 ? item.q.slice(0, -1) : undefined,
      httpStatus: r.status,
      ms: r.ms,
      answerMode: b.answerMode,
      confidence: b.confidence,
      blank: !String(b.reply || "").trim(),
      sources: (b.sources || []).length,
      papers: (b.papers || []).length,
      clarify: b.clarify ? b.clarify.question : null,
      replyHead: String(b.reply || "").slice(0, 240),
    });
    console.log(`${item.section} | ${item.q[item.q.length - 1]} -> HTTP ${r.status} ${r.ms}ms mode=${b.answerMode} src=${(b.sources || []).length} papers=${(b.papers || []).length}`);
  }

  // Link checks on every unique URL the bot handed out.
  const linkChecks = [];
  for (const url of urlsToCheck) {
    const status = await headOk(url);
    linkChecks.push({ url, status, ok: status >= 200 && status < 400 });
  }
  const badLinks = linkChecks.filter((l) => !l.ok);

  const report = {
    generatedAt: new Date().toISOString(),
    base: BASE,
    questions: results,
    latencyMs: { p95: p95(latencies), max: Math.max(...latencies, 0), samples: latencies.length },
    blanks: results.filter((r) => r.blank).length,
    noData: results.filter((r) => r.answerMode === "no-data").map((r) => r.q),
    linkChecks: { total: linkChecks.length, bad: badLinks },
  };

  if (LOAD_N > 0) {
    const loadQs = ["CSE HOD email", "DBMS question papers", "hostel fees", "faculty", "principal", "B.Tech courses intake"];
    const t0 = Date.now();
    const loadResults = await Promise.all(
      Array.from({ length: LOAD_N }, (_, i) => ask([loadQs[i % loadQs.length]]))
    );
    const lms = loadResults.map((r) => r.ms);
    report.load = {
      users: LOAD_N,
      wallMs: Date.now() - t0,
      p95Ms: p95(lms),
      errors: loadResults.filter((r) => r.status === 0 || r.status >= 500).length,
      rateLimited: loadResults.filter((r) => r.status === 429).length,
      blanks: loadResults.filter((r) => !String(r.body.reply || "").trim()).length,
      statuses: loadResults.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {}),
    };
    console.log(`LOAD ${LOAD_N} users: p95=${report.load.p95Ms}ms errors=${report.load.errors} 429=${report.load.rateLimited} blanks=${report.load.blanks}`);
  }

  fs.mkdirSync(path.join(__dirname, "..", "reports"), { recursive: true });
  fs.writeFileSync(path.join(__dirname, "..", "reports", "live_probe.json"), JSON.stringify(report, null, 2));
  console.log(`p95=${report.latencyMs.p95}ms blanks=${report.blanks} badLinks=${badLinks.length}/${linkChecks.length}`);
  console.log("wrote reports/live_probe.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
