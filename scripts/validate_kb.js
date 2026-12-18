#!/usr/bin/env node
/*
 * CLI quality gate for an on-disk AITAM KB snapshot (default: data/kb).
 *
 * Usage:
 *   node scripts/validate_kb.js
 *   node scripts/validate_kb.js --kb-dir data/kb --previous /path/to/old/MANIFEST.json
 *
 * Prints a JSON report to stdout. Hard failures exit 1 (or 2 for a missing /
 * unreadable snapshot) so CI workflows and migration scripts can stop before
 * committing or publishing a degraded dataset.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { validateKb } = require("./lib/kb_quality");

function parseArgs(argv) {
  const args = { kbDir: null, previous: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === "--kb-dir" || a === "--kb") && argv[i + 1]) args.kbDir = argv[++i];
    else if (a === "--previous" && argv[i + 1]) args.previous = argv[++i];
    else if (a.startsWith("--kb-dir=")) args.kbDir = a.slice("--kb-dir=".length);
    else if (a.startsWith("--kb=")) args.kbDir = a.slice("--kb=".length);
    else if (a.startsWith("--previous=")) args.previous = a.slice("--previous=".length);
  }
  return args;
}

function readJson(file, label, errors) {
  if (!fs.existsSync(file)) {
    errors.push(`${label} is missing (${file}).`);
    return null;
  }
  try {
    const raw = fs.readFileSync(file, "utf8");
    if (!raw.trim()) {
      errors.push(`${label} is empty (${file}).`);
      return null;
    }
    return JSON.parse(raw);
  } catch (err) {
    errors.push(`${label} is unreadable/invalid JSON: ${err.message}`);
    return null;
  }
}

function main() {
  const argv = parseArgs(process.argv.slice(2));
  const root = path.resolve(__dirname, "..");
  const kbDir = path.resolve(argv.kbDir || path.join(root, "data", "kb"));
  const readErrors = [];

  const manifest = readJson(path.join(kbDir, "MANIFEST.json"), "MANIFEST.json", readErrors);
  const entities = readJson(path.join(kbDir, "entities.json"), "entities.json", readErrors);
  const pages = readJson(path.join(kbDir, "pages.json"), "pages.json", readErrors);
  const cards = readJson(path.join(kbDir, "cards.json"), "cards.json", readErrors);

  let previousManifest = null;
  if (argv.previous) {
    previousManifest = readJson(path.resolve(argv.previous), "previous MANIFEST.json", readErrors);
  }

  const result = validateKb({
    manifest: manifest || {},
    entities: entities || {},
    pages: Array.isArray(pages) ? pages : [],
    cards: Array.isArray(cards) ? cards : [],
    previousManifest,
  });

  const errors = [...readErrors, ...result.errors];
  const report = {
    ok: errors.length === 0,
    checkedAt: new Date().toISOString(),
    kbDir,
    builtAt: (manifest && manifest.builtAt) || null,
    previousBuiltAt: (previousManifest && previousManifest.builtAt) || null,
    counts: {
      pages: Array.isArray(pages) ? pages.length : 0,
      cards: Array.isArray(cards) ? cards.length : 0,
      programs: entities && Array.isArray(entities.programs) ? entities.programs.length : 0,
      departments: entities && Array.isArray(entities.departments) ? entities.departments.length : 0,
      faculty: entities && Array.isArray(entities.faculty) ? entities.faculty.length : 0,
      leadership: entities && Array.isArray(entities.leadership) ? entities.leadership.length : 0,
      contacts: entities && Array.isArray(entities.contacts) ? entities.contacts.length : 0,
      research: Boolean(entities && entities.research && entities.research.unitName),
    },
    checks: result.checks,
    errors,
    warnings: result.warnings,
  };

  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.ok) process.exitCode = 1;
}

main();
