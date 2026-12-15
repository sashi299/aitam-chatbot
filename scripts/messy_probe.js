/**
 * Final messy-query evaluation (deterministic, LLM off, no DATABASE_URL):
 *  - 150 messy queries: 25 base questions x 6 transforms (plain, typo,
 *    joined-words, voice filler, Tanglish suffix, caps/punctuation)
 *  - 40 Telugu/Tanglish: 20 Telugu-script + 20 Tanglish
 * Pass proxy (reported honestly): non-blank reply whose mode is not
 * "no-data". Clarify counts as substantive (bot asked the right slot).
 * Writes reports/messy_probe.json with full failure list.
 */
delete process.env.LLM_API_KEY;
delete process.env.GEMINI_API_KEY;
delete process.env.GEMINI_API_KEY_2;
delete process.env.GROQ_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.DATABASE_URL;

const fs = require("fs");
const path = require("path");
const { handler } = require("../netlify/functions/chat.js");

const BASES = [
  "btech fees at aitam",
  "hostel facilities",
  "bus timings transport",
  "who is cse hod",
  "who is principal of aitam",
  "cse 3-2 syllabus subjects list",
  "cse dbms question papers",
  "mfcs question papers",
  "cse faculty list",
  "ece hod email address",
  "placement statistics packages",
  "library timings and books",
  "btech admission eligibility criteria",
  "scholarships available for students",
  "exam timetable semester",
  "cse intake seats number",
  "who is mechanical hod",
  "library facilities books available",
  "canteen food facilities hostel",
  "naac accreditation grade autonomous status",
  "silver jubilee celebrations",
  "bus routes transport villages",
  "hostel rooms mess food facilities",
  "who is eee hod",
  "mca fees courses offered",
];

function typo(q) {
  const words = q.split(" ");
  let best = -1;
  let bestLen = 3;
  words.forEach((w, i) => {
    if (w.length > bestLen && /[aeiou]/i.test(w)) { best = i; bestLen = w.length; }
  });
  if (best >= 0) {
    words[best] = words[best].replace(/[aeiou]/gi, "");
    if (words[best].length < 2) words[best] = words[best] + "x";
  }
  return words.join(" ");
}
function joined(q) {
  const words = q.split(" ");
  const out = [];
  for (let i = 0; i < words.length; i += 2) {
    out.push(words[i] + (words[i + 1] || ""));
  }
  return out.join(" ");
}
const TRANSFORMS = [
  ["plain", (q) => q],
  ["typo", typo],
  ["joined", joined],
  ["voice", (q) => `please tell me ${q} please cheppandi`],
  ["tanglish", (q) => `${q} gurinchi konchem cheppandi`],
  ["caps", (q) => `${q.toUpperCase()} !!!`],
];

const TELUGU_SCRIPT = [
  "సిఎస్ఇ హెచ్ఓడి ఎవరు",
  "బీటెక్ ఫీజు ఎంత",
  "హాస్టల్ సదుపాయాలు ఏమిటి",
  "కాలేజ్ ప్రిన్సిపాల్ ఎవరు",
  "సిఎస్ఇ 3-2 సిలబస్ సబ్జెక్టులు",
  "డిబిఎంఎస్ ప్రశ్నాపత్రాలు",
  "ఎంఎఫ్సిఎస్ పేపర్లు కావాలి",
  "బస్సు టైమింగ్స్ చెప్పండి",
  "ఈసీఈ హెచ్ఓడి ఇమెయిల్",
  "ప్లేస్‌మెంట్స్ గణాంకాలు",
  "లైబ్రరీ టైమింగ్స్",
  "అడ్మిషన్ అర్హతలు బీటెక్",
  "స్కాలర్‌షిప్ వివరాలు",
  "పరీక్ష టైమ్‌టేబుల్",
  "మెకానికల్ హెచ్ఓడి ఎవరు",
  "సిఎస్ఇ ఇంటేక్ సీట్లు ఎన్ని",
  "క్యాంటీన్ సదుపాయాలు",
  "నాక్ గ్రేడ్ అక్రిడిటేషన్",
  "సిల్వర్ జూబ్లీ వేడుకలు",
  "ఎంసిఏ ఫీజు ఎంత",
];
const TANGLISH = [
  "cse hod evaru",
  "btech fees entha",
  "hostel facilities emiti",
  "college principal evaru",
  "cse 3-2 syllabus subjects cheppandi",
  "dbms question papers kavali",
  "mfcs papers kavala",
  "bus timings cheppandi",
  "ece hod email enti",
  "placements stats cheppu",
  "library timings entha varaku",
  "btech admission eligibility emiti",
  "scholarship details cheppandi",
  "exam timetable eppudu",
  "mechanical hod evaru sir",
  "cse intake seats enni",
  "canteen food ela untundi",
  "naac grade entha aitam",
  "silver jubilee celebrations gurinchi cheppandi",
  "mca fees entha",
];

async function ask(q) {
  const ev = {
    httpMethod: "POST",
    headers: {
      origin: "https://aitam-chatbot.vercel.app",
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113." + (Math.floor(Math.random() * 200) + 10),
    },
    body: JSON.stringify({ messages: [{ role: "user", content: q }] }),
  };
  const r = await handler(ev);
  return JSON.parse(r.body);
}

async function runSection(name, items) {
  const results = [];
  for (const item of items) {
    const q = typeof item === "string" ? item : item.q;
    const tag = typeof item === "string" ? "" : item.tag;
    try {
      const b = await ask(q);
      const reply = String(b.reply || "");
      const blank = !reply.trim();
      const nodata = b.answerMode === "no-data";
      results.push({ q, tag, mode: b.answerMode || null, blank, nodata, pass: !blank && !nodata, head: reply.replace(/\s+/g, " ").slice(0, 120) });
    } catch (e) {
      results.push({ q, tag, mode: "error", blank: true, nodata: false, pass: false, head: String((e && e.message) || e).slice(0, 120) });
    }
  }
  const passed = results.filter((r) => r.pass).length;
  console.log(`${name}: ${passed}/${results.length}`);
  results.filter((r) => !r.pass).forEach((r) => console.log(`  FAIL [${r.mode}] ${r.tag} ${r.q} :: ${r.head}`));
  return results;
}

(async () => {
  const messyItems = [];
  for (const base of BASES) {
    for (const [tag, fn] of TRANSFORMS) messyItems.push({ q: fn(base), tag });
  }
  const messy = await runSection("MESSY-150", messyItems);
  const telugu = await runSection("TELUGU-SCRIPT-20", TELUGU_SCRIPT);
  const tanglish = await runSection("TANGLISH-20", TANGLISH);
  const report = {
    generatedAt: new Date().toISOString(),
    messy: { total: messy.length, pass: messy.filter((r) => r.pass).length, fails: messy.filter((r) => !r.pass) },
    teluguScript: { total: telugu.length, pass: telugu.filter((r) => r.pass).length, fails: telugu.filter((r) => !r.pass) },
    tanglish: { total: tanglish.length, pass: tanglish.filter((r) => r.pass).length, fails: tanglish.filter((r) => !r.pass) },
  };
  report.total = report.messy.total + report.teluguScript.total + report.tanglish.total;
  report.passed = report.messy.pass + report.teluguScript.pass + report.tanglish.pass;
  fs.writeFileSync(path.join(__dirname, "..", "reports", "messy_probe.json"), JSON.stringify(report, null, 2));
  console.log(`TOTAL ${report.passed}/${report.total}`);
  console.log("wrote reports/messy_probe.json");
})().catch((e) => { console.error(e); process.exit(1); });
