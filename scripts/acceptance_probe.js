/**
 * Phase 5 acceptance probe (local, deterministic — LLM disabled).
 *
 * Exercises the chat handler end-to-end for:
 *  A. The exact acceptance scenario (Kiran Kumar name forms + follow-ups).
 *  B. One-word inputs (faculty, hod, fos question papers, dbms, principal,
 *     fees, hostel, bus, placements, silver jubilee).
 *  C. 30 deterministically sampled faculty queried by full name.
 *  D. Telugu-script / Tanglish queries.
 *  E. Complex multi-part questions.
 *
 * Writes reports/acceptance_probe.json. Failures are reported, never hidden;
 * this script always exits 0 (it is a measurement harness, not a gate gate).
 */
process.env.LLM_API_KEY = process.env.LLM_API_KEY && process.env.LLM_API_KEY.includes("disabled") ? "" : process.env.LLM_API_KEY;
delete process.env.LLM_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.GROQ_API_KEY;

const fs = require("fs");
const path = require("path");
const { handler } = require("../netlify/functions/chat.js");

let ipc = 0;
async function ask(messages) {
  ipc += 1;
  const ev = {
    httpMethod: "POST",
    headers: {
      origin: "https://aitam-chatbot.vercel.app",
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${ipc % 250}`,
    },
    body: JSON.stringify({ messages: messages.map((content) => ({ role: "user", content })) }),
  };
  const r = await handler(ev);
  try {
    return JSON.parse(r.body);
  } catch (_) {
    return { answerMode: "http-" + r.statusCode, reply: String(r.body || "").slice(0, 200) };
  }
}

// Deterministic PRNG (mulberry32) so the faculty sample is reproducible.
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const results = [];
function record(section, name, ok, detail, extra) {
  results.push({ section, name, ok: Boolean(ok), detail: String(detail || ""), ...(extra || {}) });
}

const plausible = (n) =>
  n &&
  !/^(of|the|and|in|on|for|to)\b/i.test(n) &&
  !/\b(refereed|journal|title\s+of|year\s+of)\b/i.test(n) &&
  n.split(/\s+/).filter((t) => /[A-Za-z]{2,}/.test(t) && !/\d/.test(t)).length <= 5;

async function main() {
  // ---- A. Exact acceptance scenario ----
  const persons = ["dr b kiran kumar", "kiran kumar sir", "B Kiran Kumar cse", "కిరణ్ కుమార్"];
  for (const q of persons) {
    const b = await ask([q]);
    const resolved = b.answerMode === "entity" && /Kiran Kumar/.test(b.reply || "");
    const clarified = b.answerMode === "clarify" && /Kiran Kumar/.test(JSON.stringify(b.clarify || {}));
    record("A-acceptance", q, resolved || clarified, `mode=${b.answerMode} resolved=${resolved} clarified=${clarified}`);
  }
  {
    const b = await ask(["dr b kiran kumar", "subjects"]);
    const listsAreas = /areas of interest/i.test(b.reply || "") && /Formal Languages|Compiler Design|Operating Systems/.test(b.reply || "");
    const honestNoAlloc = /does not publish|not the same as|not.*allocation/i.test(b.reply || "");
    record("A-acceptance", "follow-up: subjects", listsAreas && honestNoAlloc, `mode=${b.answerMode} areas=${listsAreas} honest=${honestNoAlloc}`);
  }
  {
    const b = await ask(["dr b kiran kumar", "papers"]);
    const asksSlot = /semester/i.test(b.reply || "") && (b.answerMode === "clarify" || (b.clarify && b.clarify.buttons && b.clarify.buttons.length));
    record("A-acceptance", "follow-up: papers", asksSlot, `mode=${b.answerMode} asksSlot=${asksSlot} reply=${String(b.reply || "").slice(0, 120)}`);
  }

  // ---- B. One-word / shorthand inputs ----
  const oneWord = ["faculty", "hod", "fos question papers", "dbms", "principal", "fees", "hostel", "bus", "placements", "silver jubilee"];
  for (const q of oneWord) {
    const b = await ask([q]);
    const ok = !!(b.reply && String(b.reply).trim()) && b.answerMode !== "no-data" && (b.sources || []).length >= 0;
    record("B-oneword", q, ok && b.answerMode !== "no-data", `mode=${b.answerMode} sources=${(b.sources || []).length} papers=${(b.papers || []).length}`);
  }

  // ---- C. 30 sampled faculty by full name ----
  const entities = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "kb", "entities.json"), "utf8"));
  const faculty = (entities.faculty || []).filter((f) => plausible(f.name));
  const rnd = mulberry32(20261215);
  const sample = [];
  const seen = new Set();
  while (sample.length < 30 && seen.size < faculty.length) {
    const f = faculty[Math.floor(rnd() * faculty.length)];
    if (seen.has(f.name)) continue;
    seen.add(f.name);
    sample.push(f);
  }
  let cPass = 0;
  for (const f of sample) {
    const b = await ask([f.name]);
    const isPerson = b.answerMode === "entity";
    const btnVals = ((b.clarify && b.clarify.buttons) || []).map((x) => x.value);
    const ambOk = b.answerMode === "clarify" && f.employeeId && btnVals.includes(f.employeeId);
    const ok = isPerson || ambOk;
    if (ok) cPass += 1;
    record("C-faculty30", f.name, ok, `mode=${b.answerMode} dept=${f.department}`);
  }
  record("C-faculty30-summary", `${cPass}/${sample.length} sampled faculty resolve or clarify to self`, cPass === sample.length, `${cPass}/${sample.length}`);

  // ---- D. Telugu script / Tanglish ----
  const tanglish = [
    "fees entha",
    "hostel gurinchi cheppu",
    "cse hod evaru",
    "dbms question papers kavali",
    "principal evaru",
    "bus timings",
    "placements gurinchi",
    "కిరణ్ కుమార్ సార్",
    "ఫీజు ఎంత",
    "హాస్టల్ సౌకర్యాలు",
  ];
  for (const q of tanglish) {
    const b = await ask([q]);
    const ok = !!(b.reply && String(b.reply).trim()) && b.answerMode !== "no-data";
    record("D-telugu", q, ok, `mode=${b.answerMode}`);
  }

  // ---- E. Complex multi-part ----
  const complex = [
    "who teaches DBMS in CSE 3-2 and where is last year paper",
    "CSE 3-2 DBMS previous papers and syllabus units",
    "principal email and CSE HOD email",
    "show me the CSE faculty list and the HOD",
  ];
  for (const q of complex) {
    const b = await ask([q]);
    const ok = !!(b.reply && String(b.reply).trim()) && b.answerMode !== "no-data" && b.answerMode !== "blank";
    record("E-complex", q, ok, `mode=${b.answerMode} papers=${(b.papers || []).length} sources=${(b.sources || []).length}`);
  }

  const bySection = {};
  for (const r of results) {
    bySection[r.section] = bySection[r.section] || { pass: 0, total: 0 };
    bySection[r.section].total += 1;
    if (r.ok) bySection[r.section].pass += 1;
  }
  const totalPass = results.filter((r) => r.ok).length;
  const report = {
    generatedAt: new Date().toISOString(),
    deterministic: true,
    llmEnabled: false,
    totalPass,
    totalAll: results.length,
    bySection,
    failures: results.filter((r) => !r.ok),
    results,
  };
  fs.mkdirSync(path.join(__dirname, "..", "reports"), { recursive: true });
  fs.writeFileSync(path.join(__dirname, "..", "reports", "acceptance_probe.json"), JSON.stringify(report, null, 2));
  for (const [k, v] of Object.entries(bySection)) console.log(`${k}: ${v.pass}/${v.total}`);
  console.log(`TOTAL ${totalPass}/${results.length}`);
  console.log("wrote reports/acceptance_probe.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
