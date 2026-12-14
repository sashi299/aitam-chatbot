#!/usr/bin/env node
/*
 * Catalogue-derived faculty resolution probe (deterministic, no LLM).
 *
 * Generates natural query variants from every indexed faculty record —
 * full name, employee ID, initial form ("B. Kiran Kumar") and the joined
 * form students actually type ("b.kirankumar") — and checks that the entity
 * resolver returns that person, or (for genuinely ambiguous short forms)
 * offers them as a clarification candidate. Writes reports/faculty_probe.json.
 */
const fs = require("fs");
const path = require("path");
const KB = require("../netlify/functions/lib/knowledge");
const T = require("../netlify/functions/lib/text");

const ROOT = path.resolve(__dirname, "..");
const entities = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "kb", "entities.json"), "utf8"));
const core = { entities, byId: new Map() };

const HONOR = new Set(["dr", "prof", "professor", "sri", "smt", "mr", "mrs", "ms", "miss", "kumari"]);
function partsOf(name) {
  const parts = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t && !HONOR.has(t));
  while (parts.length > 1 && ["phd", "ph", "mtech", "btech", "mba", "mca"].includes(parts[parts.length - 1])) parts.pop();
  return parts;
}

function verdict(r, expectedId) {
  if (!r) return "none";
  if (r.type === "faculty-person") return r.facts && r.facts.employeeId === expectedId ? "person" : "wrong-person";
  if (r.type === "faculty-ambiguous") {
    const vals = ((r.clarify && r.clarify.buttons) || []).map((b) => b.value);
    return vals.includes(expectedId) ? "ambiguous-ok" : "ambiguous-miss";
  }
  return r.type;
}

const cats = {
  fullname: { pass: 0, total: 0, failures: [] },
  employeeid: { pass: 0, total: 0, failures: [] },
  initials: { pass: 0, total: 0, failures: [] },
  joined: { pass: 0, total: 0, failures: [] },
};

function check(cat, q, expectedId, name) {
  const c = cats[cat];
  c.total += 1;
  const r = KB.resolveEntities(core, T.normalizeQuery(q), q, new Map());
  const v = verdict(r, expectedId);
  if (v === "person" || v === "ambiguous-ok") c.pass += 1;
  else if (c.failures.length < 25) c.failures.push({ query: q, name, expectedId, got: v });
}

for (const f of entities.faculty || []) {
  const id = f.employeeId || "";
  const parts = partsOf(f.name);
  check("fullname", f.name, id, f.name);
  if (id && id.length >= 7 && !/X{2,}/.test(id)) check("employeeid", id, id, f.name);
  if (parts.length >= 3) {
    check("initials", `${parts[0][0]}. ${parts.slice(1).join(" ")}`, id, f.name);
    check("joined", `${parts[0][0]}.${parts.slice(1).join("")}`, id, f.name);
  } else if (parts.length === 2) {
    check("joined", parts.join(""), id, f.name);
  }
}

let totalPass = 0;
let totalAll = 0;
const summary = {};
for (const [k, c] of Object.entries(cats)) {
  summary[k] = { pass: c.pass, total: c.total, failures: c.failures };
  totalPass += c.pass;
  totalAll += c.total;
  console.log(`${k}: ${c.pass}/${c.total}`);
}
console.log(`TOTAL ${totalPass}/${totalAll}`);
fs.mkdirSync(path.join(ROOT, "reports"), { recursive: true });
fs.writeFileSync(
  path.join(ROOT, "reports", "faculty_probe.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), totalPass, totalAll, categories: summary }, null, 2),
);
console.log("wrote reports/faculty_probe.json");
