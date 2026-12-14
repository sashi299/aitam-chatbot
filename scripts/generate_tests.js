#!/usr/bin/env node
/*
 * Generate site-derived chat questions: 3-5 per page card, faculty member,
 * programme, department and PDF. 20% is held out from tuning by a stable hash.
 *
 * Output: tests/generated/questions.json
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const KB = path.join(ROOT, "data", "kb");
const OUT = path.join(ROOT, "tests", "generated");

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (_) {
    return fallback;
  }
}

function sha1(s) {
  return crypto.createHash("sha1").update(String(s)).digest("hex");
}

function cleanTitle(t) {
  return String(t || "")
    .replace(/\s*[|–-]\s*Aitam.*$/i, "")
    .replace(/\s*[|–-]\s*Tekkali.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function deptLabel(d) {
  return (
    {
      cse: "CSE",
      ece: "ECE",
      eee: "EEE",
      mech: "Mechanical",
      civil: "Civil",
      it: "IT",
      csm: "CSM (AI & ML)",
      csd: "CSD (Data Science)",
      csc: "CSC (Cyber Security)",
      bsh: "BSH",
      mba: "MBA",
      mca: "MCA",
      bba: "BBA",
      bca: "BCA",
    }[String(d || "").toLowerCase()] || String(d || "").toUpperCase()
  );
}

const items = [];
const seen = new Set();

function add(question, meta) {
  const q = String(question || "").replace(/\s+/g, " ").trim();
  if (q.length < 6 || q.length > 140) return;
  const key = q.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  const id = "g_" + sha1(key).slice(0, 12);
  const h = parseInt(sha1("split|" + id).slice(0, 8), 16);
  const split = h % 5 === 0 ? "holdout" : "tuning";
  items.push({
    id,
    question: q,
    language: meta.language || "en",
    category: meta.category,
    split,
    expected: {
      ids: (meta.ids || []).filter(Boolean),
      urls: (meta.urls || []).filter(Boolean),
      sections: (meta.sections || []).filter(Boolean),
      mustInclude: (meta.mustInclude || []).filter(Boolean).slice(0, 6),
    },
    sourceType: meta.sourceType || "",
    note: meta.note || "",
  });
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

function titleKey(t) {
  return String(t || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !["of", "the", "and", "a", "an", "in", "for"].includes(w))
    .join(" ");
}

function isGenericTitle(t) {
  const s = String(t || "").trim().toLowerCase();
  return !s || s === "aitam" || s === "home" || s === "aitam tekkali";
}

function main() {
  const cards = readJson(path.join(KB, "cards.json"), null);
  if (!Array.isArray(cards) || !cards.length) {
    console.error("No data/kb/cards.json. Run: npm run build:knowledge");
    process.exit(1);
  }
  const entities = readJson(path.join(KB, "entities.json"), {});
  const web = cards.filter((c) => c.kind === "web");
  const pdfs = cards.filter((c) => c.kind === "pdf");

  /* ---- pages: 3-5 questions each ---- */
  // Canonical pages first so generic questions (e.g. "B.Tech fee") attach to
  // the authoritative page rather than an incidental same-section page.
  const CANONICAL = [
    "collegefee", "btech", "mtech", "programs", "hostels", "transport", "placements",
    "admissions", "contact", "departments", "faculty", "principalmessage",
    "directormessage", "chairmanmessage", "library", "about",
  ];
  const rankOf = (c) => {
    const slug = String(c.url || "").split("/").pop().replace(/\.php.*$/i, "").toLowerCase();
    const i = CANONICAL.indexOf(slug);
    return i < 0 ? 100 : i;
  };
  const webOrdered = [...web].sort((a, b) => rankOf(a) - rankOf(b));
  // Many pages share one title (e.g. 32 CSE sub-pages titled "Computer
  // Science & Engineering"). A title-derived question is genuinely ambiguous
  // across those pages, so its expectation lists every same-title page's URL
  // (the answer must still contain the right content; mustInclude unchanged).
  const byTitleKey = new Map();
  for (const c of web) {
    const k = titleKey(cleanTitle(c.title));
    if (!k || isGenericTitle(cleanTitle(c.title))) continue;
    if (!byTitleKey.has(k)) byTitleKey.set(k, []);
    byTitleKey.get(k).push(c);
  }
  const titlePeerUrls = (c) => {
    const peers = byTitleKey.get(titleKey(cleanTitle(c.title))) || [c];
    return [...new Set(peers.map((p) => p.url))];
  };
  const titlePeerIds = (c) => {
    const peers = byTitleKey.get(titleKey(cleanTitle(c.title))) || [c];
    return [...new Set(peers.map((p) => p.id))];
  };
  for (const c of webOrdered) {
    if (c.thin && !(c.questions || []).length) continue;
    const cleaned = cleanTitle(c.title);
    const generic = isGenericTitle(cleaned);
    const title = generic ? humanSlug(c.url) || cleaned || c.id : cleaned || c.id;
    const qs = (c.questions || []).slice(0, 3);
    while (qs.length < 3) qs.push(`Tell me about ${title}`);
    for (const q of qs) {
      add(q, {
        category: c.section === "general" ? "page" : c.section,
        ids: generic ? [c.id] : titlePeerIds(c),
        urls: generic ? [c.url] : titlePeerUrls(c),
        sections: [c.section],
        sourceType: "page",
      });
    }
    if (!generic) {
      add(`AITAM లో ${title} గురించి చెప్పండి`, {
        category: c.section === "general" ? "page" : c.section,
        language: "te",
        ids: titlePeerIds(c),
        urls: titlePeerUrls(c),
        sections: [c.section],
        sourceType: "page",
      });
      add(`${title} gurinchi cheppandi`, {
        category: c.section === "general" ? "page" : c.section,
        language: "tanglish",
        ids: titlePeerIds(c),
        urls: titlePeerUrls(c),
        sections: [c.section],
        sourceType: "page",
      });
    }
  }

  /* ---- faculty: 4 questions each ---- */
  for (const f of entities.faculty || []) {
    const url = f.sourceUrl;
    const ids = [f.sourceId];
    const label = deptLabel(f.department);
    add(`Who is ${f.name}?`, { category: "faculty", ids, urls: [url], sections: ["faculty"], mustInclude: [f.name], sourceType: "faculty" });
    add(`What is the designation of ${f.name}?`, {
      category: "faculty",
      ids,
      urls: [url],
      sections: ["faculty"],
      mustInclude: [f.name, f.designation].filter(Boolean),
      sourceType: "faculty",
    });
    add(`${f.name} gurinchi cheppandi`, {
      category: "faculty",
      language: "tanglish",
      ids,
      urls: [url],
      sections: ["faculty"],
      mustInclude: [f.name],
      sourceType: "faculty",
    });
    add(`${label} faculty ${f.name} qualification enti?`, {
      category: "faculty",
      language: "tanglish",
      ids,
      urls: [url],
      sections: ["faculty"],
      mustInclude: [f.name],
      sourceType: "faculty",
    });
  }

  /* ---- programmes: 3 questions each ---- */
  const cardBySlug = (slug) =>
    web.find((c) => String(c.url || "").toLowerCase().includes("/" + slug.toLowerCase()));
  for (const p of entities.programs || []) {
    // Skip parse-artifact rows with unbalanced parentheses in the branch name
    // (e.g. mtech.php's "ARTIFICIAL INTELLIGENCE AND MACHINE LEARNING)"):
    // the generated question would be malformed and duplicates a clean row.
    const joined = `${p.program} ${p.branch}`;
    if ((joined.match(/\(/g) || []).length !== (joined.match(/\)/g) || []).length) continue;
    const ids = [p.sourceId];
    const urls = [p.sourceUrl];
    // Degree-level pages (btech.php / mtech.php / programs.php) carry the same
    // intake table, so all of them are valid evidence pages for intake.
    const canonicalSlug = /b\.?\s*tech/i.test(p.program) ? "btech.php" : /m\.?\s*tech/i.test(p.program) ? "mtech.php" : "programs.php";
    const canonical = cardBySlug(canonicalSlug);
    if (canonical && !urls.includes(canonical.url)) {
      urls.push(canonical.url);
      ids.push(canonical.id);
    }
    const programsPage = cardBySlug("programs.php");
    if (programsPage && !urls.includes(programsPage.url)) {
      urls.push(programsPage.url);
      ids.push(programsPage.id);
    }
    add(`What is the intake for ${p.program} ${p.branch} at AITAM?`, {
      category: "programs",
      ids,
      urls,
      sections: ["programs"],
      mustInclude: [p.intake].filter(Boolean),
      sourceType: "program",
    });
    add(`${p.program} ${p.branch} seats how many?`, {
      category: "programs",
      language: "tanglish",
      ids,
      urls,
      sections: ["programs"],
      mustInclude: [p.intake].filter(Boolean),
      sourceType: "program",
    });
    add(`Tell me about the ${p.program} ${p.branch} programme`, {
      category: "programs",
      ids,
      urls,
      sections: ["programs"],
      sourceType: "program",
    });
  }

  /* ---- departments: 4 questions each ---- */
  const cardById = new Map(web.map((c) => [c.id, c]));
  const contactPage = cardBySlug("contact.php");
  for (const d of entities.departments || []) {
    const ids = [d.sourceId, d.facultyPageId].filter(Boolean);
    const urls = [d.sourceUrl].filter(Boolean);
    // Faculty-count / HOD facts live on the department page, its faculty
    // page and (for HOD contact details) the contact page; all are valid
    // evidence for these entity questions.
    const facCard = d.facultyPageId ? cardById.get(d.facultyPageId) : null;
    if (facCard && !urls.includes(facCard.url)) urls.push(facCard.url);
    if (contactPage && !urls.includes(contactPage.url)) {
      urls.push(contactPage.url);
      ids.push(contactPage.id);
    }
    const label = deptLabel(d.key);
    add(`Who is the HOD of ${label} department?`, {
      category: "departments",
      ids,
      urls,
      sections: ["departments"],
      mustInclude: [d.hod].filter(Boolean),
      sourceType: "department",
    });
    add(`How many faculty members are in ${label}?`, {
      category: "departments",
      ids,
      urls,
      sections: ["departments", "faculty"],
      mustInclude: [String(d.facultyCount || "")].filter((x) => x && x !== "0"),
      sourceType: "department",
    });
    add(`${label} department details cheppandi`, {
      category: "departments",
      language: "tanglish",
      ids,
      urls,
      sections: ["departments"],
      mustInclude: [d.hod].filter(Boolean),
      sourceType: "department",
    });
    add(`${label} విభాగం గురించి చెప్పండి`, {
      category: "departments",
      language: "te",
      ids,
      urls,
      sections: ["departments"],
      sourceType: "department",
    });
  }

  /* ---- fees ---- */
  for (const f of entities.fees || []) {
    const num = f.aCategory || f.bCategory;
    add(`What is the ${f.program} fee at AITAM?`, {
      category: "fees",
      ids: [f.sourceId],
      urls: [f.sourceUrl],
      sections: ["fees"],
      mustInclude: [num ? Number(num).toLocaleString("en-IN") : ""].filter(Boolean),
      sourceType: "fee",
    });
    add(`${f.program} fee entha?`, {
      category: "fees",
      language: "tanglish",
      ids: [f.sourceId],
      urls: [f.sourceUrl],
      sections: ["fees"],
      mustInclude: [num ? Number(num).toLocaleString("en-IN") : ""].filter(Boolean),
      sourceType: "fee",
    });
  }

  /* ---- section-specific cards ---- */
  const bySection = (s) => web.filter((c) => c.section === s);
  const sectionQuestions = {
    hostel: ["AITAM hostel facilities enti?", "Are there separate boys and girls hostels?", "Hostel fee and mess details cheppandi"],
    transport: ["AITAM bus routes enti?", "Which towns are covered by college buses?", "College bus fee entha?"],
    placements: ["AITAM placements ela unnayi?", "How many students are placed?", "Top recruiters and packages enti?"],
    admissions: ["AITAM admission process ela untundi?", "How to join B.Tech at AITAM?", "EAPCET counselling and Category-B admission details"],
    contact: ["AITAM contact number enti?", "College address cheppandi", "Principal phone number and email"],
    leadership: ["Who is the principal of AITAM?", "Who is the director of AITAM?", "Who is the chairman of AITAM?"],
    examinations: ["AITAM exam timetable", "Latest exam circulars", "How to check results?"],
    library: ["AITAM library timings", "Library rules and books", "Digital library and journals"],
    syllabus: ["B.Tech CSE syllabus AR25", "Where can I download the syllabus?", "Regulation AR23 subjects"],
  };
  for (const [section, qs] of Object.entries(sectionQuestions)) {
    const cardsFor = bySection(section);
    if (!cardsFor.length) continue;
    for (const q of qs) {
      add(q, {
        category: section,
        sections: [section],
        sourceType: "section",
      });
    }
  }

  /* ---- PDFs: 3 questions each ---- */
  let skippedCryptic = 0;
  const isCryptic = (t) => {
    const s = String(t || "").trim();
    if (s.length < 7) return true;
    if (/^microsoft word\b/i.test(s) && s.length < 40) return true;
    if (/^\d[\d\s./-]*$/.test(s)) return true;
    const words = s.toLowerCase().match(/[a-z]{4,}/g) || [];
    return words.length < 2;
  };
  const pdfPeerUrls = (c) => {
    const k = titleKey(cleanTitle(c.title));
    if (!k) return [c.url];
    return [...new Set(pdfs.filter((p) => titleKey(cleanTitle(p.title)) === k).map((p) => p.url))];
  };
  const pdfPeerIds = (c) => {
    const k = titleKey(cleanTitle(c.title));
    if (!k) return [c.id];
    return [...new Set(pdfs.filter((p) => titleKey(cleanTitle(p.title)) === k).map((p) => p.id))];
  };
  for (const c of pdfs) {
    if (c.thin) continue;
    const title = cleanTitle(c.title).slice(0, 110) || c.id;
    if (isCryptic(title)) {
      skippedCryptic += 1;
      continue;
    }
    const meta = {
      category: c.section === "general" ? "pdf" : c.section,
      ids: pdfPeerIds(c),
      urls: pdfPeerUrls(c),
      sections: [c.section],
      sourceType: "pdf",
    };
    add(`What does the document "${title}" contain?`, meta);
    add(`${title} details`, meta);
    add(`${title} PDF gurinchi cheppandi`, { ...meta, language: "tanglish" });
  }

  fs.mkdirSync(OUT, { recursive: true });
  const split = { tuning: 0, holdout: 0 };
  const byCategory = {};
  for (const it of items) {
    split[it.split] += 1;
    const cat = (byCategory[it.category] = byCategory[it.category] || { total: 0, holdout: 0, tuning: 0 });
    cat.total += 1;
    cat[it.split] += 1;
  }
  const out = {
    generatedAt: new Date().toISOString(),
    source: "data/kb/cards.json + entities.json",
    total: items.length,
    split,
    byCategory,
    items,
  };
  fs.writeFileSync(path.join(OUT, "questions.json"), JSON.stringify(out, null, 1));
  console.log(
    JSON.stringify(
      {
        total: items.length,
        split,
        categories: Object.keys(byCategory).length,
        skippedCrypticPdfTitles: skippedCryptic,
        output: path.join(OUT, "questions.json"),
      },
      null,
      2
    )
  );
}

main();
