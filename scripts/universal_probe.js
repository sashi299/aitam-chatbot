#!/usr/bin/env node
/*
 * Universal coverage probe (Phase 9): derives test queries from the actual
 * indexed catalogue (data/catalogue.json) and KB, then exercises the
 * deterministic backend paths (filter extraction, static paper search,
 * broad-query clarification, subject-code lookup, syllabus grounding)
 * across every branch/regulation/year-semester the catalogue contains.
 * No LLM calls, no network. Writes reports/universal_probe.json.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const qp = require("../netlify/functions/lib/qp-search");
const { _handleSyllabusIntent } = require("../netlify/functions/chat");

const catalogue = JSON.parse(fs.readFileSync(path.join(ROOT, "data/catalogue.json"), "utf8"));
const papers = catalogue.papers || [];

const distinct = (vals) => [...new Set(vals.filter(Boolean))];
const singleBranch = (p) => {
  const b = String(p.branch || "").trim().toUpperCase();
  return b && !b.includes("/") && b !== "UNKNOWN" && b !== "ALL" ? b : "";
};
const shortSubject = (name) =>
  String(name || "")
    .replace(/[()]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 3)
    .join(" ");
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const tokenOverlap = (a, b) => {
  const A = new Set(norm(a).split(" ").filter((w) => w.length > 2));
  const B = new Set(norm(b).split(" ").filter((w) => w.length > 2));
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const t of A) if (B.has(t)) hit++;
  return hit / Math.min(A.size, B.size);
};
const year4 = (ay) => (String(ay || "").match(/20\d{2}/) || [""])[0];
const ysDigit = (p) => {
  const y = { I: "1", II: "2", III: "3", IV: "4" }[String(p.studentYear || "").toUpperCase()] || "";
  const s = { I: "1", II: "2" }[String(p.semester || "").toUpperCase()] || "";
  return y && s ? `${y}-${s}` : "";
};

async function main() {
  const inventory = {
    papers: papers.length,
    archives: (catalogue.archives || []).length,
    branches: distinct(papers.map(singleBranch)).sort(),
    programmes: distinct(papers.map((p) => p.programme)).sort(),
    regulations: distinct(papers.map((p) => p.regulation)).sort(),
    studentYears: distinct(papers.map((p) => p.studentYear)).sort(),
    semesters: distinct(papers.map((p) => p.semester)).sort(),
    academicYears: distinct(papers.map((p) => p.academicYear)).sort(),
    subjectsWithCodes: papers.filter((p) => p.subjectCode && p.subjectName).length,
    papersWithPages: papers.filter((p) => Array.isArray(p.pages) && p.pages.length).length,
  };
  console.log("inventory:", JSON.stringify(inventory, null, 1));

  const results = [];
  const record = (kind, query, pass, detail) => {
    results.push({ kind, query, pass: Boolean(pass), detail: String(detail || "").slice(0, 200) });
  };

  // One representative paper per single branch (latest academic year first).
  const byBranch = new Map();
  for (const p of papers) {
    const b = singleBranch(p);
    if (!b || !p.subjectName || !p.subjectCode) continue;
    if (!Array.isArray(p.pages) || !p.pages.length) continue;
    const cur = byBranch.get(b);
    if (!cur || String(p.academicYear || "") > String(cur.academicYear || "")) byBranch.set(b, p);
  }

  for (const [branch, p] of [...byBranch.entries()].sort()) {
    const subj = shortSubject(p.subjectName);
    // 1) English paper request
    {
      const q = `${subj} question paper`;
      const ctx = await qp.buildExamContext(q, "");
      const hit = (ctx.papers || []).some(
        (x) => x.subjectCode === p.subjectCode || tokenOverlap(x.subjectName, p.subjectName) >= 0.5,
      );
      record("paper-english", q, hit, `branch=${branch} target=${p.subjectCode} got=${(ctx.papers || []).length}`);
    }
    // 2) Tanglish paper request
    {
      const q = `${subj.split(" ")[0]} paper kavali`;
      const ctx = await qp.buildExamContext(q, "");
      const hit = (ctx.papers || []).some(
        (x) => x.subjectCode === p.subjectCode || tokenOverlap(x.subjectName, p.subjectName) >= 0.5,
      );
      record("paper-tanglish", q, hit, `branch=${branch} target=${p.subjectCode} got=${(ctx.papers || []).length}`);
    }
    // 3) Shorthand: subject + branch + year-sem (no "paper" word)
    {
      const ys = ysDigit(p) || "2-1";
      const q = `${year4(p.academicYear)} ${subj} ${branch} ${ys}`;
      const ctx = await qp.buildExamContext(q, "");
      const hit = (ctx.papers || []).some(
        (x) => x.subjectCode === p.subjectCode || tokenOverlap(x.subjectName, p.subjectName) >= 0.5,
      );
      record("paper-shorthand", q, hit, `branch=${branch} target=${p.subjectCode} got=${(ctx.papers || []).length}`);
    }
    // 4) Subject-code lookup
    {
      const q = `What is the subject code for ${subj}?`;
      const cc = await qp.buildSubjectCodeContext(q, "");
      const hit = Boolean(cc && cc.lines && cc.lines.some((l) => l.includes(p.subjectCode)));
      record("subject-code", q, hit, `branch=${branch} target=${p.subjectCode}`);
    }
  }

  // 5) Broad-query clarification per academic-year prefix present in catalogue
  for (const ay of distinct(papers.map((p) => year4(p.academicYear))).sort().slice(-8)) {
    const q = `${ay} old papers`;
    const clar = qp.buildQpClarification(q, "", null);
    record(
      "broad-clarify",
      q,
      Boolean(clar && clar.buttons.length >= 3 && clar.buttons.every((b) => !b.label.includes("/"))),
      clar ? clar.buttons.map((b) => b.label).join(",") : "no clarify",
    );
  }

  // 6) Syllabus grounding for a spread of branch/year-sem/regulation combos
  const combos = [];
  const seen = new Set();
  for (const p of papers) {
    const b = singleBranch(p);
    const ys = ysDigit(p);
    const reg = String(p.regulation || "").toUpperCase();
    if (!b || !ys || !/^AR\d+$/.test(reg)) continue;
    const key = `${b}|${ys}|${reg}`;
    if (seen.has(key)) continue;
    seen.add(key);
    combos.push({ b, ys, reg });
  }
  // Deterministic spread: newest regulation per branch/year-sem first, cap 14.
  combos.sort((a, b2) => parseInt(b2.reg.slice(2), 10) - parseInt(a.reg.slice(2), 10));
  const picked = [];
  const usedBranchYs = new Set();
  for (const c of combos) {
    const k = `${c.b}|${c.ys}`;
    if (usedBranchYs.has(k)) continue;
    usedBranchYs.add(k);
    picked.push(c);
    if (picked.length >= 14) break;
  }
  for (const c of picked) {
    const q = `${c.b} ${c.ys} ${c.reg} syllabus`;
    const r = await _handleSyllabusIntent(q, "");
    const pass = Boolean(
      r &&
        (r.clarify ||
          r.directReply ||
          (r.extraContext &&
            (/course struct|program struct/i.test(r.extraContext) ||
              /\b\d{2}[A-Z]{2,4}\d{3,4}\b/.test(r.extraContext)))),
    );
    record(
      "syllabus",
      q,
      pass,
      r && r.clarify ? `clarify: ${r.clarify.question}` : r && r.extraContext ? "grounded context" : "null",
    );
  }

  const byKind = {};
  for (const r of results) {
    byKind[r.kind] = byKind[r.kind] || { pass: 0, fail: 0, failures: [] };
    if (r.pass) byKind[r.kind].pass++;
    else {
      byKind[r.kind].fail++;
      if (byKind[r.kind].failures.length < 6) byKind[r.kind].failures.push(r.query);
    }
  }
  const totalPass = results.filter((r) => r.pass).length;
  console.log(`\nTOTAL ${totalPass}/${results.length}`);
  for (const [k, v] of Object.entries(byKind)) {
    console.log(`${k}: ${v.pass} pass, ${v.fail} fail`, v.failures.length ? `fails=${v.failures.join(" ; ")}` : "");
  }

  const outPath = path.join(ROOT, "reports/universal_probe.json");
  fs.writeFileSync(outPath, JSON.stringify({ inventory, byKind, results }, null, 2));
  console.log("wrote", outPath);
}

main().catch((err) => {
  console.error("probe failed:", String((err && err.message) || err).slice(0, 300));
  process.exit(1);
});
