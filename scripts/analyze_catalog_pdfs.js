#!/usr/bin/env node
"use strict";
// Catalog-only PDF analysis (review point 5).
// Classifies every PDF in data/kb/pdf_catalog.json by URL path + link label,
// separates downloaded (data/crawl/pdfs.json) from catalog-only, and extracts
// lightweight metadata (subject/regulation/semester/branch guesses from the
// filename+label) for question-paper and syllabus PDFs so the paper finder
// can return them without downloaded bodies.
// Outputs: docs/catalog_pdf_report.md, reports/catalog_pdfs.json
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "data/kb/pdf_catalog.json"), "utf8"));
const downloaded = JSON.parse(fs.readFileSync(path.join(ROOT, "data/crawl/pdfs.json"), "utf8"));
const normUrl = (u) => String(u || "").toLowerCase().replace(/%20/g, " ").replace(/\s+/g, " ").replace(/([^:])\/\//g, "$1/");
const downloadedUrls = new Set(downloaded.map((d) => normUrl(d.url)));

function classify(url, label) {
  const u = String(url || "").toLowerCase();
  const t = `${url} ${label}`.toLowerCase();
  if (/\/faculty\/profiles?\//.test(u) || /\/files\/faculty\//.test(u)) return "faculty-profiles";
  if (/questionpapers?|question[_-]?papers?|oldpapers?|previouspapers?|\/qp\//.test(u) || /question paper|previous paper|model paper/.test(t)) return "question-papers";
  if (/syllabus|syllabi|coursestructure|course[_-]?structure|academic[_-]?regulations|regulations[_-]?syllabi/.test(t) || /\/Files\/Syllabus|\/syllabus\//i.test(url)) return "syllabus-regulations";
  if (/uploads\/circulars|circulars\/examcell|downloads\/examcell/.test(u)) return "examcell-circulars-timetables";
  if (/\/circulars?\//.test(u)) return "circulars";
  if (/files\/rd\//.test(u)) return "research-publications";
  if (/files\/committees|files\/bos|autonomous\/mom|files\/autonomous|autonomous\//.test(u)) return "governance-committees";
  if (/aqar|naac|\biqac\b|ssr|self[_-]?study/.test(t)) return "naac-aqar-governance";
  if (/\/files\/[\d][^/]*\.pdf$/.test(u)) return "naac-aqar-governance"; // numeric AQAR evidence files, e.g. 1.3.2.b.pdf
  if (/result|timetable|time[_-]?table|notification/.test(t) && /exam|result|timetable/.test(t)) return "results-timetables";
  if (/fee|tuition|scholarship/.test(t)) return "fees";
  if (/admission|brochure|handbook/.test(t)) return "admissions";
  if (/journal|research|publication|conference|ijrte|ijesrt/.test(t)) return "research-publications";
  if (/minutes|governing|academic[_-]?council|mandatory[_-]?disclosure|policy|policies/.test(t)) return "governance-policies";
  if (/result/.test(t) || /timetable/.test(t)) return "results-timetables";
  return "other";
}

const BRANCHES = ["cse", "ece", "eee", "mech", "mechanical", "civil", "aiml", "csd", "csc", "csm", "data science", "cyber security", "information technology", "mba", "mca", "bba", "bca", "b.tech", "m.tech", "bsh"];
function guessMeta(url, label) {
  const t = `${url} ${label}`;
  const low = t.toLowerCase();
  const file = decodeURIComponent(String(url).split("/").pop() || "");
  const stem = file.replace(/\.[^.]+$/, "");
  const codes = [...new Set((stem.match(/[A-Za-z]{2,}\d{2,}[A-Za-z]?/g) || []).map((c) => c.toUpperCase()))];
  const acronyms = [...new Set((stem.match(/\b[A-Z]{2,6}\b/g) || []).filter((c) => !/PDF|AR\d\d|BTECH|MTECH/.test(c)))];
  const reg = (t.match(/\bAR\s?[-_]?\s?(\d{2})\b/i) || [])[1];
  const sem = (t.match(/\b([1-4])\s*[- ]\s*([12])\b/) || []).slice(1).join("-");
  const branch = BRANCHES.find((b) => low.includes(b)) || "";
  return {
    file,
    subjectCodes: codes,
    acronyms: acronyms.slice(0, 4),
    regulation: reg ? `AR${reg}` : "",
    semester: sem,
    branch,
  };
}

const rows = catalog.map((c) => {
  const url = String(c.url || "");
  const label = String(c.label || c.title || "");
  const cat = classify(url, label);
  const isDownloaded = downloadedUrls.has(normUrl(url));
  return { url, label, category: cat, downloaded: isDownloaded, meta: cat === "question-papers" || cat === "syllabus-regulations" ? guessMeta(url, label) : undefined };
});
const catalogOnly = rows.filter((r) => !r.downloaded);

function countBy(list) {
  const m = {};
  for (const r of list) m[r.category] = (m[r.category] || 0) + 1;
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
}

const report = {
  generatedAt: new Date().toISOString(),
  catalogTotal: rows.length,
  downloaded: rows.filter((r) => r.downloaded).length,
  catalogOnly: catalogOnly.length,
  byCategoryCatalogOnly: countBy(catalogOnly),
  byCategoryDownloaded: countBy(rows.filter((r) => r.downloaded)),
  byCategoryAll: countBy(rows),
};

const qpSyllabusOnly = catalogOnly.filter((r) => r.category === "question-papers" || r.category === "syllabus-regulations");
const md = [];
md.push("# Catalog-only PDF Analysis", "", `Generated: ${report.generatedAt} by \`scripts/analyze_catalog_pdfs.js\``, "");
md.push(`- PDF catalog entries (data/kb/pdf_catalog.json): **${report.catalogTotal}**`);
md.push(`- Downloaded & body-extracted: **${report.downloaded}**`);
md.push(`- Catalog-only (URL + link label known, body NOT downloaded): **${report.catalogOnly}**`);
md.push("", "## Catalog-only PDFs by type", "", "| Category | Count |", "|---|---:|");
for (const [k, v] of Object.entries(report.byCategoryCatalogOnly)) md.push(`| ${k} | ${v} |`);
md.push("", "## Downloaded PDFs by type (for comparison)", "", "| Category | Count |", "|---|---:|");
for (const [k, v] of Object.entries(report.byCategoryDownloaded)) md.push(`| ${k} | ${v} |`);
md.push("", `## Question papers + syllabi stuck in catalog-only (${qpSyllabusOnly.length} PDFs)`, "");
md.push("These are the ones students ask about most. The paper finder now returns them from catalog metadata (title/subject/regulation/semester/branch guesses parsed from filename + link label) even though bodies are not downloaded. Body indexing specific high-demand syllabi can be raised by increasing `--max-pdfs` in the crawl priority order.", "");
for (const r of qpSyllabusOnly.slice(0, 60)) {
  const m = r.meta || {};
  md.push(`- [${r.category}] ${r.label || r.url} — ${r.url} | codes: ${(m.subjectCodes || []).join(",") || "-"} regulation: ${m.regulation || "-"} semester: ${m.semester || "-"} branch: ${m.branch || "-"}`);
}
if (qpSyllabusOnly.length > 60) md.push("", `…and ${qpSyllabusOnly.length - 60} more in \`reports/catalog_pdfs.json\`.`);
md.push("", "## Notes", "", "- Classification is by URL path + link label keywords (heuristic); counts are therefore approximate for ambiguous titles.", "- Faculty-profile PDFs are intentionally excluded from body download (entities carry the faculty facts).", "- The earlier coverage report counts 1,458 catalog-only of 2,011 discovered; this analysis covers the 1,865-entry KB PDF catalog (downloaded + catalog-only kept by the builder). Difference = failed/excluded/profile URLs not carried into the KB catalog.", "");

fs.mkdirSync(path.join(ROOT, "docs"), { recursive: true });
fs.mkdirSync(path.join(ROOT, "reports"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "docs/catalog_pdf_report.md"), md.join("\n") + "\n", "utf8");
fs.writeFileSync(path.join(ROOT, "reports/catalog_pdfs.json"), JSON.stringify({ report, catalogOnly }, null, 2), "utf8");
console.log(JSON.stringify(report, null, 2));
