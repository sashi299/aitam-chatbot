#!/usr/bin/env node
"use strict";

// Weekly failed-question review (zero dependencies).
//
//   node scripts/weekly_failures.js [--days 7] [--limit 50]
//
// Reads data/traffic/events.jsonl via netlify/functions/lib/traffic.js,
// groups failures by normalized question (thumbs down OR low confidence OR
// no sources), and writes:
//   reports/weekly_failed_questions.json
//   reports/weekly_failed_questions.md
//
// Will be wired as `npm run failures`.

const fs = require("fs");
const path = require("path");
const { readEvents, summarizeFailures } = require("../netlify/functions/lib/traffic");

const REPO_ROOT = path.resolve(__dirname, "..");
const REPORT_DIR = path.join(REPO_ROOT, "reports");
const JSON_FILE = path.join(REPORT_DIR, "weekly_failed_questions.json");
const MD_FILE = path.join(REPORT_DIR, "weekly_failed_questions.md");
const TOP_DEFAULT = 50;

function parseArgs(argv) {
  const args = { days: 7, limit: TOP_DEFAULT };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const [name, inline] = arg.includes("=") ? arg.split(/=(.*)/s) : [arg, null];
    const next = () => (inline !== null ? inline : argv[++i]);
    if (name === "--days") args.days = Number(next());
    else if (name === "--limit") args.limit = Number(next());
  }
  if (!Number.isFinite(args.days) || args.days < 0) args.days = 7;
  if (!Number.isInteger(args.limit) || args.limit < 1) args.limit = TOP_DEFAULT;
  return args;
}

const args = parseArgs(process.argv);

function mdEscape(value) {
  return String(value == null ? "" : value)
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

function truncate(value, max) {
  const s = String(value == null ? "" : value).trim();
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

function formatWindow(days) {
  if (!days) return "all recorded time";
  return `last ${days} day${days === 1 ? "" : "s"}`;
}

function buildMarkdown(groups, meta) {
  const lines = [];
  lines.push("# Weekly failed questions - AITAM chatbot");
  lines.push("");
  lines.push(`Generated: ${meta.generatedAt}`);
  lines.push(`Window: ${formatWindow(args.days)}`);
  lines.push(`Events scanned: ${meta.eventsRead}`);
  lines.push(`Failing groups: ${meta.totalGroups} (showing top ${groups.length})`);
  lines.push("");
  lines.push("Criteria: thumbs down OR low confidence OR reply with no sources.");
  lines.push("");

  if (!groups.length) {
    lines.push("No failing questions were recorded in this window.");
    lines.push("");
    return `${lines.join("\n")}\n`;
  }

  lines.push("## Top failed questions");
  lines.push("");
  lines.push("| # | Question | Asked | Downvotes | Low confidence | No sources | Last seen |");
  lines.push("|---:|---|---:|---:|---:|---:|---|");
  groups.forEach((group, index) => {
    lines.push(
      `| ${index + 1} | ${mdEscape(truncate(group.question, 110))} | ${group.count} | ` +
        `${group.downvotes} | ${group.lowConfidence} | ${group.noSource} | ${group.lastSeen || "-"} |`
    );
  });
  lines.push("");
  lines.push("## Details");
  lines.push("");

  groups.forEach((group, index) => {
    lines.push(`### ${index + 1}. ${mdEscape(truncate(group.question, 200))}`);
    lines.push("");
    lines.push(
      `- Asked ${group.count}x, downvotes ${group.downvotes}, low confidence ${group.lowConfidence}, no sources ${group.noSource}`
    );
    lines.push(`- Last seen: ${group.lastSeen || "unknown"}`);
    lines.push(
      `- Sources: ${
        group.sourceIds.length
          ? group.sourceIds.slice(0, 10).join(", ") +
            (group.sourceIds.length > 10 ? ` (+${group.sourceIds.length - 10} more)` : "")
          : "none"
      }`
    );
    lines.push("- Sample reply:");
    lines.push("");
    const reply = truncate(group.sampleReply || "(no reply recorded)", 700);
    for (const replyLine of reply.split(/\r?\n/)) lines.push(`  > ${replyLine || " "}`);
    lines.push("");
  });

  return `${lines.join("\n")}\n`;
}

function main() {
  const generatedAt = new Date().toISOString();
  const events = readEvents({ sinceDays: args.days, limit: 100000 });
  const failures = summarizeFailures(events);
  const groups = failures.slice(0, args.limit);

  const summary = {
    generatedAt,
    windowDays: args.days,
    windowLabel: formatWindow(args.days),
    criteria: ["thumbs_down", "low_confidence", "no_source"],
    eventsRead: events.length,
    totalGroups: failures.length,
    showing: groups.length,
    questions: groups,
  };

  fs.mkdirSync(REPORT_DIR, { recursive: true });
  fs.writeFileSync(JSON_FILE, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  fs.writeFileSync(MD_FILE, buildMarkdown(groups, summary), "utf8");

  console.log(`Weekly failed questions (${formatWindow(args.days)})`);
  console.log(`Events scanned: ${events.length}`);
  console.log(`Failing groups: ${failures.length} (showing top ${groups.length})`);

  if (!groups.length) {
    console.log("No failing questions recorded in this window.");
  } else {
    console.log("");
    groups.slice(0, 5).forEach((group, index) => {
      console.log(
        `${index + 1}. ${truncate(group.question, 90)} - ${group.count} asked, ` +
          `${group.downvotes} down, ${group.lowConfidence} low-confidence, ${group.noSource} no-source`
      );
    });
    if (groups.length > 5) console.log(`... and ${groups.length - 5} more in the report.`);
  }
  console.log("");
  console.log(`Wrote ${MD_FILE}`);
  console.log(`Wrote ${JSON_FILE}`);
}

try {
  main();
} catch (err) {
  console.error(`Weekly report failed: ${err && err.message ? err.message : err}`);
  process.exitCode = 1;
}
