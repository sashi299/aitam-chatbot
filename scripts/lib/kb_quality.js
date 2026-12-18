"use strict";
/*
 * Hard data-quality gates for the AITAM knowledge base.
 *
 * Used by scripts/build_knowledge.js BEFORE it overwrites data/kb/* and by
 * scripts/validate_kb.js (CI / manual / pre-migration). A crawler run that
 * indexed Cloudflare verification pages or a collapsed snapshot must fail
 * here, so the last known-good dataset is preserved untouched.
 */

const CHALLENGE_RE =
  /one moment,?\s*please|just a moment|checking your browser|please wait while your request is being verified|verify you are human|cf-browser-verification|challenge-platform|attention required!?\s*\|\s*cloudflare|ray id:\s*[a-f0-9]{8,}/i;

const OFFICIAL_HOST_RE = /(^|\.)adityatekkali\.edu\.in$/i;

function hostOf(url) {
  try {
    return new URL(String(url || "")).hostname.toLowerCase();
  } catch (_) {
    return "";
  }
}

function isChallengeText(s) {
  return CHALLENGE_RE.test(String(s || ""));
}

function num(v) {
  return Number.isFinite(Number(v)) ? Number(v) : 0;
}

function validateKb({ manifest, entities, pages, cards, previousManifest } = {}) {
  const errors = [];
  const warnings = [];
  const m = manifest || {};
  const e = entities || {};
  const pageList = Array.isArray(pages) ? pages : [];
  const cardList = Array.isArray(cards) ? cards : [];

  // --- absolute floors: an empty / four-page build can never pass ---------
  const floors = [
    ["pages", num(m.pages), 50],
    ["cards", num(m.cards), 100],
    ["faculty", num(m.faculty), 100],
    ["programs", num(m.programs), 10],
    ["departments", num(m.departments), 8],
    ["leadership", num(m.leadership), 5],
    ["contacts", num(m.contacts), 5],
  ];
  for (const [field, value, min] of floors) {
    if (value < min) errors.push(`manifest.${field}=${value} is below the hard floor of ${min}.`);
  }
  if (!pageList.length) errors.push("pages list is empty.");
  if (!cardList.length) errors.push("cards list is empty.");
  if (!Array.isArray(e.programs) || !e.programs.length) errors.push("entities.programs is empty.");
  if (!Array.isArray(e.departments) || !e.departments.length) errors.push("entities.departments is empty.");
  if (!Array.isArray(e.faculty) || e.faculty.length < 100) errors.push("entities.faculty is empty or collapsed.");
  if (!Array.isArray(e.contacts) || !e.contacts.length) errors.push("entities.contacts is empty.");
  if (!Array.isArray(e.leadership) || !e.leadership.length) errors.push("entities.leadership is empty.");

  // --- challenge / anti-bot pages must never be indexed -------------------
  let challengePages = 0;
  for (const p of pageList) {
    if (isChallengeText(p.title) || isChallengeText(p.url)) challengePages += 1;
    else if (isChallengeText(String(p.text || "").slice(0, 4000))) challengePages += 1;
  }
  let challengeCards = 0;
  for (const c of cardList) {
    if (isChallengeText(c.title) || isChallengeText(c.summary) || isChallengeText(c.url)) challengeCards += 1;
  }
  if (challengePages) errors.push(`${challengePages} page(s) contain Cloudflare/challenge-page content.`);
  if (challengeCards) errors.push(`${challengeCards} card(s) contain Cloudflare/challenge-page content.`);

  // --- source URLs must be official college resources ---------------------
  let badPageHosts = 0;
  const badExamples = [];
  for (const p of pageList) {
    const h = hostOf(p.url);
    if (!OFFICIAL_HOST_RE.test(h)) {
      badPageHosts += 1;
      if (badExamples.length < 3) badExamples.push(p.url || "(no url)");
    }
  }
  if (badPageHosts) errors.push(`${badPageHosts} page URL(s) are outside the official college domain (${badExamples.join(", ")}).`);

  // --- non-empty content --------------------------------------------------
  const emptyTitles = pageList.filter((p) => !String(p.title || "").trim()).length;
  if (emptyTitles) errors.push(`${emptyTitles} page(s) have no title.`);
  const emptyTextPages = pageList.filter((p) => String(p.text || "").trim().length < 20).length;
  if (pageList.length && emptyTextPages / pageList.length > 0.1) {
    warnings.push(`${emptyTextPages}/${pageList.length} pages have very little extracted text.`);
  }
  const emptyCardTitles = cardList.filter((c) => !String(c.title || "").trim()).length;
  if (emptyCardTitles) errors.push(`${emptyCardTitles} card(s) have no title.`);

  // --- research / R&D category must be present ---------------------------
  if (!e.research || !e.research.unitName) errors.push("entities.research (R&D category) is missing.");

  // --- no unexpected collapse against the last known-good snapshot --------
  if (previousManifest && num(previousManifest.pages) >= 50) {
    const collapseChecks = [
      ["pages", 0.75],
      ["cards", 0.75],
      ["faculty", 0.75],
      ["programs", 0.7],
      ["departments", 0.85],
      ["leadership", 0.75],
      ["contacts", 0.75],
    ];
    for (const [field, ratio] of collapseChecks) {
      const prev = num(previousManifest[field]);
      const cur = num(m[field]);
      if (prev > 0 && cur < Math.floor(prev * ratio)) {
        errors.push(`manifest.${field}=${cur} collapsed against previous valid ${prev} (below ${Math.ceil(prev * ratio)}).`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    checks: {
      pages: num(m.pages),
      cards: num(m.cards),
      faculty: num(m.faculty),
      programs: num(m.programs),
      departments: num(m.departments),
      leadership: num(m.leadership),
      contacts: num(m.contacts),
      challengePages,
      challengeCards,
      badPageHosts,
      research: Boolean(e.research && e.research.unitName),
    },
  };
}

module.exports = { validateKb, isChallengeText, CHALLENGE_RE, OFFICIAL_HOST_RE };
