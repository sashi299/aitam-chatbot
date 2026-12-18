#!/usr/bin/env node
/*
 * Build the AITAM knowledge base from data/crawl/{pages,pdfs}.json.
 *
 * Outputs:
 *   data/kb/pages.json          full page records (for full-page reading)
 *   data/kb/cards.json          page cards (summary/entities/questions/synonyms)
 *   data/kb/docs.json           separate PDF document index (chunks)
 *   data/kb/entities.json       faculty/programs/departments/leadership/contacts/facts
 *   data/kb/index.json          precomputed BM25 postings + dense hashed embeddings
 *   data/kb/sitemap.txt         compact website site map for the router prompt
 *   data/kb/MANIFEST.json       build statistics + quality flags
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const T = require("../netlify/functions/lib/text.js");
const { validateKb } = require("./lib/kb_quality");

const ROOT = path.resolve(__dirname, "..");
const CRAWL = path.join(ROOT, "data", "crawl");
const OUT = path.join(ROOT, "data", "kb");
const LEGACY = path.join(ROOT, "data", "college_data.json");

const EMBED_DIM = 384;
const MAX_PDF_CHUNKS = 12;
const PDF_CHUNK_WORDS = 550;
const PDF_CHUNK_OVERLAP = 90;

const NOW = new Date().toISOString();

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (_) {
    return fallback;
  }
}

function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj));
}

function sha1(s) {
  return crypto.createHash("sha1").update(String(s)).digest("hex");
}

function compact(s, n = 260) {
  let t = String(s || "").replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "), cut.lastIndexOf(", "));
  return (end > n * 0.55 ? cut.slice(0, end + 1) : cut).trim() + "…";
}

function cleanPageText(p) {
  let t = String(p.text || "").replace(/\uFFFD/g, "'").replace(/\s+/g, " ").trim();
  // Drop the repeated title / breadcrumb prefix where possible.
  const title = String(p.title || "").replace(/\s+/g, " ").trim();
  if (title && t.toLowerCase().startsWith(title.toLowerCase())) t = t.slice(title.length).trim();
  t = t.replace(/^(Home\s+|Quick Links\s+|Aitam \| Tekkali\s+)+/i, "").trim();
  return t;
}

function sectionLabel(section) {
  const labels = {
    admissions: "Admissions", fees: "Fees", programs: "Programs", departments: "Departments",
    faculty: "Faculty", leadership: "Leadership", placements: "Placements", hostel: "Hostel",
    transport: "Transport", library: "Library", facilities: "Facilities", contact: "Contact",
    examinations: "Examinations", circulars: "Circulars & Notices", accreditation: "Accreditation & Approvals",
    research: "Research", campus: "Campus Life", governance: "Governance & IQAC", about: "About AITAM",
    downloads: "Downloads", syllabus: "Syllabus & Regulations", results: "Results", general: "General",
    "question-papers": "Question Papers",
  };
  return labels[section] || "General";
}

function pageSlug(url) {
  try {
    const u = new URL(url);
    let p = decodeURIComponent(u.pathname || "/").replace(/^\/+|\/+$/g, "");
    if (!p) p = "home";
    p = p.replace(/\.php$/i, "").replace(/\.html?$/i, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/-+/g, "-").toLowerCase();
    return (u.hostname.startsWith("exams.") ? "exams-" : "") + p.slice(0, 90);
  } catch (_) {
    return "page-" + sha1(url).slice(0, 8);
  }
}

function makePageId(url, used) {
  let base = "web:" + pageSlug(url);
  let id = base;
  let i = 2;
  while (used.has(id)) id = `${base}-${i++}`;
  used.add(id);
  return id;
}

function makePdfId(url, used) {
  let name = "doc";
  try {
    name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "doc").replace(/\.pdf$/i, "");
  } catch (_) {}
  name = name.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/-+/g, "-").toLowerCase().slice(0, 70);
  let base = "pdf:" + (name || sha1(url).slice(0, 8));
  let id = base;
  let i = 2;
  while (used.has(id)) id = `${base}-${i++}`;
  used.add(id);
  return id;
}

const DEPT_NAMES = {
  cse: "Computer Science & Engineering (CSE)",
  ece: "Electronics & Communication Engineering (ECE)",
  eee: "Electrical & Electronics Engineering (EEE)",
  mech: "Mechanical Engineering (ME)",
  civil: "Civil Engineering (CIVIL)",
  it: "Information Technology (IT)",
  csm: "CSE (Artificial Intelligence & Machine Learning) (CSM)",
  csd: "CSE (Data Science) (CSD)",
  csc: "CSE (Cyber Security) (CSC)",
  bsh: "Basic Sciences & Humanities (BSH)",
  mba: "Management Studies (MBA)",
  mca: "Computer Applications (MCA)",
  bba: "Business Administration (BBA)",
  bca: "Computer Applications (BCA)",
  diploma: "Diploma / Polytechnic",
  general: "General",
};

function deptFromUrl(url) {
  const low = String(url).toLowerCase();
  if (/civil/.test(low)) return "civil";
  if (/mech/.test(low)) return "mech";
  if (/ece/.test(low)) return "ece";
  if (/eee/.test(low)) return "eee";
  if (/\bitfaculty|it\.php|information-technology/.test(low)) return "it";
  if (/csdfaculty|csd\.php/.test(low)) return "csd";
  if (/cscfaculty|csc\.php/.test(low)) return "csc";
  if (/csmfaculty|csm\.php/.test(low)) return "csm";
  if (/csefaculty|cse\.php/.test(low)) return "cse";
  if (/bshfaculty|bsh\.php/.test(low)) return "bsh";
  if (/mbafaculty|mba\.php|managementstudies/.test(low)) return "mba";
  if (/bcafaculty|bca\.php/.test(low)) return "bca";
  if (/bbafaculty|bba\.php/.test(low)) return "bba";
  if (/mcafaculty|mca\.php|computerapplications/.test(low)) return "mca";
  if (/diploma|polytechnic/.test(low)) return "diploma";
  return "";
}

function normKey(s) {
  return String(s || "").toLowerCase().replace(/[^a-z]/g, "");
}

function branchLabel(dept) {
  return {
    cse: "CSE", ece: "ECE", eee: "EEE", mech: "ME", civil: "CIVIL", it: "IT",
    csm: "CSM (AI & ML)", csd: "CSD (Data Science)", csc: "CSC (Cyber Security)",
    bsh: "BSH", mba: "MBA", mca: "MCA", bba: "BBA", bca: "BCA", diploma: "Diploma",
  }[dept] || dept.toUpperCase();
}

function extractEmails(text) {
  return [...new Set((String(text).match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []).map((s) => s.toLowerCase()))].slice(0, 12);
}

function extractPhones(text) {
  const out = [];
  const re = /(?:\+?91[\s-]?)?(?:0?\(?)?([6-9]\d{2,4})[)\s-]?(\d{3,4})[\s-]?(\d{3,4})/g;
  let m;
  while ((m = re.exec(String(text))) !== null) {
    const digits = (m[1] + m[2] + m[3]).replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 12) out.push(digits.slice(-10));
    if (out.length >= 10) break;
  }
  return [...new Set(out)];
}

function extractDates(text) {
  const out = [...String(text).matchAll(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)].map((m) => `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`);
  const out2 = [...String(text).matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})\b/g)].map((m) => {
    const d = Number(m[1]), mo = Number(m[2]);
    if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12) return `${m[3]}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return "";
  });
  return [...new Set([...out, ...out2].filter(Boolean))].slice(0, 8);
}

function extractNames(text) {
  const out = [];
  const re = /\b(?:Dr\.?|Prof\.?|Sri\.?|Mr\.?|Mrs\.?|Ms\.?)\s*[A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*){0,3}/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const v = m[0].replace(/\s+/g, " ").trim();
    if (v.length >= 6 && v.length < 60 && !/^(Dr\.?|Prof\.?|Sri\.?|Mr\.?|Mrs\.?|Ms\.?)$/i.test(v)) out.push(v);
    if (out.length >= 30) break;
  }
  return [...new Set(out)];
}

function extractBranches(text) {
  const low = String(text).toLowerCase();
  const found = [];
  for (const [dept, aliases] of Object.entries(T.BRANCH_ALIASES)) {
    if (aliases.some((a) => a.length > 2 && new RegExp(`\\b${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(low))) {
      found.push(branchLabel(dept));
    }
  }
  return [...new Set(found)].slice(0, 8);
}

function extractKeyEntities(p, text) {
  const out = [];
  const branches = extractBranches(text);
  branches.forEach((b) => out.push(b));
  const names = extractNames(text).slice(0, 8);
  names.forEach((n) => out.push(n));
  const emails = extractEmails(text).slice(0, 3);
  emails.forEach((e) => out.push(e));
  const phones = extractPhones(text).slice(0, 3);
  phones.forEach((ph) => out.push(ph));
  const dates = extractDates(text).slice(0, 3);
  dates.forEach((d) => out.push(d));
  // Money and intake numbers are high-value facts.
  const money = [...String(text).matchAll(/(?:INR|Rs\.?|₹)\s*[:.]?\s*([\d,]{3,})/gi)].map((m) => m[1]).slice(0, 4);
  money.forEach((x) => out.push(`₹${x}`));
  const intake = [...String(text).matchAll(/\b(?:intake|seats?)\D{0,12}(\d{2,4})\b/gi)].map((m) => m[1]).slice(0, 4);
  intake.forEach((x) => out.push(`${x} seats`));
  // Roles
  const roles = ["Principal", "Director", "Chairman", "HOD", "Dean", "TPO", "Registrar"];
  roles.forEach((r) => { if (new RegExp(`\\b${r}\\b`, "i").test(text)) out.push(r); });
  return [...new Set(out)].filter(Boolean).slice(0, 16);
}

function firstSentences(text, count = 2, max = 320) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const parts = clean.match(/[^.!?]+[.!?]+/g) || [clean];
  let out = "";
  for (const p of parts) {
    if (out.length + p.length > max) break;
    out += p.trim() + " ";
    if (out.split(/[.!?]+/).filter(Boolean).length >= count) break;
  }
  return compact(out || clean, max);
}

function sectionSummary(section, p, text, entities) {
  const t = text;
  if (section === "faculty") {
    const dept = deptFromUrl(p.url);
    const n = (p.facultyEntries || []).length;
    const hod = (p.facultyEntries || []).find((f) => /hod|head/i.test(f.designation || "") && isPlausiblePersonName(f.name));
    const names = (p.facultyEntries || []).slice(0, 4).map((f) => f.name).filter(Boolean);
    return compact(`${DEPT_NAMES[dept] || p.title} faculty directory${n ? ` with ${n} listed members` : ""}${hod ? `; HOD ${hod.name}` : ""}${names.length ? `; includes ${names.join(", ")}` : ""}.`, 320);
  }
  if (section === "fees") {
    const pairs = [...t.matchAll(/(B\.?Tech|MBA|MCA|M\.?Tech|BBA|BCA|Diploma|Polytechnic)[^.]{0,80}?INR\s*:?\s*([\d,]+)/gi)].slice(0, 6).map((m) => `${m[1]} ₹${m[2]}`);
    if (pairs.length) return compact(`Fee structure: ${pairs.join("; ")}.`, 330);
  }
  if (section === "programs") {
    const branches = [...t.matchAll(/(?:B\.?\s*Tech|M\.?\s*Tech|MBA|MCA|BBA|BCA|Diploma)[^.\n]{0,100}?(?:Intake|intake)\s*(\d{2,4})/g)].map((m) => m[0]).slice(0, 5);
    if (branches.length) return compact(`${p.title}: ${branches.join("; ")}.`, 330);
  }
  if (section === "transport") {
    const routes = ["Srikakulam", "Tekkali", "Palasa", "Amadalavalasa", "Rajam", "Pathapatnam", "Narasannapeta", "Sompeta", "Palakonda"].filter((r) => t.includes(r));
    if (routes.length) return compact(`AITAM bus routes include ${routes.join(", ")}. Fleet and route/contact details are listed on this page.`, 300);
  }
  if (section === "hostel") {
    if (/boys|girls/i.test(t)) return compact(`Separate boys and girls hostels with mess, internet, water, power and warden facilities. ${firstSentences(t, 1, 180)}`, 320);
  }
  if (section === "placements") {
    const year = t.match(/\b(20\d{2})\b/);
    const placed = t.match(/(\d{2,4})\+?\s*(?:students\s*)?placed/i);
    return compact(`${year ? year[1] + " placements" : "Training & Placement Cell"}${placed ? `: ${placed[1]}+ placed` : ""}. Recruiters, packages and training details. ${firstSentences(t, 1, 170)}`, 330);
  }
  if (section === "leadership") {
    return compact(`${p.title}. ${firstSentences(t.replace(/^.*?Message\s*/i, ""), 2, 240)}`, 320);
  }
  if (section === "contact") {
    const emails = extractEmails(t).slice(0, 3);
    const phones = extractPhones(t).slice(0, 3);
    return compact(`${p.title}: key AITAM contacts${phones.length ? `, phone ${phones.join(", ")}` : ""}${emails.length ? `, email ${emails.join(", ")}` : ""}.`, 330);
  }
  if (section === "admissions") {
    return compact(`${p.title}: admission procedure, eligibility, counselling/Category-B details and quick contacts. ${firstSentences(t, 1, 180)}`, 330);
  }
  if (section === "circulars") {
    return compact(`${p.title}: latest AITAM notices/circulars with dates and PDF download links. ${firstSentences(t, 1, 160)}`, 320);
  }
  if (section === "library") {
    return compact(`${p.title}: library resources, timings, rules and digital access. ${firstSentences(t, 1, 190)}`, 320);
  }
  if (section === "departments") {
    return compact(`${p.title}: department overview, intake, HOD, programmes and faculty. ${firstSentences(t, 1, 200)}`, 330);
  }
  const meta = p.metaDescription || "";
  return compact(meta && meta.length > 30 ? meta : firstSentences(t, 2, 300), 330);
}

function sectionQuestions(section, p, entities) {
  const title = String(p.title || "").replace(/\s*\|\s*Aitam.*$/i, "").trim();
  const dept = deptFromUrl(p.url);
  const branch = dept ? branchLabel(dept) : "";
  const qs = [];
  if (section === "faculty" && dept) {
    qs.push(`Who are the faculty in ${branch}?`, `${branch} faculty names list`, `Who is the HOD of ${branch}?`, `How many faculty members are in ${branch}?`, `${branch} faculty qualifications`, `${branch} professors and associate professors`);
  } else if (section === "leadership") {
    qs.push(`Who is the ${title.replace(/message/i, "").trim() || "leader"} of AITAM?`, `${title} name and contact`, `AITAM principal director chairman details`, `Who leads AITAM?`);
  } else if (section === "fees") {
    qs.push(`What is the B.Tech fee at AITAM?`, `AITAM fee structure`, `MBA MCA M.Tech fees`, `How much is the college fee?`, `Hostel and transport fee details`);
  } else if (section === "programs") {
    qs.push(`What programs are offered at AITAM?`, `B.Tech branches and intake`, `M.Tech specializations`, `MBA MCA BBA BCA courses`, `Diploma polytechnic branches`, `How many seats in each branch?`);
  } else if (section === "departments") {
    qs.push(`What departments are there at AITAM?`, `List of departments`, `${branch || title} department details`, `Which HOD leads ${branch || "the department"}?`);
  } else if (section === "placements") {
    qs.push(`AITAM placements`, `How many students are placed?`, `Top recruiters and packages`, `Training and placement cell contact`, `Placement statistics year wise`);
  } else if (section === "hostel") {
    qs.push(`AITAM hostel facilities`, `Are there separate boys and girls hostels?`, `Hostel fee and mess details`, `Hostel rooms internet water facilities`);
  } else if (section === "transport") {
    qs.push(`AITAM bus routes`, `Which towns are covered by college buses?`, `College bus fee and contact`, `Srikakulam to AITAM bus`);
  } else if (section === "admissions") {
    qs.push(`AITAM admission process`, `How to join B.Tech at AITAM?`, `EAPCET counselling and Category-B admission`, `Admission eligibility and important dates`, `Admission contact numbers`);
  } else if (section === "contact") {
    qs.push(`AITAM contact number and email`, `College address and location`, `Principal director phone number`, `Admissions office contact`);
  } else if (section === "examinations") {
    qs.push(`AITAM exam timetable`, `Latest exam circulars`, `Results and hall tickets`, `Exam cell contact`);
  } else if (section === "circulars") {
    qs.push(`Latest AITAM circulars`, `Recent notices and announcements`, `Today's college notice`, `Exam and fee circulars`);
  } else if (section === "library") {
    qs.push(`AITAM library timings`, `Library rules and books`, `Digital library and journals`);
  } else if (section === "accreditation") {
    qs.push(`AITAM NAAC NBA accreditation`, `NIRF ranking`, `AICTE approval and autonomous status`);
  } else if (section === "about") {
    qs.push(`About AITAM`, `AITAM vision and mission`, `When was AITAM established?`, `AITAM history and campus`);
  } else {
    qs.push(`What is ${title}?`, `Tell me about ${title}`, `${title} details`, `${title} AITAM`);
  }
  if (entities && entities.length) {
    qs.push(`${title} ${entities[0]}`);
  }
  return [...new Set(qs)].slice(0, 7);
}

function multilingualQuestions(section, p, dept) {
  const branch = dept ? branchLabel(dept) : "";
  const te = [];
  const ta = [];
  if (section === "faculty" && dept) {
    te.push(`${branch} అధ్యాపకుల పేర్లు చెప్పండి`, `${branch} విభాగాధిపతి ఎవరు?`, `${branch} లో ఎంత మంది ఫ్యాకల్టీ ఉన్నారు?`);
    ta.push(`${branch} faculty names cheppandi`, `${branch} HOD evaru?`, `${branch} lo entha mandi faculty unnaru?`);
  } else if (section === "fees") {
    te.push(`కళాశాల ఫీజు ఎంత?`, `బీటెక్ ఫీజు వివరాలు చెప్పండి`, `హాస్టల్ ఫీజు ఎంత?`);
    ta.push(`college fee entha?`, `btech fees entha untundi?`, `hostel fee entha?`);
  } else if (section === "hostel") {
    te.push(`హాస్టల్ సౌకర్యాలు ఏమిటి?`, `బాలురు మరియు బాలికల హాస్టళ్లు ఉన్నాయా?`);
    ta.push(`hostel facilities ela unnayi?`, `boys girls hostels unnaya?`);
  } else if (section === "transport") {
    te.push(`కళాశాల బస్సు రూట్లు ఏమిటి?`, `శ్రీకాకుళం నుండి బస్సు ఉందా?`);
    ta.push(`college bus routes enti?`, `Srikakulam nundi bus unda?`);
  } else if (section === "placements") {
    te.push(`ప్లేస్మెంట్లు ఎలా ఉన్నాయి?`, `ఎంత మంది విద్యార్థులు ప్లేస్ అయ్యారు?`);
    ta.push(`placements ela unnayi?`, `entha mandi place ayyaru?`);
  } else if (section === "admissions") {
    te.push(`ప్రవేశ ప్రక్రియ ఏమిటి?`, `బీటెక్ అడ్మిషన్ ఎలా పొందాలి?`);
    ta.push(`admission process ela untundi?`, `btech admission ela vastundi?`);
  } else if (section === "contact") {
    te.push(`సంప్రదింపు ఫోన్ నంబర్ ఏమిటి?`, `కళాశాల చిరునామా చెప్పండి`);
    ta.push(`contact number enti?`, `college address cheppandi`);
  } else if (section === "leadership") {
    te.push(`ప్రిన్సిపాల్ ఎవరు?`, `డైరెక్టర్ పేరు చెప్పండి`);
    ta.push(`principal evaru?`, `director name cheppandi`);
  } else if (section === "departments") {
    te.push(`విభాగాలు ఏమిటి?`, `డిపార్ట్మెంట్ వివరాలు చెప్పండి`);
    ta.push(`departments enti?`, `department details cheppandi`);
  } else {
    const title = String(p.title || "").replace(/\s*\|\s*Aitam.*$/i, "").trim();
    te.push(`${title} గురించి వివరాలు చెప్పండి`, `${title} ఏమిటి?`);
    ta.push(`${title} gurinchi cheppandi`, `${title} enti?`);
  }
  return { te: [...new Set(te)].slice(0, 4), ta: [...new Set(ta)].slice(0, 4) };
}

function cardSynonyms(section, p, entities) {
  const t = T.normalizeQuery(p.title || "");
  const out = new Set();
  out.add(p.title);
  // section concept aliases
  for (const c of T.CONCEPTS) {
    if (c.section === section) c.aliases.forEach((a) => out.add(a));
  }
  for (const c of T.CONCEPTS) {
    if (c.aliases.some((a) => T.phraseIn((p.title || "") + " " + (p.text || "").slice(0, 1200), a))) {
      c.aliases.forEach((a) => out.add(a));
    }
  }
  // branch aliases mentioned in the title/url
  const dept = deptFromUrl(p.url);
  if (dept && T.BRANCH_ALIASES[dept]) T.BRANCH_ALIASES[dept].forEach((a) => out.add(a));
  // Title variants
  const title = String(p.title || "");
  const cleaned = title.replace(/\s*[|–-]\s*Aitam.*$/i, "").replace(/\s*[|–-]\s*Tekkali.*$/i, "").trim();
  if (cleaned) out.add(cleaned);
  out.add(cleaned.replace(/\s+/g, " ").toLowerCase());
  // English/Telugu/Tanglish lexical bridges
  const bridges = {
    faculty: ["అధ్యాపకులు", "faculty names", "staff list", "teachers"],
    fees: ["ఫీజు", "ఫీసు", "fee entha", "fees entha", "college fee"],
    hostel: ["హాస్టల్", "hostel facilities", "vasathi"],
    transport: ["బస్సు", "bus route", "bus fee"],
    placements: ["ప్లేస్మెంట్", "placements", "jobs", "recruiters"],
    admissions: ["ప్రవేశం", "అడ్మిషన్", "admission process"],
    contact: ["సంప్రదింపు", "ఫోన్", "contact number", "phone"],
    leadership: ["principal", "director", "chairman", "dean", "hod"],
    departments: ["విభాగాలు", "departments", "dept list"],
    programs: ["కోర్సులు", "బ్రాంచ్లు", "courses", "branches"],
    library: ["లైబ్రరీ", "library"],
    syllabus: ["సిలబస్", "syllabus", "curriculum", "regulation"],
    examinations: ["పరీక్ష", "exam", "timetable"],
    circulars: ["నోటీసు", "సర్క్యులర్", "latest notice", "circulars"],
  };
  (bridges[section] || []).forEach((x) => out.add(x));
  // Entity strings
  (entities || []).slice(0, 8).forEach((e) => out.add(e));
  // Avoid huge cards; keep useful aliases.
  return [...out].map((x) => compact(x, 90)).filter(Boolean).slice(0, 18);
}

function isGenericTitle(title) {
  const t = String(title || "").replace(/\s+/g, " ").trim();
  if (!t) return true;
  if (/^aitam\s*(\|\s*tekkali)?\.?$/i.test(t)) return true;
  if (/top engineering colleges/i.test(t)) return true;
  if (/^aitam\s*\|?\s*tekkali/i.test(t) && t.length < 22) return true;
  return false;
}

function humanSlug(url) {
  try {
    const seg = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "")
      .replace(/\.php$/i, "")
      .replace(/[_-]+/g, " ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .trim();
    return seg.replace(/\b\w/g, (c) => c.toUpperCase());
  } catch (_) {
    return "";
  }
}

function buildPages(pagesIn) {
  const used = new Set();
  const pages = [];
  const cards = [];
  const seenText = new Map();
  for (const p of pagesIn) {
    if (!p || !p.url) continue;
    const text = cleanPageText(p);
    if (text.length < 12 && !p.title) continue;
    const h = sha1(text.slice(0, 12000));
    if (text.length > 400 && seenText.has(h)) {
      // Keep the first, but retain a duplicate note for the coverage report.
      const first = seenText.get(h);
      (first.duplicates = first.duplicates || []).push(p.url);
      continue;
    }
    seenText.set(h, p);
    const section = T.sectionForUrl(p.url, p.title);
    const id = makePageId(p.url, used);
    let displayTitle = p.title || p.url;
    if (isGenericTitle(displayTitle)) {
      const heading = (p.headings || []).find((h) => h && !isGenericTitle(h));
      displayTitle = heading || humanSlug(p.url) || displayTitle;
    }
    const entities = extractKeyEntities(p, text);
    const pT = { ...p, title: displayTitle };
    const summary = sectionSummary(section, pT, text, entities);
    const qs = sectionQuestions(section, pT, entities);
    const ml = multilingualQuestions(section, pT, deptFromUrl(p.url));
    const syn = cardSynonyms(section, pT, entities);
    const fullText = [
      text,
      p.tables && p.tables.length ? "\n\nTABLES:\n" + p.tables.map((tb) => tb.rows.map((r) => r.join(" | ")).join("\n")).join("\n---\n") : "",
      p.images && p.images.length ? "\n\nIMAGES: " + p.images.filter((im) => im.alt).map((im) => im.alt).join("; ") : "",
      p.pdfLinks && p.pdfLinks.length ? "\n\nLINKED DOCUMENTS:\n" + p.pdfLinks.map((l) => `${l.label || "PDF"} (${l.url})`).join("\n") : "",
    ].filter(Boolean).join("\n").slice(0, 90000);
    const rec = {
      id, url: p.url, title: displayTitle, section,
      text: fullText,
      textChars: text.length,
      lastUpdated: p.lastUpdated || "",
      fetchedAt: p.fetchedAt || "",
      source: p.source || "crawl",
      tables: p.tables ? p.tables.length : 0,
      images: p.images ? p.images.length : 0,
      pdfLinks: p.pdfLinks ? p.pdfLinks.length : 0,
      thin: text.length < 150,
      jsRendered: Boolean(p.jsRendered),
      duplicates: p.duplicates || [],
    };
    pages.push(rec);
    cards.push({
      id, kind: "web", url: p.url, title: rec.title, section, sectionLabel: sectionLabel(section),
      summary,
      keyEntities: entities,
      questions: qs,
      questionsTe: ml.te,
      questionsTa: ml.ta,
      synonyms: syn,
      textChars: text.length,
      thin: rec.thin,
    });
  }
  return { pages, cards };
}

function isCrypticTitle(title) {
  const t = String(title || "").trim();
  if (t.length < 7) return true;
  if (/^microsoft word\b/i.test(t) && t.length < 40) return true;
  if (/^\d[\d\s./-]*$/.test(t)) return true;
  const words = t.toLowerCase().match(/[a-z]{4,}/g) || [];
  return words.length < 2;
}

/* ---------------- faculty profile PDF parsing ----------------
 * Profile PDFs are semi-structured forms, but layouts vary by department and
 * year. Extraction is therefore label-driven (never person-specific): find a
 * known label, take the window until the next known label, and keep it only
 * when non-empty. The same parser runs for every profile document.
 */
const PROFILE_STOP_RE = /(?:^|\n)\s*(?:Name|Employee ID|Designation|Department|Address|Mobile Number|Mobile|Email(?:\s*id)?|Date of Birth|Father Name|Mother Name|Reservation Category|Vidwan ID|Date of Joining(?: in the Institution)?|Academic Excellence|Qualifications?|Total Years of Experience(?:\s*\([^)]*\))?|Period|Experience|Areas? of (?:Interest|Expertise|Speciali[sz]ation)|Research Interests?|Subjects? of Interest|Academic (?:Responsibilities|Excellence)|Administrative Responsibilities|Other Responsibilities|Responsibilities|(?:Details of\s*)?Publications?|Research Publications?|Professional Achievements?|Achievements?|Awards?(?:\s*(?:&|and)\s*Honours?)?)\s*(?:[:\-]|\n)/i;

function profileTextOf(docOrText) {
  if (typeof docOrText === "string") return docOrText;
  if (docOrText && Array.isArray(docOrText.pageTexts) && docOrText.pageTexts.length) {
    return docOrText.pageTexts.join("\n");
  }
  return (docOrText && docOrText.text) || "";
}

function profileWindow(text, labelRe, maxChars) {
  const m = labelRe.exec(text);
  if (!m) return "";
  let rest = text.slice(m.index + m[0].length, m.index + m[0].length + maxChars + 1600);
  const stop = rest.search(PROFILE_STOP_RE);
  if (stop >= 0) rest = rest.slice(0, stop);
  return compact(rest, maxChars).replace(/…$/g, "").replace(/[-�]/g, "").trim();
}

const PROFILE_NAME_LABEL_RE = /(Employee\s*ID|Designation|Department|Address|Mobile\s*Number|Mobile|Email(?:\s*id)?|Date\s+of\s+Birth|Date\s+of\s+Joining|Father'?s?\s+Name|Mother'?s?\s*:?\s*Name|Mother'?s?\s*:|Reservation\s+Category|UAN\s*NO|Vidwan\s*ID|Nationality|Gender|Mailing|Category|Religion|Caste)/i;

const PROFILE_NAME_JUNK_RE = /\b(application|nationality|gender|mailing|fathers?|mothers?|design|number)\b/i;

function cleanProfileName(raw) {
  let name = String(raw || "").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  // Some profile PDFs put every field on one extracted line ("Name: Dr. X
  // Employee ID: ... Designation: ..."), and some glue fields together
  // ("PadalaEmployee ID:..."). Cut the name at the first following label.
  const labelM = PROFILE_NAME_LABEL_RE.exec(name.slice(3));
  if (labelM && labelM.index > 0) name = name.slice(0, labelM.index + 3).trim();
  // "Dr. Kiran Kumar Patro, M.E, Ph.D., MIETE" -> keep the name before the
  // first comma when what follows is a credential list.
  const comma = name.indexOf(",");
  if (comma > 3) {
    const tail = name.slice(comma + 1);
    if (/\b(ph\.?d|m\.?e\b|m\.?\s?tech|b\.?\s?tech|mba|mca|miste|miete|fie|smieee|mi\s*ete)\b/i.test(tail)) {
      name = name.slice(0, comma).trim();
    }
  }
  return name.slice(0, 90);
}

function parseFacultyProfile(docOrText) {
  const text = profileTextOf(docOrText);
  const out = {};
  if (!text || text.length < 80) return out;
  // Name may be split across lines ("Name:\nDr.\nSivasankara Raju...") or
  // share one line with following fields. Take the window from the Name
  // label to the next known label, then clean it.
  const nameM = /(?:^|\n)\s*Name\s*[:\-]?\s*/i.exec(text);
  if (nameM) {
    const rest = text.slice(nameM.index + nameM[0].length, nameM.index + nameM[0].length + 220);
    let rawName = rest;
    const stopA = PROFILE_STOP_RE.exec(rest);
    if (stopA && stopA.index > 0) {
      rawName = rest.slice(0, stopA.index);
    } else {
      const stopB = PROFILE_NAME_LABEL_RE.exec(rest.slice(3));
      if (stopB) rawName = rest.slice(0, stopB.index + 3);
    }
    const n = cleanProfileName(rawName);
    // Reject honorific-only fragments ("Dr.") and non-name captures (some
    // PDFs put application titles or bio-data labels where a name is
    // expected) — the listing name is better in those cases.
    const stripped = n.replace(/^(dr|prof|professor|sri|smt|mr|mrs|ms|miss)\.?\s*/i, "").trim();
    if (stripped.length >= 3 && /[A-Za-z]/.test(stripped) && !PROFILE_NAME_JUNK_RE.test(stripped)) out.name = n;
  }
  const empM = /Employee(?:\s*ID)?\s*[:\-]\s*([A-Za-z0-9][A-Za-z0-9-]{2,24})/i.exec(text);
  if (empM) {
    let empId = empM[1].trim().toUpperCase();
    // Some PDFs split the ID across lines ("A5MEC00T\n57"). If a short
    // alphanumeric fragment follows and then a known label, it is the tail.
    const tail = text.slice(empM.index + empM[0].length, empM.index + empM[0].length + 40);
    const tailM = /^\s*([A-Za-z0-9]{1,4})(?=[\s\S]{0,24}?(?:\n\s*)?(?:Designation|Department|Address|Mobile|Email|Date of|Father Name|Mother Name|Reservation|Name)\s*[:\-]|\s*$)/i.exec(tail);
    if (tailM && empId.length >= 6 && !/\d{2,}$/.test(empId)) empId += tailM[1].toUpperCase();
    if (/\d/.test(empId) && empId.length >= 5) out.employeeId = empId;
  }
  const emailM = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(text);
  if (emailM) out.email = emailM[0];
  const designation = profileWindow(text, /(?:^|\n)\s*Designation\s*[:\-]\s*/i, 140);
  if (designation) out.designation = designation;
  const department = profileWindow(text, /(?:^|\n)\s*Department\s*[:\-]\s*/i, 140);
  if (department) out.department = department;
  const joiningRaw = profileWindow(text, /(?:^|\n)\s*Date of Joining(?: in the Institution)?\s*[:\-]\s*/i, 80);
  if (joiningRaw) {
    // PDF extraction often splits dates across lines/spaces ("03 - 12 - 201 8").
    const compactDate = joiningRaw.replace(/\s*([-/])\s*/g, "$1").replace(/(\d)\s+(\d)/g, "$1$2").replace(/(\d)\s+(\d)/g, "$1$2");
    const dm =
      compactDate.match(/\d{1,2}[-/]\d{1,2}[-/]\d{4}/) ||
      compactDate.match(/\d{1,2}[-/]\d{1,2}[-/]\d{2}/) ||
      joiningRaw.match(/[A-Za-z]{3,9}[- ]\d{4}/);
    out.joiningDate = (dm ? dm[0] : joiningRaw).slice(0, 40);
  }
  const qualification = profileWindow(
    text,
    /(?:^|\n)\s*(?:Academic Excellence|Qualifications?)\s*(?:[:\-]|\n)\s*/i,
    800,
  );
  if (qualification) out.qualification = qualification;
  const experience = profileWindow(
    text,
    /(?:^|\n)\s*Total Years of Experience(?:\s*\([^)]*\))?\s*[:\-]\s*/i,
    200,
  );
  if (experience) out.experience = experience.split(/\s+Period\b/i)[0].trim().slice(0, 200);
  const areas = profileWindow(
    text,
    /(?:^|\n)\s*(?:Areas? of (?:Interest|Expertise|Speciali[sz]ation)|Research Interests?|Subjects? of Interest|Area of Speciali[sz]ation)\s*(?:[:\-]|\n)\s*/i,
    800,
  );
  if (areas) out.areasOfInterest = areas;
  const responsibilities = profileWindow(
    text,
    /(?:^|\n)\s*(?:Academic Responsibilities|Administrative Responsibilities|Other Responsibilities|Responsibilities)\s*(?:[:\-]|\n)\s*/i,
    900,
  );
  if (responsibilities) out.responsibilities = responsibilities;
  const publications = profileWindow(
    text,
    /(?:^|\n)\s*(?:(?:Details of\s*)?Publications?|Research Publications?|Journal Publications?|Papers Published)\s*(?:[:\-]|\n)\s*/i,
    1400,
  );
  if (publications) out.publications = publications;
  const achievements = profileWindow(
    text,
    /(?:^|\n)\s*(?:Professional Achievements?|Achievements?|Awards?(?:\s*(?:&|and)\s*Honours?)?)\s*(?:[:\-]|\n)\s*/i,
    900,
  );
  if (achievements) out.achievements = achievements;
  return out;
}

function profileNameParts(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t && !["dr", "prof", "professor", "sri", "smt", "mr", "mrs", "ms", "miss", "phd", "mtech", "btech", "mba", "mca", "employee", "id", "designation", "department", "address", "mobile", "email", "father", "mother", "reservation", "category", "uan", "vidwan", "joining", "birth", "number", "aitam", "nationality", "gender", "mailing", "fathers", "mothers"].includes(t));
}

function facultyAliases(fac, parsed) {
  const variants = new Set();
  const add = (v) => {
    const s = String(v || "").replace(/\s+/g, " ").trim();
    if (
      s && s.length >= 3 && s.length <= 80 &&
      s.split(/\s+/).filter((t) => /[A-Za-z]{2,}/.test(t) && !/\d/.test(t)).length <= 5 &&
      !/^(of|the|and|in|on|for|to)\b/i.test(s) &&
      !/\b(refereed|journal|international|national|title\s+of|year\s+of|publications?|conference|proceedings)\b/i.test(s)
    ) variants.add(s);
  };
  add(fac.name);
  add(fac.listingName);
  if (parsed) add(parsed.name);
  const parts = profileNameParts(fac.name) ;
  const parts2 = parsed && parsed.name ? profileNameParts(parsed.name) : [];
  const allParts = parts2.length > parts.length ? parts2 : parts;
  if (allParts.length >= 2) {
    add(allParts.join(" "));
    add([allParts[allParts.length - 1], ...allParts.slice(0, -1)].join(" "));
    add([allParts[0], allParts[allParts.length - 1]].join(" "));
    add([allParts[allParts.length - 1], allParts[0]].join(" "));
    if (allParts.length >= 3) {
      add([...allParts.slice(0, -1).map((t) => t[0].toUpperCase() + "."), allParts[allParts.length - 1]].join(" "));
      add([allParts[0][0].toUpperCase() + ".", ...allParts.slice(1)].join(" "));
    }
  }
  if (fac.employeeId) add(fac.employeeId);
  return [...variants].slice(0, 10);
}

function isProfilePdfUrl(url) {
  return /\/profiles\//i.test(String(url || "")) && /\.pdf($|\?)/i.test(String(url || ""));
}

function isPdfUrl(url) {
  return /\.pdf($|[?#])/i.test(String(url || "").split("#")[0] + (String(url || "").includes("#") ? "#" : ""));
}

function buildPdfCards(pdfsIn, pageCards, catalog, filesIn) {
  const used = new Set();
  const byUrl = new Map();
  const docs = [];
  const cards = [];
  const labelByUrl = new Map((catalog || []).map((c) => [c.url, c.label || ""]));
  const pdfUrls = new Set((pdfsIn || []).map((p) => p && p.url));
  const all = [...(pdfsIn || []), ...((filesIn || []).filter((f) => f && f.url && !pdfUrls.has(f.url)))];
  for (const c of catalog || []) {
    if (!all.some((p) => p.url === c.url)) all.push({ url: c.url, title: c.label || "", text: "", catalogOnly: true });
  }
  for (const p of all) {
    if (!p || !p.url || byUrl.has(p.url)) continue;
    byUrl.set(p.url, true);
    const id = makePdfId(p.url, used);
    let title = (p.title || "").replace(/\s+/g, " ").trim() || decodeURIComponent((p.url.split("/").pop() || "PDF")).replace(/\.pdf$/i, "");
    if (isCrypticTitle(title)) {
      const label = (labelByUrl.get(p.url) || "").replace(/\s+/g, " ").trim();
      if (label && !isCrypticTitle(label)) title = label;
      else if (label && label.length > title.length) title = label;
    }
    const text = String(p.text || "").replace(/\s+/g, " ").trim();
    // Classify from title + URL only: body text mentions (e.g. a closed-college
    // circular mentioning buses) must not reclassify the document.
    const low = `${title} ${p.url}`.toLowerCase();
    let section = "downloads";
    if (/syllabus|curriculum|course structure|regulation|ar-?\d\d/.test(low)) section = "syllabus";
    // Circulars/notices first: a transport/hostel *circular* is a circular,
    // not a fee document. Governance (committees, policies, minutes) also
    // precedes fees/placements so e.g. "Recruitment Policy" is not a
    // placements document.
    else if (/circular|notice|notification|timetable/.test(low)) section = "circulars";
    else if (/committee|minutes|iqac|policy|policies|governing/.test(low)) section = "governance";
    else if (/admission|cat-?b|brochure|prospectus/.test(low)) section = "admissions";
    else if (/fee|tuition/.test(low)) section = "fees";
    else if (/hostel/.test(low)) section = "hostel";
    else if (/transport|bus/.test(low)) section = "transport";
    else if (/placement|recruit/.test(low)) section = "placements";
    else if (/faculty|profile/.test(low)) section = "faculty";
    else if (/exam|semester/.test(low)) section = "examinations";
    else if (/question|qp|mid/.test(low)) section = "question-papers";
    // Faculty profile PDFs: name the card after the person (not the employee
    // ID filename) and keep page texts so chunks/enrichment preserve pages.
    const profileDoc = isProfilePdfUrl(p.url);
    const profileParsed = profileDoc ? parseFacultyProfile(p) : null;
    if (profileParsed && profileParsed.name) title = `${profileParsed.name} — Faculty Profile`;
    let summary = text ? firstSentences(text, 2, 320) : `${isPdfUrl(p.url) ? "PDF" : "Document"}: ${title}.`;
    if (profileParsed && profileParsed.name) {
      const bits = [`${profileParsed.designation || "Faculty"}${profileParsed.department ? `, ${profileParsed.department}` : ""}`];
      if (profileParsed.qualification) bits.push(`Qualifications: ${profileParsed.qualification}`);
      if (profileParsed.experience) bits.push(`Experience: ${profileParsed.experience}`);
      summary = `${profileParsed.name} — ${bits.join(". ")}.`;
    }
    const qs = profileParsed && profileParsed.name
      ? [
          `Who is ${profileParsed.name}?`,
          `${profileParsed.name} profile details`,
          profileParsed.employeeId ? `${profileParsed.employeeId} faculty profile` : `${profileParsed.name} AITAM faculty`,
        ]
      : [
          `${title} PDF`, `What does ${title} contain?`, `${title} details download`,
          section === "syllabus" ? `${title} syllabus subjects and semester` : `${title} AITAM`,
        ];
    const isFile = !isPdfUrl(p.url) && !p.catalogOnly;
    const storedText = text.length > 30000 ? text.slice(0, 30000) : text;
    const rec = {
      id, url: p.url, title, section, pages: p.pages || 0, bytes: p.bytes || 0,
      text: storedText, textChars: text.length, textTruncated: text.length > 30000,
      extractor: p.extractor || "", ocr: Boolean(p.ocr), needsOcr: Boolean(p.needsOcr),
      catalogOnly: Boolean(p.catalogOnly), fetchedAt: p.fetchedAt || "",
      kind: p.kind || (isPdfUrl(p.url) ? "pdf" : "file"),
      contentType: p.contentType || (isPdfUrl(p.url) ? "pdf" : "file"),
      hash: p.hash || "", sourceParent: p.sourceParent || p.parentUrl || "",
      parentUrl: p.parentUrl || p.sourceParent || "", archivePath: p.archivePath || "",
      metadata: p.metadata || {}, skipped: Boolean(p.skipped), skipReason: p.skipReason || "",
      tables: Array.isArray(p.tables) ? p.tables : [],
      ...(profileDoc || section === "syllabus" || isFile ? { pageTexts: Array.isArray(p.pageTexts) ? p.pageTexts : [], profileName: (profileParsed && profileParsed.name) || "", employeeId: (profileParsed && profileParsed.employeeId) || "" } : {}),
    };
    docs.push(rec);
    const keyEntities = extractKeyEntities({ url: p.url, title }, text).slice(0, 10);
    if (profileParsed) {
      for (const v of [profileParsed.name, profileParsed.employeeId, profileParsed.department]) {
        if (v && !keyEntities.includes(v)) keyEntities.unshift(v);
      }
    }
    cards.push({
      id, kind: isPdfUrl(p.url) ? "pdf" : "file", url: p.url, title, section, sectionLabel: sectionLabel(section),
      summary: compact(summary, 330),
      keyEntities: keyEntities.slice(0, 10),
      questions: qs,
      questionsTe: section === "syllabus" ? [`${title} సిలబస్ వివరాలు చెప్పండి`] : [`${title} పిడిఎఫ్ వివరాలు చెప్పండి`],
      questionsTa: section === "syllabus" ? [`${title} syllabus details cheppandi`] : [`${title} pdf details cheppandi`],
      synonyms: [
        ...cardSynonyms(section, { url: p.url, title, text }, []),
        ...((profileParsed && [profileParsed.name, profileParsed.employeeId].filter(Boolean)) || []),
      ],
      textChars: text.length,
      pages: p.pages || 0,
      thin: text.length < 80,
    });
  }
  return { docs, cards };
}

/* ---------------- entity extraction ---------------- */

function parseFaculty(pages) {
  const out = [];
  const seen = new Set();
  for (const p of pages) {
    const list = p.facultyEntries || [];
    for (const f of list) {
      const dept = deptFromUrl(p.url) || f.departmentSlug || "";
      // Some CSE cards append the college name to the faculty name text.
      const name = String(f.name || "").replace(/\s+/g, " ").trim().replace(/[\s.]+AITAM$/i, "").trim();
      if (!name) continue;
      // Reject implausible "names" scraped from table headers/blobs (e.g.
      // "of Refereed Journal National Title of the Paper Year of") so they
      // never surface as people in the directory or CSE faculty lists.
      // Count multi-letter tokens only, so initial-heavy real names
      // ("Dr. V. V. V. S. S. P. S. Srikanth") are kept.
      const longToks = name.split(/\s+/).filter((t) => /[A-Za-z]{2,}/.test(t) && !/\d/.test(t));
      if (
        longToks.length === 0 ||
        longToks.length > 5 ||
        /^(of|the|and|in|on|for|to)\b/i.test(name) ||
        /\b(refereed|journal|international|national|title\s+of|year\s+of|publications?|conference|proceedings)\b/i.test(name)
      ) {
        continue;
      }
      const key = `${name.toLowerCase()}|${dept}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        id: "faculty:" + sha1(key).slice(0, 10),
        name, designation: cleanDesignation(f.designation), department: dept,
        departmentName: DEPT_NAMES[dept] || dept,
        qualification: f.qualification || "", joiningDate: f.joiningDate || "",
        // Some listing cards have no profile button; the crawler then stored
        // the listing page itself as profileUrl. Only real PDFs count.
        employeeId: f.employeeId || "", profileUrl: /\.pdf($|\?)/i.test(f.profileUrl || "") ? f.profileUrl : "", photoUrl: f.photoUrl || "",
        sourceUrl: p.url, sourceId: p.id || "",
      });
    }
  }
  return out;
}

/**
 * Merge listing-page faculty records with their profile PDFs: the PDF is the
 * fuller source (full name, qualifications text, experience, areas,
 * responsibilities, publications), so its name wins and the listing name is
 * kept as an alias. Records without an indexed profile PDF are marked
 * honestly instead of pretending the link itself is the content.
 */
function enrichFacultyWithProfiles(faculty, docs) {
  const byUrl = new Map();
  const byCode = new Map();
  for (const d of docs || []) {
    if (!isProfilePdfUrl(d.url)) continue;
    byUrl.set(d.url, d);
    const fromUrl = decodeURIComponent(String(d.url).split("/").pop() || "").replace(/\.pdf$/i, "").toUpperCase();
    const code = String(d.employeeId || fromUrl || "").toUpperCase();
    if (code && !byCode.has(code)) byCode.set(code, d);
  }
  for (const f of faculty || []) {
    const code = String(f.employeeId || "").toUpperCase();
    const doc = byUrl.get(f.profileUrl) || (code ? byCode.get(code) : null) || null;
    if (doc && doc.url) f.profileUrl = doc.url;
    if (!doc) {
      f.profileStatus = f.profileUrl ? "profile-pdf-not-indexed" : "no-profile-pdf-linked";
      continue;
    }
    const parsed = parseFacultyProfile(doc);
    f.profile = parsed;
    f.profileStatus = "indexed";
    f.profilePages = doc.pages || 0;
    if (
      parsed.name &&
      (
        !/[A-Za-z]{2,}/.test(parsed.name) ||
        parsed.name.split(/\s+/).filter((t) => /[A-Za-z]{2,}/.test(t) && !/\d/.test(t)).length > 5 ||
        /^(of|the|and|in|on|for|to)\b/i.test(parsed.name) ||
        /\b(refereed|journal|international|national|title\s+of|year\s+of|publications?|conference|proceedings)\b/i.test(parsed.name)
      )
    ) {
      // implausible parsed name: keep listing name
    } else if (parsed.name) {
      f.listingName = f.name;
      f.name = parsed.name;
    }
    if (parsed.joiningDate && !f.joiningDate) f.joiningDate = parsed.joiningDate;
    if (parsed.designation && !f.designation) f.designation = cleanDesignation(parsed.designation);
    f.aliases = facultyAliases(f, parsed);
  }
  return dedupeFacultyRecords(faculty);
}

/**
 * Merge duplicate records that point at the same profile PDF within the same
 * department (the same person listed twice on a faculty page, sometimes under
 * variant names). Records sharing only an employee ID are NOT merged —
 * different people can share a misprinted ID — and cross-department records
 * stay separate. Merged names are preserved as aliases.
 */
function dedupeFacultyRecords(faculty) {
  const primaries = new Map();
  const out = [];
  for (const f of faculty || []) {
    let key = null;
    if (f.profileUrl) key = `url|${f.profileUrl}|${f.department || ""}`;
    else {
      const code = String(f.employeeId || "").toUpperCase();
      const validCode = code.length >= 7 && !/X{2,}/.test(code) && /\d/.test(code) && /[A-Z]/.test(code);
      if (validCode) key = `name|${profileNameParts(f.name).join(" ")}|${f.department || ""}`;
    }
    if (!key || !primaries.has(key)) {
      if (key) primaries.set(key, f);
      out.push(f);
      continue;
    }
    const p = primaries.get(key);
    const aliasSet = new Set(p.aliases || []);
    for (const v of [f.name, f.listingName, ...(f.aliases || [])]) {
      const s = String(v || "").replace(/\s+/g, " ").trim();
      if (
        s && s.length >= 3 && s.length <= 80 &&
        s.split(/\s+/).filter((t) => /[A-Za-z]{2,}/.test(t) && !/\d/.test(t)).length <= 5 &&
        !/^(of|the|and|in|on|for|to)\b/i.test(s) &&
        !/\b(refereed|journal|international|national|title\s+of|year\s+of|publications?|conference|proceedings)\b/i.test(s)
      ) aliasSet.add(s);
    }
    p.aliases = [...aliasSet].slice(0, 12);
    if (!p.listingName && f.name && f.name !== p.name) p.listingName = f.name;
    if (!p.qualification && f.qualification) p.qualification = f.qualification;
    if (!p.joiningDate && f.joiningDate) p.joiningDate = f.joiningDate;
    if (!p.designation && f.designation) p.designation = f.designation;
    if (!p.photoUrl && f.photoUrl) p.photoUrl = f.photoUrl;
    if ((!p.profile || !Object.keys(p.profile).length) && f.profile) p.profile = f.profile;
  }
  return out;
}

function cleanDesignation(d) {
  return String(d || "")
    .replace(/\s+/g, " ")
    .replace(/\s*&\s*/g, " & ")
    .trim();
}

function programmeDepartment(program, branch) {
  const prog = String(program || "").toLowerCase();
  const s = `${program} ${branch}`.toLowerCase();
  if (/diploma|polytechnic/.test(prog)) return "diploma";
  if (/bba|business administration/.test(s)) return "bba";
  if (/bca|bachelor of computer applications/.test(s)) return "bca";
  if (/\bmba\b|management studies/.test(s)) return "mba";
  if (/\bmca\b|computer applications/.test(s)) return "mca";
  if (/data science|\bcsd\b|\(ds\)/.test(s)) return "csd";
  if (/ai\s*&\s*ml|aiml|artificial intelligence|machine learning|\bcsm\b/.test(s)) return "csm";
  if (/cyber security|\bcsc\b/.test(s)) return "csc";
  if (/information technology/.test(s)) return "it";
  if (/electronics\s*(?:&|and)\s*communication|\bece\b/.test(s)) return "ece";
  if (/electrical|\beee\b/.test(s)) return "eee";
  if (/mechanical|\bmech\b/.test(s)) return "mech";
  if (/civil/.test(s)) return "civil";
  if (/computer science|computer engineering|\bcse\b/.test(s)) return "cse";
  return "";
}

function cleanProgrammeBranch(raw) {
  return String(raw || "")
    .replace(/^(?:B\.?\s*Tech|M\.?\s*Tech)\s*[-–:]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

const BRANCH_ACRONYMS = {
  cse: "CSE", ece: "ECE", eee: "EEE", it: "IT", csm: "CSM", csd: "CSD", csc: "CSC",
  ai: "AI", ml: "ML", aiml: "AIML", mba: "MBA", mca: "MCA", bba: "BBA", bca: "BCA",
  vlsi: "VLSI", ipr: "IPR", iot: "IOT", cad: "CAD", cam: "CAM", cnc: "CNC",
};

function titleCaseWords(text) {
  const words = String(text || "").toLowerCase().split(/\s+/).filter(Boolean);
  return words
    .map((w, idx) => {
      const clean = w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
      if (BRANCH_ACRONYMS[clean]) return w.replace(new RegExp(clean, "i"), BRANCH_ACRONYMS[clean]);
      if (idx > 0 && /^(and|of|the|for|in|&)$/.test(clean)) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");
}

function titleCaseBranch(raw) {
  const t = String(raw || "").replace(/\s+/g, " ").trim();
  if (!t) return t;
  // Parenthetical qualifiers are often published in ALL CAPS ("... (ARTIFICIAL
  // INTELLIGENCE AND MACHINE LEARNING)"); title-case each parenthetical as a
  // whole so multi-word groups are handled, keeping branch acronyms intact.
  const segs = t.split(/(\([^()]*\))/g).filter((x) => x !== "");
  return segs
    .map((seg) => {
      if (/^\(.*\)$/.test(seg)) return "(" + titleCaseWords(seg.slice(1, -1)) + ")";
      const words = seg.trim().split(/\s+/).filter(Boolean);
      if (!words.length) return "";
      if (!/[a-z]/.test(words.join(" "))) return titleCaseWords(words.join(" "));
      return words
        .map((w, idx) => {
          if (!/[a-z]/.test(w) && /[A-Z]{2,}/.test(w)) {
            const clean = w.toLowerCase().replace(/[^a-z0-9&]/g, "");
            if (BRANCH_ACRONYMS[clean]) return w.replace(/[A-Za-z0-9&]+/, BRANCH_ACRONYMS[clean]);
            return titleCaseWords(w);
          }
          if (idx > 0 && /^And$/.test(w)) return "and";
          return w;
        })
        .join(" ");
    })
    .join(" ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s+/g, " ")
    .trim();
}

function canonicalProgrammeBranch(branch) {
  let b = cleanProgrammeBranch(branch)
    .replace(/\s*\((?:CSE|CIVIL|CIV|ECE|EEE|MECH|ME|IT|CSM|CSD|CSC|MBA|MCA|BBA|BCA)\)\s*$/i, "")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/\b(and|of)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // mtech.php / btech.php spell the same M.Tech branch "CIVIL - STRUCTURAL
  // ENGINEERING"; programs.php (the authoritative table) says "Structural
  // Engineering". Collapse them so intake rows are never double-counted.
  if (/^(?:civil\s+)?structural engineering$/.test(b)) b = "structural engineering";
  return b;
}

function programmeType(name) {
  const s = String(name || "").trim();
  if (/^B\.?\s*tech\b/i.test(s)) return "B.Tech";
  if (/^M\.?\s*tech\b/i.test(s)) return "M.Tech";
  if (/^MBA\b|master of business administration/i.test(s)) return "MBA";
  if (/^MCA\b|master of computer applications?/i.test(s)) return "MCA";
  if (/^BBA\b|bachelor of business administration/i.test(s)) return "BBA";
  if (/^BCA\b|bachelor of computer applications?/i.test(s)) return "BCA";
  if (/diploma|polytechnic/i.test(s)) return "Diploma";
  return "";
}

function parsePrograms(pages, faculty) {
  const programs = [];
  const seen = new Set();
  const pAt = (re) => pages.find((p) => re.test(p.url));
  const add = (program, level, branchRaw, intake, duration, source, category = "Regular") => {
    if (!program || !branchRaw) return false;
    const branch = titleCaseBranch(cleanProgrammeBranch(branchRaw));
    if (!branch) return false;
    const key = `${program.toLowerCase()}|${canonicalProgrammeBranch(branch)}|${/working/i.test(category) ? "wp" : "regular"}`;
    if (seen.has(key)) return false;
    seen.add(key);
    programs.push({
      id: "program:" + sha1(`${program}|${branch}|${category}`).slice(0, 10),
      name: `${program} ${branch}`.replace(/\s+/g, " ").trim(),
      program,
      level,
      degreeType: program,
      branch,
      department: programmeDepartment(program, branch),
      category,
      intake: String(intake || ""),
      duration: duration || "",
      specializations: [],
      eligibility: "",
      admissionRoute: "",
      sourceId: source ? source.id : "",
      sourceUrl: source ? source.url : "",
      lastVerifiedAt: NOW,
      lastVerifiedAcademicYear: "",
    });
    return true;
  };

  // 1) Official programme table (programs.php): complete UG/PG regular and
  // working-professional rows (B.Tech, M.Tech, MBA, MCA). Built page text has
  // whitespace collapsed, so sections are sliced and rows matched on the
  // "<name> <year> <duration> <intake> Permanent" structure.
  const pPrograms = pAt(/\/programs\.php$/i);
  if (pPrograms) {
    const cut = String(pPrograms.text || "").replace(/\s+/g, " ").split(/Sri Aditya Educational Society/i)[0];
    const uStart = cut.search(/U\.G\s+PROGRAMS/i);
    const pStart = cut.search(/P\.G\s+PROGRAMS/i);
    const segments = [];
    const splitWp = (slice, level) => {
      const wp = slice.search(/Working Professionals/i);
      if (wp >= 0) {
        segments.push([slice.slice(0, wp), "Regular", level]);
        segments.push([slice.slice(wp), "Working Professionals", level]);
      } else {
        segments.push([slice, "Regular", level]);
      }
    };
    if (uStart >= 0) splitWp(cut.slice(uStart, pStart > uStart ? pStart : cut.length), "UG");
    if (pStart >= 0) splitWp(cut.slice(pStart), "PG");
    const rowRe =
      /(B\.?\s*Tech\s*[-–]?\s*.+?|M\.?\s*Tech\s*[-–]?\s*.+?|Master of Business Administration|Master of Computer Applications?|MBA|MCA|BBA|BCA)\s+((?:19|20)\d{2})\s+([1-5])\s+(\d{2,4})\s+(?:Permanent|Temporary)/gi;
    for (const [seg, category, level] of segments) {
      rowRe.lastIndex = 0;
      let m;
      while ((m = rowRe.exec(seg)) !== null) {
        const rawName = m[1].replace(/^\d+\.?\s*/, "").trim();
        const type = programmeType(rawName);
        if (!type) continue;
        const branch = type === "MBA" || type === "MCA" || type === "BBA" || type === "BCA" ? type : cleanProgrammeBranch(rawName);
        const inferred =
          type === "B.Tech" || type === "BBA" || type === "BCA" ? "UG" : type === "Diploma" ? "Diploma" : type === "M.Tech" || type === "MBA" || type === "MCA" ? "PG" : level;
        const fallbackDur =
          type === "B.Tech" ? "4 years" : type === "M.Tech" || type === "MBA" || type === "MCA" ? "2 years" : type === "Diploma" ? "3 years" : "";
        add(type, inferred, branch, m[4], `${m[3]} years` || fallbackDur, pPrograms, category);
      }
    }
  }

  // 2) Branch-table pages fill rows the structured table did not list
  // (diploma streams and future additions). Duplicates are skipped by the
  // canonical key, so programs.php values always win.
  const parseBranchTable = (p, program, level, duration) => {
    if (!p) return;
    const head = String(p.text || "").replace(/\s+/g, " ").split(/Sri Aditya Educational Society/i)[0];
    const at = head.lastIndexOf("Intake");
    if (at < 0) return;
    const seg = head.slice(at + "Intake".length);
    const rowRe = /([A-Z][A-Za-z0-9 &().,/-]{3,105}?)\s+(\d{2,4})(?=\s|$)/g;
    let m;
    while ((m = rowRe.exec(seg)) !== null) {
      const name = m[1].trim();
      if (/INTAKE|SEATS|Name of the Branch|PROGRAM/i.test(name)) continue;
      if (name.length < 4 || name.length > 110) continue;
      add(program, level, name, m[2], duration, p, "Regular");
    }
  };
  parseBranchTable(pAt(/\/btech\.php$/i), "B.Tech", "UG", "4 years");
  parseBranchTable(pAt(/\/mtech\.php$/i), "M.Tech", "PG", "2 years");
  parseBranchTable(pAt(/\/diploma\.php$/i), "Diploma", "Diploma", "3 years");

  // 3) MBA/MCA/BBA/BCA department pages publish their intake (and HOD).
  for (const [p, prog, level, dur] of [
    [pAt(/\/mba\.php$/i), "MBA", "PG", "2 years"],
    [pAt(/\/mca\.php$/i), "MCA", "PG", "2 years"],
    [pAt(/\/bba\.php$/i), "BBA", "UG", "3 years"],
    [pAt(/\/bca\.php$/i), "BCA", "UG", "3 years"],
  ]) {
    if (!p) continue;
    const txt = String(p.text || "").replace(/\s+/g, " ");
    let m = null;
    if (prog === "MCA") {
      m =
        txt.match(/Students?\s+Intake\s*:?\s*(\d{2,4})/i) ||
        txt.match(/Branch\s+Intake\s*:\s*MCA\s*:\s*(\d{2,4})/i) ||
        txt.match(/\bMCA\s*:?\s+(\d{2,4})\s+Head of the Department/i);
    } else if (prog === "MBA") {
      m = txt.match(/\bMBA\s+(\d{2,4})\s+Head of the Department/i) || txt.match(/\bMBA\s+(\d{2,4})\b/);
    } else if (prog === "BBA") {
      m =
        txt.match(/\bBBA\s+(\d{2,4})\s+Head of the Department/i) ||
        txt.match(/program\s+BBA\s+has\s+an\s+intake\s+of\s+(\d{2,4})/i) ||
        txt.match(/\bBBA\s+(\d{2,4})\b/);
    } else if (prog === "BCA") {
      m =
        txt.match(/\bBCA\s+(\d{2,4})\s+Head of the Department/i) ||
        txt.match(/Branch\s+Intake\s*:\s*BCA\s*:\s*(\d{2,4})/i) ||
        txt.match(/\bBCA\s*:?\s+(\d{2,4})\b/);
    }
    add(prog, level, prog, m ? m[1] : "", dur, p, "Regular");
  }
  return programs;
}

/**
 * Sanity check for person names extracted from free-text pages. Faculty-page
 * parsing occasionally captures publication-table fragments as a "name"
 * (e.g. journal titles); those must never become HOD/contact answers.
 */
function isPlausiblePersonName(name) {
  const n = String(name || "").replace(/\s+/g, " ").trim();
  if (!n || n.length < 3 || n.length > 60) return false;
  if (/\d/.test(n)) return false;
  if (n.split(" ").length > 8) return false;
  if (/\b(journal|refereed|reviewed|publications?|proceedings?)\b/i.test(n)) return false;
  if (!/^[A-Za-z][A-Za-z.'&-]*(\s+[A-Za-z][A-Za-z.'&-]*)*$/.test(n)) return false;
  return n.replace(/[^A-Za-z]/g, "").length >= 3;
}

function parseDepartments(pages, faculty, programs) {
  const deptPage = pages.find((p) => /\/departments\.php$/i.test(p.url));
  const out = [];
  const keys = ["civil", "eee", "ece", "mech", "cse", "it", "csm", "csd", "csc", "mba", "mca", "bsh", "bba", "bca"];
  for (const d of keys) {
    const facultyPage = pages.find((p) => p.url.toLowerCase().includes(`/${d}faculty.php`));
    const mainPage = pages.find((p) => new RegExp(`/${d}\\.php$`, "i").test(p.url)) || pages.find((p) => new RegExp(`/${d}(dept|department)?\\.php$`, "i").test(p.url));
    const members = faculty.filter((f) => f.department === d);
    const hod = members.find((f) => /hod|head of department/i.test(f.designation) && isPlausiblePersonName(f.name));
    const deptPrograms = programs.filter((p) => {
      if (p.department) return p.department === d;
      const aliases = (T.BRANCH_ALIASES[d] || []).filter((a) => a.length >= 4);
      const branchLow = String(p.branch || "").toLowerCase();
      return aliases.some((a) => branchLow.includes(String(a).toLowerCase())) || normKey(p.program) === d;
    });
    if (!mainPage && !facultyPage && !members.length) continue;
    // Flagship intake: the department's largest regular UG programme
    // intake. Joining every programme's intake produced strings like
    // "360, 240, 120, 60, 18, 12, 360" for CSE, and small
    // working-professionals rows (30 seats) must not shadow the main
    // programme (e.g. CSM 240 vs AI&ML working-professionals 30).
    const byIntakeDesc = (arr) =>
      arr
        .filter((p) => p.intake)
        .sort((a, b) => parseInt(b.intake, 10) - parseInt(a.intake, 10));
    const regularRows = deptPrograms.filter((p) => !/working/i.test(p.category || ""));
    const flagship =
      byIntakeDesc(regularRows.filter((p) => p.level === "UG"))[0] ||
      byIntakeDesc(regularRows)[0] ||
      byIntakeDesc(deptPrograms)[0] ||
      null;
    out.push({
      id: "dept:" + d, key: d, name: DEPT_NAMES[d] || d.toUpperCase(),
      shortName: branchLabel(d),
      hod: hod ? hod.name : "",
      hodDesignation: hod ? hod.designation : "",
      facultyCount: members.length,
      intake: flagship ? flagship.intake : "",
      programs: deptPrograms.map((p) => {
        const base = p.branch && p.branch.toLowerCase() !== String(p.program).toLowerCase()
          ? `${p.program} ${p.branch}`
          : p.program;
        return /working/i.test(p.category || "") ? `${base} (Working Professionals)` : base;
      }),
      sourceId: (mainPage || deptPage || facultyPage || {}).id || "",
      facultyPageId: facultyPage ? facultyPage.id : "",
      sourceUrl: (mainPage || facultyPage || {}).url || "",
    });
  }
  return out;
}

function cleanPersonName(raw) {
  return String(raw || "")
    .replace(/\b(Message|Home|Pages|View\s+Profile|Profile|About|Contact|Read\s+More)\b/gi, " ")
    .replace(/\bPh\.?\s*D\.?\b/gi, " ")
    .replace(/\bM\.?\s*Tech\b|\bB\.?\s*Tech\b/gi, " ")
    .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseLeadership(pages, contacts) {
  const out = [];
  const contactPage = pages.find((p) => /\/contact\.php$/i.test(p.url));
  const seen = new Set();
  const add = (role, name, email, phone, sourceId, sourceUrl) => {
    if (!name) return;
    const key = `${role}|${name}`.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ id: "leader:" + sha1(key).slice(0, 10), role, name, email: email || "", phone: phone || "", sourceId: sourceId || "", sourceUrl: sourceUrl || "" });
  };
  // Contact page is the canonical directory for role + direct numbers.
  if (contactPage) {
    for (const c of contacts) {
      if (/director|principal|chairman|secretary|dean|hod|registrar|tpo|officer/i.test(c.role)) {
        add(c.role, c.name, c.email, c.phone, contactPage.id, contactPage.url);
      }
    }
  }
  // Message pages are authoritative for the named office holder.
  for (const p of pages) {
    if (!/(principalmessage|directormessage|chairmanmessage|secretarymessage)\.php/i.test(p.url)) continue;
    const role = (p.url.match(/(principal|director|chairman|secretary)message/i) || [])[1];
    const person = p.text.match(/\b(?:Dr|Prof|Sri|Mr|Mrs|Ms)\.?\s*[A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*){0,4}/);
    let name = person ? cleanPersonName(person[0]) : "";
    if (!name) {
      const m = p.text.match(new RegExp(`${role}\\s+([A-Z][A-Za-z.'-]+(?:\\s+[A-Z][A-Za-z.'-]+){1,3})`, "i"));
      name = m ? cleanPersonName(m[1]) : "";
    }
    if (name && /^(message|home|pages|principal|director|chairman|secretary|profile)$/i.test(name)) name = "";
    const email = (p.text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i) || [])[0] || "";
    const phone = (p.text.match(/(?:\+?91[\s-]?)?[6-9]\d{9}/) || [])[0] || "";
    if (name) add(role[0].toUpperCase() + role.slice(1), name, email, phone.replace(/\D/g, "").slice(-10), p.id, p.url);
  }
  // HODs from contact/department data.
  return out;
}

function cleanContactName(raw) {
  return String(raw || "")
    .replace(/\b(Message|Home|Pages|View\s+Profile|Profile|Read\s+More|About\s+Us)\b/gi, " ")
    .replace(/\bPh\.?\s*D\.?\b/gi, " ")
    .replace(/\bM\.?\s*Tech\b|\bB\.?\s*Tech\b|\bPost\s*Doc\b/gi, " ")
    .replace(/^(Prof\.?|Dr\.?|Sri\.?|Mr\.?|Mrs\.?|Ms\.?)\s*/gi, "")
    .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const CONTACT_ROLES = [
  "Vice Chairman",
  "Chairman",
  "Secretary",
  "Director(R&D)",
  "Director (R&D)",
  "Dean Development & Planning",
  "Dean Training & Placement",
  "DEAN Admin (CSE &Allied Branches)",
  "DEAN - STUDENT AFFAIRS",
  "Dean Academics",
  "Dean R & D",
  "Associate Dean",
  "Head - Placement Training",
  "Controller of Examinations",
  "NSS Programme Officer",
  "Associate NCC Officer(ANO)",
  "NCC Officer",
  "Chief Accounts Officer",
  "Administrative Officer",
  "Student Admissions",
  "Assistant TPO",
  "Placement Officer",
  "Physical Director",
  "Estate Manager",
  "Librarian",
  "HOD-BSH (CSE,CSM,CSD,IT)",
  "HOD-BSH (ECE,EEE,CIVIL,MECH)",
  "HOD-MBA & BBA",
  "HOD-MCA & BCA",
  "HOD- CSD & CSC",
  "HOD-CSE",
  "HOD-CSM",
  "HOD-ECE",
  "HOD-MECH",
  "HOD-IT",
  "HOD-EEE",
  "HOD-CIVIL",
  "DIRECTOR",
  "PRINCIPAL",
  "REGISTRAR",
  "TPO",
].sort((a, b) => b.length - a.length);

function roleBefore(before) {
  const low = before.toLowerCase();
  let best = null;
  for (const role of CONTACT_ROLES) {
    const idx = low.lastIndexOf(role.toLowerCase());
    if (idx < 0) continue;
    const end = idx + role.length;
    if (!best || end > best.end) best = { role, end };
  }
  if (best) return best;
  const m = before.match(/\b(?:DEAN|HOD|Dean|Hod)\s*[-–]?\s*[A-Z][A-Za-z&,() /-]{0,32}$/);
  if (m) return { role: m[0].trim(), end: before.length };
  return null;
}

function stripDegrees(raw) {
  return String(raw || "")
    .replace(/\b(?:Ph\.?\s*D\.?|Post\s*Doc|M\.?\s*E\.?|M\.?\s*Tech|B\.?\s*Tech|M\.?\s*B\.?\s*A\.?|B\.?\s*B\.?\s*A\.?|M\.?\s*S\.?\s*c\.?|B\.?\s*S\.?\s*c\.?|M\.?\s*C\.?\s*A\.?|B\.?\s*C\.?\s*A\.?|M\.?\s*A\.?|M\.?\s*P\.?\s*Ed\.?|B\.?\s*Ed\.?)(?=[\s,.)]|$)/gi, " ")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseContacts(pages, faculty) {
  const contactPage = pages.find((p) => /\/contact\.php$/i.test(p.url));
  const out = [];
  if (contactPage) {
    const text = String(contactPage.text || "").replace(/\s+/g, " ");
    const emailRe = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
    let m;
    while ((m = emailRe.exec(text)) !== null) {
      const email = m[0].toLowerCase();
      const before = text.slice(Math.max(0, m.index - 180), m.index);
      const roleHit = roleBefore(before);
      if (!roleHit) continue;
      let name = cleanContactName(stripDegrees(before.slice(roleHit.end)));
      name = name.replace(/^[\s,.:;/-]+/, "").replace(/[\s,.:;/-]+$/, "").trim();
      if (!name || name.length < 3 || name.length > 70) continue;
      if (!/[A-Za-z]{3}/.test(name)) continue;
      if (/^(principal|director|chairman|secretary|dean|hod|tpo|registrar|message|home|pages|profile|andhra|pradesh)$/i.test(name)) continue;
      const after = text.slice(m.index, m.index + 70);
      const phone = (after.match(/(?:\+?91[\s-]?)?[6-9]\d{9}/) || [])[0] || "";
      const role = roleHit.role.replace(/\s+/g, " ").trim();
      if (out.some((c) => c.email && c.email === email)) continue;
      out.push({
        id: "contact:" + sha1(role + name).slice(0, 10),
        role,
        name,
        email,
        phone: phone.replace(/\D/g, "").slice(-10),
        sourceId: contactPage.id,
        sourceUrl: contactPage.url,
      });
    }
  }
  // Fall back to HOD entries from the faculty index.
  for (const f of faculty) {
    if (!/hod|head of department/i.test(f.designation)) continue;
    if (!isPlausiblePersonName(f.name)) continue;
    if (out.some((c) => c.name.toLowerCase() === f.name.toLowerCase())) continue;
    out.push({ id: "contact:" + sha1("HOD" + f.department + f.name).slice(0, 10), role: `HOD ${branchLabel(f.department)}`, name: f.name, email: "", phone: "", sourceId: f.sourceId, sourceUrl: f.sourceUrl });
  }
  return out;
}

function parseFees(pages) {
  const feePage = pages.find((p) => /\/collegefee\.php$/i.test(p.url));
  const out = [];
  const seen = new Set();
  const push = (program, duration, a, b) => {
    const key = `${program}|${duration}`.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      program,
      duration,
      aCategory: a ? Number(String(a).replace(/,/g, "")) : null,
      bCategory: b ? Number(String(b).replace(/,/g, "")) : null,
      sourceId: feePage.id,
      sourceUrl: feePage.url,
    });
  };
  if (feePage) {
    // Rows look like: "MBA [Master of Business Administration] 2 Years INR:41,600 INR:65,000"
    const re = /(B\.Tech|Degree|MBA|MCA|M\.Tech|Polytechnic)\s*\[([^\]]*)\]\s*(\d)\s*Years?\s*INR\s*:?\s*([\d,]+)(?:\s*INR\s*:?\s*([\d,]+))?/gi;
    let m;
    while ((m = re.exec(feePage.text)) !== null) {
      const years = `${m[3]} years`;
      if (m[1].toLowerCase() === "degree") {
        push("BBA", years, m[4], m[5]);
        push("BCA", years, m[4], m[5]);
      } else {
        push(m[1], years, m[4], m[5]);
      }
    }
  }
  return out;
}

function parseTransport(pages) {
  const p = pages.find((x) => /\/transport\.php$/i.test(x.url));
  if (!p) return { routes: [] };
  const routes = [];
  const known = ["Srikakulam", "Tekkali", "Palasa", "Amadalavalasa", "Singupuram", "Komanapalli", "Pathapatnam", "Rajam", "Narasannapeta", "Parlakimudi", "Sompeta", "Palakonda", "Haripuram", "Challapeta", "Ranastalam", "Nandigam"];
  for (const r of known) if (new RegExp(`\\b${r}\\b`, "i").test(p.text)) routes.push(r);
  const contacts = extractPhones(p.text).slice(0, 5);
  return { routes, contacts, sourceId: p.id, sourceUrl: p.url };
}

function parsePlacements(pages) {
  const p = pages.find((x) => /\/placements\.php$/i.test(x.url)) || pages.find((x) => /placementdetails\.php$/i.test(x.url));
  if (!p) return {};
  const placed = p.text.match(/\bPlaced\s*[:\s]*(\d{2,4})\+?/i) || p.text.match(/\b(\d{2,4})\+?\s*(?:students\s*)?placed\b/i);
  const year = p.text.match(/\bYear\s+(20\d{2})/i) || p.text.match(/\b(20\d{2})\s+Placed/i);
  const recruiters = [...p.text.matchAll(/\b(TCS|Infosys|Wipro|HCL|Accenture|Cognizant|Tech Mahindra|Capgemini|Amazon|IBM|Deloitte|Service Now|Tessolve|Trysol|Mckinley|LTIMindtree|Virtusa|Qualcomm|Zoho|Bosch)\b/gi)].map((m) => m[1]);
  const count = placed ? placed[1] : "";
  // Highest-package figures are published on the homepage carousel, not on
  // placements.php. Collect every distinct "Highest Package in AITAM X LPA"
  // mention from the home page so package questions can be answered from
  // the entity layer instead of the generic placements paragraph.
  const home = pages.find((x) => /adityatekkali\.edu\.in\/?$/i.test(String(x.url || "").replace(/\/$/, "")) || x.url === "https://adityatekkali.edu.in/");
  const packageMentions = [];
  if (home && home.text) {
    for (const m of String(home.text).matchAll(/Highest Package in AITAM\s*(\d+(?:\.\d+)?)\s*LPA/gi)) {
      if (!packageMentions.includes(`${m[1]} LPA`)) packageMentions.push(`${m[1]} LPA`);
    }
  }
  // The separate homepage/hero page that carries the carousel in the crawl
  // is keyed by its own id; fall back to scanning all pages for the phrase.
  if (!packageMentions.length) {
    for (const x of pages) {
      for (const m of String(x.text || "").matchAll(/Highest Package in AITAM\s*(\d+(?:\.\d+)?)\s*LPA/gi)) {
        if (!packageMentions.includes(`${m[1]} LPA`)) packageMentions.push(`${m[1]} LPA`);
      }
      if (packageMentions.length) break;
    }
  }
  return {
    year: year ? year[1] : "",
    placed: count && Number(count) < 2000 ? count : "",
    recruiters: [...new Set(recruiters)].slice(0, 20),
    highestPackage: packageMentions[0] || "",
    packageMentions,
    sourceId: p.id,
    sourceUrl: p.url,
  };
}

function parseAccreditation(pages) {
  const about = pages.find((x) => /\/about\.php$/i.test(x.url));
  const naac = pages.find((x) => /\/naac\.php$/i.test(x.url));
  const out = { sourceId: about ? about.id : naac ? naac.id : "", sourceUrl: about ? about.url : naac ? naac.url : "" };
  const text = about ? String(about.text || "").replace(/\s+/g, " ") : "";
  if (text) {
    // e.g. "grade from 'B' (CGPA 2.44) in 2011 to 'A+' (CGPA 3.30) in 2019"
    const g = text.match(/NAAC[^]{0,220}?to\s*['‘‘]?(A\+|A|AA\+)['’']?\s*\(CGPA\s*([\d.]+)\)\s*in\s*(\d{4})/i)
      || text.match(/reaccredited in\s*(\d{4})[^]{0,80}?with\s*(A\+|A)\s*Grade/i)
      || text.match(/NAAC with\s*["']?(A\+|A)["']?\s*Grade/i);
    if (g) {
      if (/CGPA/i.test(g[0])) { out.naacGrade = g[1]; out.naacCgpa = g[2]; out.naacYear = g[3]; }
      else if (/\d{4}/.test(g[1])) { out.naacYear = g[1]; out.naacGrade = g[2]; }
      else out.naacGrade = g[1];
    }
    if (/\bNAAC\b/i.test(text)) out.naacAccredited = true;
  }
  // AICTE approval wording lives on other pages (mandatory disclosure etc.);
  // take the first clean "approved by AICTE" sentence from any crawled page.
  for (const pg of pages) {
    const t = String(pg.text || "").replace(/\s+/g, " ");
    const m = t.match(/[^.]{0,80}\bAITAM\b[^.]{0,100}\bapproved by (the )?AICTE\b[^.]{0,80}\.?/i) || t.match(/[^.]{0,80}\bapproved by (the )?AICTE\b[^.]{0,100}\bAITAM\b[^.]{0,80}\.?/i);
    if (m && !/Skill Test|Portal/i.test(m[0])) { out.aicteNote = m[0].trim(); break; }
  }
  if (!out.aicteNote && pages.some((x) => (/aicte/i.test(x.url || "") && /disclosure/i.test(x.url || "")) || (Array.isArray(x.pdfLinks) ? x.pdfLinks : []).some((l) => /aicte/i.test(l.url || "") && /disclosure/i.test(l.url || "")) || /aicte\w*disclosure/i.test(String(x.text || "")))) {
    out.aicteNote = "AITAM publishes its AICTE mandatory disclosure (approval documents) on the website.";
  }
  if (pages.some((x) => /autonomous/i.test(x.url || ""))) {
    out.autonomousNote = "AITAM is an autonomous institution (see the Autonomous section of the website).";
  }
  return out;
}

/* ---------------- research / R&D entity ---------------- */

const RESEARCH_DOC_LABELS = [
  [/Research-Promotion-Policy/i, "R&D Policy (2024-25)"],
  [/arpf26/i, "R&D Policy (w.e.f 2027)"],
  [/2_patents/i, "Patents"],
  [/3_bookpublications/i, "Books / Book Publications"],
  [/4_bookchapters/i, "Book Chapters in Edited Volumes"],
  [/1_consultancy/i, "Consultancy"],
  [/5_FDP_organized/i, "FDPs Organised"],
  [/6_FDP_attended/i, "FDPs Attended"],
  [/code_of_ethics/i, "Research Ethics / Code of Ethics"],
  [/7_external_grant/i, "External Funding"],
  [/8_research_centers/i, "Research Centres"],
  [/9_publications/i, "Research Publications"],
  [/10_memberships/i, "Society Memberships"],
  [/11_conference_organised/i, "Conferences Organised"],
  [/13_List_of_PhD_Faculty/i, "List of PhD Faculty"],
  [/Papers%20Notified|Papers Notified/i, "Papers Notified on UGC Website"],
  [/Citation%20Index|Citation Index/i, "Citation Index"],
  [/12_h-index/i, "H-Index"],
  [/14_financial_support/i, "Financial Support Provided"],
  [/15_PHD_students_data/i, "Details of PhD Students Enrolled"],
  [/3\.7\.1_b\.pdf/i, "Collaborative Activities"],
  [/6\.3\.1_a\.pdf/i, "Welfare Measures for Teaching & Non-Teaching Staff"],
  [/student-projects/i, "Students Field Projects / Research Projects"],
  [/Research_Supervisors_and_Scholars/i, "Research Supervisors and Scholars"],
];

function parseResearch(pages, contacts) {
  const p = pages.find((x) => /\/researchanddevelopment\.php$/i.test(x.url));
  if (!p) return null;
  const text = String(p.text || "").replace(/\s+/g, " ");
  const clean = text.split(/TABLES:|IMAGES:|LINKED DOCUMENTS:/)[0];

  // 1) R&D Cell coordinators: name + designation/role + "View Profile".
  const coordinators = [];
  const coordStart = clean.search(/Research Supervisors and Scholars\s+View\s+/i);
  const coordEnd = clean.search(/Sri Aditya Educational Society/i);
  if (coordStart >= 0) {
    let seg = clean.slice(coordStart).replace(/^Research Supervisors and Scholars\s+View\s+/i, "");
    if (coordEnd > coordStart) seg = seg.split(/Sri Aditya Educational Society/i)[0];
    const chunks = seg.split(/View Profile/i);
    for (const rawChunk of chunks) {
      const chunk = rawChunk.replace(/\s+/g, " ").trim();
      if (!chunk) continue;
      const nameM = chunk.match(
        /^((?:Dr|Sri|Smt|Mr|Ms|Prof)\.?\s*[A-Z][A-Za-z.]*(?:\s+[A-Z][A-Za-z.]*){0,5}?)\s+(?=(?:Professor|Assoc\.?|Associate|Assistant|In-Charge|Central|Dean)\b)/i
      );
      if (!nameM) continue;
      const name = nameM[1].replace(/\s+/g, " ").trim();
      let rest = chunk.slice(nameM[0].length).trim();
      let designation = "";
      const desM = rest.match(/^(Professor|Associate\s+Professor|Assoc\.?\s*Professor|Assistant\s+Professor|Asst\.?\s*Professor)\s*/i);
      if (desM) {
        designation = desM[1].replace(/\s+/g, " ").trim();
        rest = rest.slice(desM[0].length).trim();
      }
      const role = rest.replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim();
      if (!role) continue;
      let department = "";
      const inM = role.match(/In-Charge\s*\(R&D\)\s*(.+)$/i);
      if (inM) department = inM[1].replace(/[.\s]+$/, "").replace(/\s*&\s*/g, " & ").trim();
      if (coordinators.some((c) => c.name.toLowerCase() === name.toLowerCase())) continue;
      coordinators.push({ name, designation, role, department });
    }
  }

  // 2) Institute leadership: official contacts-page entries are preferred
  // (they carry email/phone); the R&D Cell page names the Dean if the
  // contacts page has no entry.
  const findContact = (re) =>
    (contacts || []).find((c) => c && re.test(String(c.role || "").replace(/\s+/g, " ")));
  const pickPerson = (c) => (c ? { name: c.name, role: c.role, email: c.email || "", phone: c.phone || "", sourceId: c.sourceId || "", sourceUrl: c.sourceUrl || "" } : null);
  let dean = pickPerson(findContact(/^Dean\s+R\s*&\s*D$/i) || findContact(/\bDean\b.*\bR\s*&\s*D\b/i));
  if (!dean) {
    const c = coordinators.find((x) => /^Dean\s+R&D$/i.test(x.role));
    if (c) dean = { name: c.name, role: "Dean R&D", email: "", phone: "", sourceId: p.id, sourceUrl: p.url };
  }
  let director = pickPerson(findContact(/\bDirector\s*\(?\s*R\s*&\s*D\s*\)?/i));
  if (!director) {
    const c = coordinators.find((x) => /director/i.test(x.role) && /r\s*&\s*d/i.test(x.role));
    if (c) director = { name: c.name, role: c.role, email: "", phone: "", sourceId: p.id, sourceUrl: p.url };
  }

  // 3) Official R&D activity/document labels from the R&D Cell page table.
  const activities = [];
  const tblM = String(p.text || "").match(/TABLES:\n([\s\S]*?)(?:\n\nIMAGES:|\n\nLINKED DOCUMENTS:|$)/);
  if (tblM) {
    for (const rawLine of tblM[1].split(/\n+/)) {
      const line = rawLine.replace(/\s*\|\s*View.*$/i, "").replace(/\s+View$/i, "").replace(/\s*\|\s*$/g, "").replace(/^TABLES:\s*/i, "").trim();
      if (line.length < 3 || line.length > 90) continue;
      if (/^(TABLES|View|R&D Cell)$/i.test(line)) continue;
      if (!activities.some((a) => a.toLowerCase() === line.toLowerCase())) activities.push(line);
    }
  }

  // 4) R&D documents (PDF links under /Files/RD and the R&D pages), with
  // labels derived from their official filenames/paths.
  const documents = [];
  const linkView = text.match(/LINKED DOCUMENTS:\s*([\s\S]*)$/i);
  const linkText = linkView ? linkView[1] : "";
  const linkRe = /([^\n]+?)\s*\((https?:\/\/[^)]+)\)/g;
  let lm;
  while ((lm = linkRe.exec(linkText)) !== null) {
    const url = lm[2].trim();
    if (!/^https?:\/\/(?:[a-z0-9-]+\.)*adityatekkali\.edu\.in\//i.test(url)) continue;
    if (!/\/Files\/RD\/|reasearch|researchanddevelopment/i.test(url)) continue;
    let label = "";
    for (const [re, name] of RESEARCH_DOC_LABELS) {
      if (re.test(url)) { label = name; break; }
    }
    if (!label) {
      const rawLabel = lm[1].trim();
      if (rawLabel && !/^(View|PDF)$/i.test(rawLabel)) label = rawLabel;
    }
    if (!label) continue;
    if (documents.some((d) => d.url === url)) continue;
    documents.push({ label, url });
  }

  // 5) Research Center recognition + Research Reports pages.
  const centre = pages.find((x) => /\/researchcenter\.php$/i.test(x.url));
  let centreNote =
    "The official AITAM Research Center page describes recognition as a Research Center by JNT University, Kakinada for the CSE, Mechanical and ECE departments (2014-15 & 2015-16), research facilities and research activities.";
  if (centre) {
    const ct = String(centre.text || "").replace(/\s+/g, " ");
    const rec =
      ct.match(/(?:AITAM\s+)?has\s+got\s+recognized\s+as\s+Research\s+Cent(?:er|re).{5,360}?Ph\.?\s*Ds?\.(?:\s+and\s+also[^.]{0,140}\.)?/i) ||
      ct.match(/recognized\s+as\s+Research\s+Cent(?:er|re).{5,320}?\./i);
    if (rec) {
      centreNote = rec[0].trim().replace(/^has\b/i, "AITAM has");
      if (!/[.!]$/.test(centreNote)) centreNote += ".";
      centreNote += " The page also lists research facilities (computer labs, journals and reference books) and research activities.";
    }
  }
  const reports = pages.find((x) => /\/researchreports\.php$/i.test(x.url));

  return {
    unitName: "Research and Development Cell (R&D Cell)",
    sourceId: p.id,
    sourceUrl: p.url,
    dean,
    director,
    coordinators,
    activities,
    documents,
    centreId: centre ? centre.id : "",
    centreUrl: centre ? centre.url : "https://adityatekkali.edu.in/researchcenter.php",
    centreNote,
    reportsId: reports ? reports.id : "",
    reportsUrl: reports ? reports.url : "https://adityatekkali.edu.in/researchreports.php",
    lastVerifiedAt: NOW,
  };
}

function parseHostel(pages) {
  const p = pages.find((x) => /\/hostels\.php$/i.test(x.url));
  if (!p) return {};
  let text = String(p.text || "").replace(/\s+/g, " ").trim();
  const marker = text.search(/(Our Institute|The Institute|AITAM (has|provides|offers)|Separate (hostels|boarding))/i);
  if (marker > 0) text = text.slice(marker);
  // Keep the detail sentences (mess, wardens, rooms/internet/power) as a
  // separate list so the resolver can answer sub-intent questions
  // ("mess food?", "wardens?") instead of only the first summary sentences.
  const sentences = (text.match(/[^.!?]+[.!?]/g) || [])
    .map((s) => s.trim())
    .filter((s) => s.length >= 25 && s.length <= 320 && /(hostel|mess|warden|boys|girls|internet|power|water|rooms|accommodation|food|meals|telephone|t\.v\.|sports|coolers|heaters)/i.test(s));
  return { summary: firstSentences(text, 3, 600), details: [...new Set(sentences)].slice(0, 12), sourceId: p.id, sourceUrl: p.url };
}

/* ---------------- index ---------------- */

function hashToken(t, seed) {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0);
}

function embedTokens(tokens) {
  const v = new Float32Array(EMBED_DIM);
  for (const t of tokens) {
    const h1 = hashToken(t, 0x9e3779b9);
    const h2 = hashToken(t, 0x85ebca6b);
    const sign = (h1 & 1) ? 1 : -1;
    v[h1 % EMBED_DIM] += sign * (1 + Math.log(1 + (h2 % 7)));
    v[(h1 >>> 7) % EMBED_DIM] += sign * 0.5;
  }
  let norm = 0;
  for (let i = 0; i < EMBED_DIM; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  const q = new Int8Array(EMBED_DIM);
  for (let i = 0; i < EMBED_DIM; i++) q[i] = Math.max(-127, Math.min(127, Math.round((v[i] / norm) * 127)));
  return q;
}

function cardFields(c) {
  return {
    title: T.lemmaTokens(`${c.title} ${c.title} ${c.sectionLabel || c.section}`),
    entities: T.lemmaTokens((c.keyEntities || []).join(" ")),
    questions: T.lemmaTokens([...(c.questions || []), ...(c.questionsTe || []), ...(c.questionsTa || [])].join(" ")),
    summary: T.lemmaTokens(`${c.summary} ${(c.synonyms || []).join(" ")}`),
    synonyms: T.lemmaTokens((c.synonyms || []).join(" ")),
  };
}

function buildIndex(cards) {
  const postings = new Map();
  const df = new Map();
  let totalLen = 0;
  const embeddings = [];
  const docMeta = [];
  const weights = { title: 4, entities: 2.5, questions: 1.8, summary: 1.4, synonyms: 3.2 };
  cards.forEach((c, idx) => {
    const fields = cardFields(c);
    const all = [];
    for (const [f, toks] of Object.entries(fields)) {
      for (const t of toks) for (let i = 0; i < weights[f]; i++) all.push(t);
    }
    // Cap repeated title tokens so long pages don't dominate.
    const tf = new Map();
    for (const t of all) tf.set(t, (tf.get(t) || 0) + 1);
    for (const [t, n] of tf) {
      if (!postings.has(t)) postings.set(t, []);
      postings.get(t).push([idx, n]);
      df.set(t, (df.get(t) || 0) + 1);
    }
    totalLen += all.length;
    if (c.kind === "web") {
      const q = embedTokens(all);
      embeddings.push(Buffer.from(q.buffer).toString("base64"));
    } else {
      embeddings.push("");
    }
    docMeta.push({ id: c.id, kind: c.kind, section: c.section, title: c.title, url: c.url, len: all.length });
  });
  return {
    version: 2, builtAt: NOW, dim: EMBED_DIM,
    avgLen: totalLen / Math.max(cards.length, 1),
    docs: docMeta,
    postings: Object.fromEntries([...postings.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
    df: Object.fromEntries([...df.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
    embeddings,
  };
}

function buildDocChunks(docs) {
  const chunks = [];
  const ALLOWED = new Set(["syllabus", "fees", "circulars", "admissions", "examinations", "results", "faculty"]);
  const PER_DOC = 4;
  // Syllabus books run 80-100 pages: four arbitrary word windows silently
  // dropped everything past the course-structure tables (no unit pages for
  // any subject). Chunk syllabus docs per extracted page, like faculty
  // profiles, with a generous cap; page numbers are preserved for citations.
  const PER_DOC_SYLLABUS = 220;
  const MAX_TOTAL = 11500;
  for (const d of docs) {
    if (!d.text || chunks.length >= MAX_TOTAL) continue;
    if (!ALLOWED.has(d.section)) continue;
    // Faculty profiles and syllabus books: chunk per extracted page (page
    // numbers preserved for citations) instead of arbitrary word windows
    // over the joined text.
    // OCR'd books store one joined pageText; page-chunking that would keep
    // only its first 4200 chars, so fall through to word windows for them.
    if (
      d.section === "syllabus" &&
      Array.isArray(d.pageTexts) &&
      d.pageTexts.length &&
      (d.pageTexts.length >= 3 || (d.pages || 0) <= 3)
    ) {
      let made = 0;
      d.pageTexts.forEach((pt, pi) => {
        if (made >= PER_DOC_SYLLABUS || chunks.length >= MAX_TOTAL) return;
        const text = String(pt || "").replace(/\s+/g, " ").trim().slice(0, 4200);
        if (text.length < 60) return;
        chunks.push({ id: `${d.id}#p${pi + 1}`, docId: d.id, url: d.url, title: d.title, section: d.section, idx: pi, page: pi + 1, text });
        made += 1;
      });
      if (made) continue;
    }
    if (d.section === "faculty" && Array.isArray(d.pageTexts) && d.pageTexts.length) {
      let made = 0;
      d.pageTexts.forEach((pt, pi) => {
        if (made >= 10 || chunks.length >= MAX_TOTAL) return;
        const text = String(pt || "").replace(/\s+/g, " ").trim().slice(0, 4200);
        if (text.length < 60) return;
        chunks.push({ id: `${d.id}#p${pi + 1}`, docId: d.id, url: d.url, title: d.title, section: d.section, idx: pi, page: pi + 1, text });
        made += 1;
      });
      if (made) continue;
    }
    const words = d.text.split(/\s+/).filter(Boolean);
    const perDoc = d.section === "syllabus" ? PER_DOC_SYLLABUS : PER_DOC;
    let idx = 0;
    for (let i = 0; i < words.length && idx < perDoc && chunks.length < MAX_TOTAL; i += PDF_CHUNK_WORDS - PDF_CHUNK_OVERLAP) {
      const text = words.slice(i, i + PDF_CHUNK_WORDS).join(" ");
      if (!text) continue;
      chunks.push({ id: `${d.id}#c${idx}`, docId: d.id, url: d.url, title: d.title, section: d.section, idx, text });
      idx++;
      if (i + PDF_CHUNK_WORDS >= words.length) break;
    }
  }
  return chunks;
}

function buildDocIndex(chunks) {
  const postings = new Map();
  const df = new Map();
  let totalLen = 0;
  chunks.forEach((c, idx) => {
    const toks = T.lemmaTokens(`${c.title} ${c.title} ${c.text}`);
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    for (const [t, n] of tf) {
      if (!postings.has(t)) postings.set(t, []);
      postings.get(t).push([idx, n]);
      df.set(t, (df.get(t) || 0) + 1);
    }
    totalLen += toks.length;
  });
  return {
    avgLen: totalLen / Math.max(chunks.length, 1),
    chunks,
    postings: Object.fromEntries([...postings.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
    df: Object.fromEntries([...df.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
  };
}

/**
 * Source manifest: every discovered source with extraction/indexing status
 * and the failure reason where applicable — nothing is silently skipped.
 * Written to docs/source_manifest.json (repository evidence, not runtime).
 */
function buildSourceManifest(pages, docs, chunks, failures, excluded) {
  const chunkedDocIds = new Set((chunks || []).map((c) => c.docId));
  const entries = [];
  for (const p of pages || []) {
    entries.push({
      url: p.url, title: p.title || "", contentType: "webpage", department: deptFromUrl(p.url) || "",
      extractionStatus: p.thin ? "thin" : "indexed", indexingStatus: "indexed",
      lastChecked: p.fetchedAt || p.lastUpdated || "", error: "",
    });
  }
  for (const d of docs || []) {
    const prof = isProfilePdfUrl(d.url);
    const seg = String(d.url || "").match(/\/profiles\/([^/]+)/i);
    let department = d.section || "";
    if (seg) {
      try { department = decodeURIComponent(seg[1]); } catch (_) {}
    }
    entries.push({
      url: d.url, title: d.title || "", contentType: prof ? "faculty-profile-pdf" : d.contentType || d.kind || "pdf",
      department, regulation: (d.metadata && d.metadata.regulation) || "", programme: (d.metadata && d.metadata.programme) || "",
      semester: (d.metadata && d.metadata.semester) || "", year: (d.metadata && d.metadata.year) || "",
      date: (d.metadata && d.metadata.date) || "", hash: d.hash || "",
      sourceParent: d.sourceParent || "", archivePath: d.archivePath || "",
      extractionStatus: d.skipped ? "skipped" : d.catalogOnly ? "catalog-only" : d.text ? "indexed" : d.needsOcr ? "needs-ocr" : "empty",
      indexingStatus: chunkedDocIds.has(d.id) ? "chunk-indexed" : "card-indexed",
      lastChecked: d.fetchedAt || "",
      error: d.skipped ? String(d.skipReason || "skipped").slice(0, 300) : d.catalogOnly ? "body not downloaded; metadata indexed from link" : d.needsOcr ? "less than 80 chars extracted (OCR may be needed)" : "",
    });
  }
  for (const f of failures || []) {
    entries.push({
      url: f.url || "", title: "", contentType: f.kind === "pdf" ? "pdf" : "webpage", department: "",
      extractionStatus: "failed", indexingStatus: "not-indexed", lastChecked: "",
      error: String(f.error || (f.status ? `HTTP ${f.status}` : "fetch failed")).slice(0, 300),
    });
  }
  for (const x of excluded || []) {
    const u = String(x.url || "");
    const ext = (u.split("?")[0].match(/\.([a-z0-9]+)$/i) || [])[1] || "webpage";
    entries.push({
      url: u, title: "", contentType: ext.toLowerCase(), department: "",
      extractionStatus: "excluded", indexingStatus: "not-indexed", lastChecked: "",
      error: String(x.reason || "excluded").slice(0, 300),
    });
  }
  entries.sort((a, b) => String(a.url).localeCompare(String(b.url)));
  return { generatedAt: NOW, total: entries.length, entries };
}

function buildSitemap(cards) {
  // Keep this prompt budget around ~10k tokens: id | section | title | a few
  // high-signal aliases only (no summaries/questions).
  const web = cards
    .filter((c) => c.kind === "web" && !c.thin)
    .sort((a, b) => a.section.localeCompare(b.section) || a.id.localeCompare(b.id));
  const lines = ["AITAM SITE MAP (id | section | title | aliases)"];
  for (const c of web) {
    const aliases = (c.synonyms || [])
      .filter((s) => s && s.length <= 28 && s.toLowerCase() !== String(c.title || "").toLowerCase())
      .slice(0, 3)
      .join("; ");
    lines.push(`${c.id} | ${c.section} | ${compact(c.title, 56)} | ${compact(aliases, 76)}`);
  }
  return lines.join("\n");
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  let pagesIn = readJson(path.join(CRAWL, "pages.json"), null);
  let pdfsIn = readJson(path.join(CRAWL, "pdfs.json"), null);
  const filesIn = readJson(path.join(CRAWL, "files.json"), []);
  const failures = readJson(path.join(CRAWL, "failures.json"), []);
  const excluded = readJson(path.join(CRAWL, "excluded.json"), []);
  let source = "crawl";
  if (!Array.isArray(pagesIn) || !pagesIn.length) {
    // Fallback to the legacy knowledge file so the build still works offline.
    const legacy = readJson(LEGACY, []);
    pagesIn = legacy.filter((p) => p.type === "html").map((p) => ({
      url: p.url, title: p.title, text: p.text, tables: [], images: [], pdfLinks: [], facultyEntries: [],
      fetchedAt: p.lastSeen || "", source: "legacy",
    }));
    pdfsIn = legacy.filter((p) => p.type === "pdf").map((p) => ({
      url: p.url, title: p.title, text: p.text, pages: 0, bytes: 0, extractor: "legacy", ocr: false, needsOcr: false,
    }));
    source = "legacy-college_data";
  }
  const { pages, cards: pageCards } = buildPages(pagesIn);
  // Attach page ids to faculty entries before entity extraction.
  for (const p of pages) {
    const orig = pagesIn.find((x) => x.url === p.url);
    if (orig && orig.facultyEntries) p.facultyEntries = orig.facultyEntries;
  }
  // PDF catalog: all links discovered on HTML pages + sitemap-derived URLs.
  const catalogMap = new Map();
  for (const p of pagesIn) {
    for (const l of p.pdfLinks || []) {
      if (l.url && !catalogMap.has(l.url)) catalogMap.set(l.url, { url: l.url, label: l.label || "" });
    }
  }
  const catalog = [...catalogMap.values()];
  const { docs, cards: pdfCards } = buildPdfCards(pdfsIn || [], pageCards, catalog, filesIn);

  const faculty = enrichFacultyWithProfiles(parseFaculty(pages), docs);
  const contacts = parseContacts(pages, faculty);
  const leadership = parseLeadership(pages, contacts);
  const programs = parsePrograms(pages, faculty);
  const departments = parseDepartments(pages, faculty, programs);
  const fees = parseFees(pages);
  const transport = parseTransport(pages);
  const placements = parsePlacements(pages);
  const hostel = parseHostel(pages);
  const accreditation = parseAccreditation(pages);
  const research = parseResearch(pages, contacts);

  const cards = [...pageCards, ...pdfCards];
  const index = buildIndex(cards);
  const docChunks = buildDocChunks(docs);
  const docsIndex = buildDocIndex(docChunks);
  const sitemap = buildSitemap(cards);

  // Regulation entities derived from document metadata (provenance: the
  // documents themselves). Links are recorded only where a source states
  // them; unknown faculty-subject allocations stay unknown at runtime.
  const regulationMap = new Map();
  for (const d of docs) {
    const regs = new Set();
    const meta = d.meta || d.metadata || {};
    for (const v of [meta.regulation, d.regulation, ...(Array.isArray(d.regulations) ? d.regulations : [])]) {
      if (v) regs.add(String(v).toUpperCase());
    }
    for (const r of regs) {
      if (!regulationMap.has(r)) regulationMap.set(r, { id: `regulation:${r.toLowerCase()}`, code: r, documents: 0, sourceUrl: d.url, urls: [] });
      const rec = regulationMap.get(r);
      rec.documents += 1;
      if (rec.urls.length < 5) rec.urls.push(d.url);
    }
  }
  const regulations = [...regulationMap.values()].sort((a, b) => a.code.localeCompare(b.code));

  const entities = {
    generatedAt: NOW,
    faculty,
    programs,
    departments,
    regulations,
    leadership,
    contacts,
    fees,
    hostel,
    transport,
    placements,
    accreditation,
    research,
  };

  // Source manifest evidence (docs/, not shipped in the function bundle),
  // then drop transient pageTexts so docs.json stays lean — page-aware
  // chunks already carry the text and page numbers.
  const sourceManifest = buildSourceManifest(pages, docs, docChunks, failures, excluded);
  for (const d of docs) delete d.pageTexts;

  // ---- Stage every output, validate hard quality gates, then publish -----
  // A degraded/4-page/Cloudflare-challenge build MUST NOT overwrite the last
  // valid data/kb snapshot. Writing to a staging folder and validating before
  // any target file is replaced gives that guarantee (and makes the publish
  // step an ordered set of file replacements with MANIFEST.json last).
  const staging = path.join(ROOT, "data", `.kb-staging-${process.pid}-${Date.now()}`);
  fs.mkdirSync(staging, { recursive: true });
  const stageWrite = (name, obj) => {
    const fp = path.join(staging, name);
    // Compact JSON for data files: pretty-printing huge posting arrays and
    // chunks doubles the file size (docs.json went ~90MB -> 155MB) and pushes
    // the deploy bundle toward platform limits. JSON.parse is unaffected.
    fs.writeFileSync(fp, JSON.stringify(obj));
    return fp;
  };
  const sf = {
    pages: stageWrite("pages.json", pages),
    cards: stageWrite("cards.json", cards),
    docs: stageWrite("docs.json", { documents: docs, chunks: docsIndex.chunks, index: docsIndex }),
    entities: stageWrite("entities.json", entities),
    index: stageWrite("index.json", index),
    sitemap: (() => { const fp = path.join(staging, "sitemap.txt"); fs.writeFileSync(fp, sitemap + "\n"); return fp; })(),
    pdf_catalog: stageWrite("pdf_catalog.json", catalog),
    file_catalog: stageWrite("file_catalog.json", (filesIn || []).map((f) => ({ url: f.url, title: f.title || "", kind: f.kind || "", skipped: Boolean(f.skipped), skipReason: f.skipReason || "", sourceParent: f.sourceParent || "", archivePath: f.archivePath || "" }))),
    source_manifest: stageWrite("source_manifest.json", sourceManifest),
  };

  const manifest = {
    builtAt: NOW,
    source,
    pages: pages.length,
    pdfsDownloaded: docs.filter((d) => !d.catalogOnly && isPdfUrl(d.url)).length,
    pdfsCatalogOnly: docs.filter((d) => d.catalogOnly).length,
    filesIndexed: docs.filter((d) => !isPdfUrl(d.url) && !d.skipped).length,
    filesSkipped: docs.filter((d) => !isPdfUrl(d.url) && d.skipped).length,
    filesFailed: failures.filter((f) => f.kind !== "html" && f.kind !== "pdf").length,
    genericDocs: docs.filter((d) => !isPdfUrl(d.url)).length,
    pdfChunks: docsIndex.chunks.length,
    cards: cards.length,
    webpageCards: pageCards.length,
    pdfCards: pdfCards.length,
    thinPages: pages.filter((p) => p.thin).length,
    emptyPdfs: docs.filter((d) => isPdfUrl(d.url) && !d.text && !d.catalogOnly).length,
    ocrPdfs: docs.filter((d) => d.ocr).length,
    sitemapChars: sitemap.length,
    sitemapTokensApprox: Math.round(sitemap.length / 4),
    indexBytes: fs.statSync(sf.index).size,
    cardsBytes: fs.statSync(sf.cards).size,
    pagesBytes: fs.statSync(sf.pages).size,
    docsBytes: fs.statSync(sf.docs).size,
    faculty: faculty.length,
    facultyProfilesIndexed: docs.filter((d) => isProfilePdfUrl(d.url)).length,
    facultyProfilesWithText: docs.filter((d) => isProfilePdfUrl(d.url) && (d.text || "").length >= 80).length,
    facultyProfileChunks: docChunks.filter((c) => c.section === "faculty").length,
    sourceManifestEntries: sourceManifest.total,
    programs: programs.length,
    departments: departments.length,
    leadership: leadership.length,
    contacts: contacts.length,
    research: Boolean(research && research.unitName),
    researchCoordinators: research ? research.coordinators.length : 0,
    researchDocuments: research ? research.documents.length : 0,
    crawlFailures: failures.length,
    excludedUrls: excluded.length,
    coverage: {
      pagesInCrawl: pagesIn.length,
      pageDuplicates: pagesIn.length - pages.length,
      failedHtml: failures.filter((f) => f.kind === "html").length,
      failedPdfs: failures.filter((f) => f.kind === "pdf").length,
      pdfCatalogUrls: catalog.length,
    },
  };

  const previousManifest = readJson(path.join(OUT, "MANIFEST.json"), null);
  const validation = validateKb({ manifest, entities, pages, cards, previousManifest });
  if (!validation.ok) {
    fs.rmSync(staging, { recursive: true, force: true });
    console.error("KB QUALITY GATE FAILED — data/kb was NOT overwritten.");
    for (const e of validation.errors) console.error(`  ✗ ${e}`);
    for (const w of validation.warnings) console.warn(`  ! ${w}`);
    process.exitCode = 1;
    return;
  }
  for (const w of validation.warnings) console.warn(`WARNING: ${w}`);

  const stagedManifest = path.join(staging, "MANIFEST.json");
  fs.writeFileSync(stagedManifest, JSON.stringify(manifest, null, 2));

  const publish = (from, to) => {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try {
      fs.renameSync(from, to);
    } catch (_) {
      fs.copyFileSync(from, to);
      fs.rmSync(from, { force: true });
    }
  };
  // Data files first, MANIFEST last so readers never see a new version
  // pointer while the files behind it are still from the previous build.
  publish(sf.pages, path.join(OUT, "pages.json"));
  publish(sf.cards, path.join(OUT, "cards.json"));
  publish(sf.docs, path.join(OUT, "docs.json"));
  publish(sf.entities, path.join(OUT, "entities.json"));
  publish(sf.index, path.join(OUT, "index.json"));
  publish(sf.sitemap, path.join(OUT, "sitemap.txt"));
  publish(sf.pdf_catalog, path.join(OUT, "pdf_catalog.json"));
  publish(sf.file_catalog, path.join(OUT, "file_catalog.json"));
  publish(sf.source_manifest, path.join(ROOT, "docs", "source_manifest.json"));
  publish(stagedManifest, path.join(OUT, "MANIFEST.json"));
  fs.rmSync(staging, { recursive: true, force: true });

  console.log(JSON.stringify(manifest, null, 2));
  if (manifest.faculty < 250) console.warn(`WARNING: only ${manifest.faculty} faculty parsed (expected ~336).`);
  if (manifest.sitemapTokensApprox > 14000) console.warn(`WARNING: site map is ${manifest.sitemapTokensApprox} tokens (>10k target).`);
}

if (require.main === module) {
  Promise.resolve()
    .then(main)
    .catch((err) => {
      console.error("build_knowledge failed:", err && err.stack ? err.stack : err);
      process.exitCode = 1;
    });
}

module.exports = {
  parseFacultyProfile,
  facultyAliases,
  enrichFacultyWithProfiles,
  isProfilePdfUrl,
  parsePrograms,
  parseResearch,
  buildPages,
};

