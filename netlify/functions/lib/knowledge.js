// Knowledge base loader + page-card retrieval + deterministic entity resolver.
// Data is produced by scripts/build_knowledge.js (data/kb/*).
//
// Cold start is kept small: cards/index/entities/sitemap load together; the
// large full-page and PDF-chunk files are lazy-loaded only when needed.

const fs = require("fs");
const path = require("path");
const T = require("./text");

// KB location must survive both local dev and the Netlify Lambda layout,
// where the project folder can be nested one level below the task root
// (__dirname === /var/task/<project>/netlify/functions). So besides the
// explicit candidates we walk up from this file and also probe one level
// of subdirectories (<ancestor>/<project>/data/kb) at each ancestor.
function buildKbCandidates() {
  const dirs = [];
  const add = (d) => {
    if (d && !dirs.includes(d)) dirs.push(d);
  };
  add(process.env.KB_DIR || "");
  let cur = __dirname;
  for (let i = 0; i < 7; i++) {
    add(path.join(cur, "data", "kb"));
    try {
      for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
        if (e.isDirectory()) add(path.join(cur, e.name, "data", "kb"));
      }
    } catch (_) {}
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  add(path.resolve(process.cwd(), "data/kb"));
  if (process.env.LAMBDA_TASK_ROOT) add(path.join(process.env.LAMBDA_TASK_ROOT, "data", "kb"));
  return dirs.filter(Boolean);
}

const KB_CANDIDATES = buildKbCandidates();

let CORE = null;
let CORE_PROMISE = null;
let PAGES = null;
let PAGES_PROMISE = null;
let DOCS = null;
let DOCS_PROMISE = null;
let LOAD_ERROR = null;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function findFile(name) {
  for (const dir of KB_CANDIDATES) {
    const p = path.join(dir, name);
    try {
      if (fs.existsSync(p)) return p;
    } catch (_) {}
  }
  return null;
}

function loadCore() {
  if (CORE) return Promise.resolve(CORE);
  if (CORE_PROMISE) return CORE_PROMISE;
  CORE_PROMISE = (async () => {
    const cardsPath = findFile("cards.json");
    const indexPath = findFile("index.json");
    if (!cardsPath || !indexPath) {
      LOAD_ERROR = `knowledge files not found (looked in ${KB_CANDIDATES.join(", ")})`;
      return null;
    }
    const cards = readJson(cardsPath);
    const index = readJson(indexPath);
    const entitiesPath = findFile("entities.json");
    const entities = entitiesPath ? readJson(entitiesPath) : {};
    const sitemapPath = findFile("sitemap.txt");
    const sitemap = sitemapPath ? fs.readFileSync(sitemapPath, "utf8") : "";

    const byId = new Map();
    for (const c of cards) byId.set(c.id, c);

    // Decode quantized embeddings once.
    const embeddings = new Array(cards.length);
    for (let i = 0; i < cards.length; i++) {
      const b64 = index.embeddings && index.embeddings[i];
      if (!b64) continue;
      const buf = Buffer.from(b64, "base64");
      embeddings[i] = new Int8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }

    const vocab = new Set(Object.keys(index.df || {}));
    const vocabByFirst = new Map();
    for (const tok of vocab) {
      const k = tok[0];
      if (!vocabByFirst.has(k)) vocabByFirst.set(k, []);
      vocabByFirst.get(k).push(tok);
    }

    // Precompute per-card title tokens + URL slug for cheap title/slug boosts.
    const titleTokens = cards.map((c) => T.lemmaTokens(c.title || ""));
    const slugNorms = cards.map((c) => {
      try {
        const seg = decodeURIComponent(new URL(c.url).pathname.split("/").filter(Boolean).pop() || "")
          .replace(/\.pdf$/i, "")
          .replace(/\.php$/i, "");
        return seg.toLowerCase().replace(/[^a-z0-9]/g, "");
      } catch (_) {
        return "";
      }
    });

    CORE = { cards, byId, index, entities, sitemap, embeddings, vocab, vocabByFirst, titleTokens, slugNorms, loadedAt: Date.now() };
    return CORE;
  })().catch((err) => {
    LOAD_ERROR = String((err && err.message) || err);
    console.error("KB load failed:", LOAD_ERROR);
    return null;
  });
  return CORE_PROMISE;
}

function loadPages() {
  if (PAGES) return Promise.resolve(PAGES);
  if (PAGES_PROMISE) return PAGES_PROMISE;
  PAGES_PROMISE = (async () => {
    const p = findFile("pages.json");
    if (!p) return new Map();
    const list = readJson(p);
    PAGES = new Map();
    for (const page of list) PAGES.set(page.id, page);
    return PAGES;
  })().catch(() => new Map());
  return PAGES_PROMISE;
}

function loadDocs() {
  if (DOCS) return Promise.resolve(DOCS);
  if (DOCS_PROMISE) return DOCS_PROMISE;
  DOCS_PROMISE = (async () => {
    const p = findFile("docs.json");
    if (!p) return { index: { chunks: [], postings: {}, df: {}, avgLen: 1 }, chunks: [] };
    DOCS = readJson(p);
    return DOCS;
  })().catch(() => ({ index: { chunks: [], postings: {}, df: {}, avgLen: 1 }, chunks: [] }));
  return DOCS_PROMISE;
}

async function warm() {
  const core = await loadCore();
  return Boolean(core);
}

/* ---------------- BM25 + dense scoring ---------------- */

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

function hashToken(t, seed) {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function embedTokens(tokens, dim) {
  const v = new Float32Array(dim);
  for (const t of tokens) {
    const h1 = hashToken(t, 0x9e3779b9);
    const h2 = hashToken(t, 0x85ebca6b);
    const sign = h1 & 1 ? 1 : -1;
    v[h1 % dim] += sign * (1 + Math.log(1 + (h2 % 7)));
    v[(h1 >>> 7) % dim] += sign * 0.5;
  }
  let norm = 0;
  for (let i = 0; i < dim; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  const q = new Int8Array(dim);
  for (let i = 0; i < dim; i++) q[i] = Math.max(-127, Math.min(127, Math.round((v[i] / norm) * 127)));
  return q;
}

function bm25(core, tokens, docFilter) {
  const { index, cards } = core;
  const postings = index.postings || {};
  const df = index.df || {};
  const docs = index.docs || [];
  const N = Math.max(cards.length, 1);
  const avgLen = index.avgLen || 1;
  const k1 = 1.35;
  const b = 0.72;
  const scores = new Float64Array(cards.length);
  for (const t of new Set(tokens)) {
    const posting = postings[t];
    if (!posting) continue;
    const dfv = df[t] || 0;
    const idf = Math.log(1 + (N - dfv + 0.5) / (dfv + 0.5));
    for (let i = 0; i < posting.length; i++) {
      const [idx, tf] = posting[i];
      if (docFilter && !docFilter(cards[idx])) continue;
      const len = docs[idx] ? docs[idx].len || avgLen : avgLen;
      scores[idx] += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * len) / avgLen));
    }
  }
  return scores;
}

function correctTokens(core, tokens) {
  const out = new Set();
  for (const tok of tokens) {
    out.add(tok);
    if (tok.length < 4 || /^\d+$/.test(tok) || /^ar\d+$/.test(tok)) continue;
    if (core.vocab.has(tok)) continue;
    let best = null;
    let bestD = 99;
    const max = tok.length >= 9 ? 2 : 1;
    const cands = core.vocabByFirst.get(tok[0]) || [];
    for (const cand of cands) {
      if (Math.abs(cand.length - tok.length) > max) continue;
      const d = T.levenshtein(tok, cand, max);
      if (d < bestD && d <= max) {
        bestD = d;
        best = cand;
        if (d === 0) break;
      }
    }
    if (best) out.add(best);
  }
  return [...out];
}

function queryTokens(core, nq, raw) {
  const base = [...(nq.tokens || []), ...(nq.expandedTokens || [])];
  const lemma = T.lemmaTokens(raw || nq.text || "");
  const extra = [];
  for (const c of nq.concepts || []) extra.push(c);
  for (const b of nq.branches || []) extra.push(b);
  for (const r of nq.regulations || []) extra.push(r);
  return correctTokens(core, [...new Set([...base, ...lemma, ...extra])]).filter(Boolean);
}

/**
 * Page-level retrieval over cards. Returns [{card, score, bm25, cosine}]
 */
async function searchCards(nq, opts = {}) {
  const core = await loadCore();
  if (!core) return [];
  const k = opts.k || 8;
  const tokens = queryTokens(core, nq, opts.raw);
  const tokenSet = new Set(tokens);
  const bm = bm25(core, tokens);
  let maxBm = 0;
  for (let i = 0; i < bm.length; i++) if (bm[i] > maxBm) maxBm = bm[i];
  if (!maxBm) maxBm = 1;
  const qvec = embedTokens(tokens, core.index.dim || 384);
  const results = [];
  const intentSet = new Set(nq.intents || []);
  const conceptSet = new Set(nq.concepts || []);
  const branchSet = new Set(nq.branches || []);
  const wantsPdf =
    intentSet.has("syllabus") ||
    intentSet.has("examinations") ||
    intentSet.has("circulars") ||
    intentSet.has("fees") ||
    intentSet.has("results");

  for (let i = 0; i < core.cards.length; i++) {
    const card = core.cards[i];
    const bmScore = bm[i] / maxBm;
    const cos = core.embeddings[i] ? cosine(qvec, core.embeddings[i]) : 0;
    let score = 0.72 * bmScore + 0.28 * Math.max(0, cos);

    if (intentSet.has(card.section)) score += 0.28;
    if (intentSet.has(card.section) && card.kind === "pdf") score += 0.15;
    if (!wantsPdf && card.kind === "pdf") score -= 0.18;
    if (card.thin) score -= 0.12;

    const titleBlob = `${card.title} ${(card.synonyms || []).join(" ")} ${(card.keyEntities || []).join(" ")}`.toLowerCase();
    const idBlob = `${card.id} ${card.url}`.toLowerCase();

    // Regulation match/mismatch is decisive for syllabus-style questions.
    // Match against title+id (notification titles list their regulations,
    // even when the filename is numeric) and scale by how many of the
    // query's regulations the card actually carries.
    const qRegs = nq.regulations || [];
    const compactCard = `${card.id} ${card.url} ${card.title}`.toLowerCase().replace(/[-_ ]/g, "");
    if (qRegs.length) {
      const cardRegs = T.REGULATIONS.filter((r) => compactCard.includes(r));
      const matchedRegs = qRegs.filter((r) => compactCard.includes(r)).length;
      if (matchedRegs) score += 0.65 * (matchedRegs / qRegs.length);
      else if (cardRegs.length) score -= 0.45;
    }
    if (intentSet.has("syllabus") && /syllabus|course.?structure|regulation/.test(idBlob)) score += 0.3;

    // Recent circulars/exam documents outrank decade-old ones with similar titles.
    if ((intentSet.has("circulars") || intentSet.has("examinations") || intentSet.has("syllabus")) && card.kind === "pdf" && /\/20(?:24|25|26)\//.test(card.url)) {
      score += 0.12;
    }

    // Penalize pages/PDFs that belong to a *different* specific branch.
    if (branchSet.size) {
      const slugPenalty = ["csd", "csc", "csm", "ece", "eee", "mech", "civil", "bsh", "mba", "mca", "bba", "bca"];
      for (const b2 of slugPenalty) {
        if (branchSet.has(b2)) continue;
        const re = new RegExp(`(^|[-_/])${b2}($|[-_/]|faculty)`);
        if (re.test(idBlob)) {
          score -= 0.22;
          break;
        }
      }
    }

    for (const b of branchSet) {
      const aliases = T.BRANCH_ALIASES[b] || [b];
      if (aliases.some((a) => a.length > 2 && titleBlob.includes(a))) {
        score += 0.32;
        break;
      }
    }
    for (const c of conceptSet) {
      if (titleBlob.includes(c)) {
        score += 0.12;
        break;
      }
    }
    // Exact phrase title match is a very strong signal.
    const raw = String(opts.raw || nq.text || "").toLowerCase();
    if (card.title && raw.length > 4 && card.title.toLowerCase().includes(raw) && raw.length >= card.title.length * 0.6) {
      score += 0.45;
    }
    // Reverse: the query literally contains the card title
    // ("Tell me about Work at AITAM", "IT Department Placements").
    if (card.title && card.title.length >= 7 && raw.includes(card.title.toLowerCase())) {
      score += 0.5;
    }

    // Title-token coverage: a card whose title words (incl. digits such as
    // "Criterion 4" / "AR25") are mostly present in the query. This separates
    // same-topic siblings (Criterion 4 vs 5, specific circular titles).
    const ttoks = (core.titleTokens && core.titleTokens[i]) || [];
    if (ttoks.length >= 2) {
      let matched = 0;
      for (const t of ttoks) if (tokenSet.has(t)) matched += 1;
      const coverage = matched / ttoks.length;
      if (coverage >= 0.5) score += Math.min(0.7, 0.15 * matched) * coverage + (coverage >= 0.99 ? 0.15 : 0);
    }

    // Canonical-slug match: the page whose URL slug *is* the topic
    // (industrytraining.php for "Industry Training", criterion4.php for
    // "Criterion 4") wins over pages that merely mention the topic.
    const slugNorm = (core.slugNorms && core.slugNorms[i]) || "";
    if (slugNorm.length >= 4) {
      const titleNorm = String(card.title || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (titleNorm && titleNorm === slugNorm) score += 0.3;
      const rawCompact = raw.replace(/[^a-z0-9]/g, "");
      if (rawCompact.includes(slugNorm)) score += 0.22;
    }

    // Document-specific questions ("... PDF", "What does the document X
    // contain?") should land on PDF cards, not generic web pages.
    const asksDocument =
      /\bpdf\b/i.test(raw) || /what does the document/i.test(raw) || /["“].{8,}["”]/.test(raw);
    if (asksDocument) {
      if (card.kind === "pdf") score += 0.25;
      else score -= 0.08;
    }

    // Paginated listing variants (circulars.php?page=8) are duplicates of the
    // base listing; prefer the canonical page for generic queries.
    if (/[?&]page=\d+/i.test(card.url || "")) score -= 0.18;
    if (score <= 0.02) continue;
    results.push({ card, score, bm25: bmScore, cosine: cos });
  }
  results.sort((a, b) => b.score - a.score);
  return results.slice(0, k);
}

/**
 * PDF chunk retrieval, restricted to document-heavy intents.
 */
async function searchDocs(nq, opts = {}) {
  const intentSet = new Set(nq.intents || []);
  const allowed = intentSet.has("syllabus") || intentSet.has("circulars") || intentSet.has("fees") || intentSet.has("examinations") || intentSet.has("results");
  if (!allowed && !opts.force) return [];
  const docs = await loadDocs();
  const chunks = docs.chunks || [];
  if (!chunks.length) return [];
  const index = docs.index || {};
  const postings = index.postings || {};
  const df = index.df || {};
  const avgLen = index.avgLen || 1;
  const k1 = 1.3;
  const b = 0.72;
  const N = Math.max(chunks.length, 1);
  const tokens = T.lemmaTokens(`${nq.text || ""} ${(nq.branches || []).join(" ")} ${(nq.regulations || []).join(" ")}`);
  const scores = new Float64Array(chunks.length);
  for (const t of new Set(tokens)) {
    const posting = postings[t];
    if (!posting) continue;
    const idfv = Math.log(1 + (N - (df[t] || 0) + 0.5) / ((df[t] || 0) + 0.5));
    for (const [idx, tf] of posting) {
      scores[idx] += (idfv * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * (chunks[idx].text.split(/\s+/).length || avgLen)) / avgLen));
    }
  }
  let max = 0;
  for (let i = 0; i < scores.length; i++) if (scores[i] > max) max = scores[i];
  if (!max) return [];
  const perDoc = new Map();
  const out = [];
  const order = [...scores.keys()].sort((a, b2) => scores[b2] - scores[a]);
  for (const idx of order) {
    const chunk = chunks[idx];
    const sec = chunk.section || "";
    let s = scores[idx] / max;
    if (intentSet.has(sec)) s += 0.25;
    if (s < 0.08) continue;
    const n = perDoc.get(chunk.docId) || 0;
    if (n >= (opts.maxPerDoc || 2)) continue;
    perDoc.set(chunk.docId, n + 1);
    out.push({ chunk, score: s });
    if (out.length >= (opts.k || 4)) break;
  }
  return out;
}

/* ---------------- entity resolution ---------------- */

function norm(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function nameTokens(name) {
  return norm(name)
    .replace(/\b(dr|prof|sri|mr|mrs|ms|phd|ph d)\b/g, " ")
    .split(" ")
    .filter((t) => t.length > 1);
}

function cardFor(core, id, url, title) {
  if (id && core.byId.has(id)) {
    const c = core.byId.get(id);
    return { id: c.id, url: c.url, title: c.title, section: c.section, summary: c.summary };
  }
  return id ? { id, url: url || "", title: title || "", section: "", summary: "" } : null;
}

function pickContact(entities, re) {
  const all = [...(entities.contacts || []), ...(entities.leadership || [])];
  return all.find((c) => re.test(c.role || "")) || null;
}

function fmtPhone(p) {
  const d = String(p || "").replace(/\D/g, "");
  if (d.length === 10) return `${d.slice(0, 5)} ${d.slice(5)}`;
  return d || "";
}

function contactLine(c) {
  const bits = [];
  if (c.phone) bits.push(`phone ${fmtPhone(c.phone)}`);
  if (c.email) bits.push(`email ${c.email}`);
  return bits.join(", ");
}

function defaultContact(entities) {
  const principal = pickContact(entities, /principal/i);
  const admissions = (entities.contacts || []).find((c) => /admission/i.test(c.role || ""));
  const phones = [];
  if (admissions && admissions.phone) phones.push(fmtPhone(admissions.phone));
  if (principal && principal.phone) phones.push(fmtPhone(principal.phone));
  return {
    text: phones.length ? `AITAM office: ${phones.join(" / ")}` : "AITAM admissions: 92466 57908 / 92466 57913",
    url: (entities.contacts && entities.contacts[0] && entities.contacts[0].sourceUrl) || "https://adityatekkali.edu.in/contact.php",
  };
}

function deptLabel(dept) {
  const key = String(dept || "").toLowerCase();
  return (
    {
      cse: "CSE",
      ece: "ECE",
      eee: "EEE",
      mech: "Mechanical (ME)",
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
    }[key] || String(dept || "").toUpperCase()
  );
}

function matchFaculty(entities, nq, raw) {
  const question = ` ${norm(raw)} `;
  const qTokens = new Set(nq.tokens || []);
  const scored = [];
  for (const f of entities.faculty || []) {
    const toks = nameTokens(f.name);
    if (!toks.length) continue;
    let hits = 0;
    for (const t of toks) if (qTokens.has(t)) hits += 1;
    const full = norm(f.name);
    const exact = full.length > 5 && question.includes(` ${full} `);
    const surname = toks[toks.length - 1];
    const surnameHit = surname.length > 3 && question.includes(` ${surname} `);
    let score = 0;
    if (exact) score = 10;
    else if (hits >= 2) score = 6 + hits;
    else if (surnameHit && toks.length === 1) score = 4;
    else if (surnameHit && hits >= 1) score = 3 + hits;
    if (!score) continue;
    // A branch restriction in the question applies too.
    if (nq.branches && nq.branches.length && !nq.branches.includes(f.department)) score -= 4;
    if (score > 0) scored.push({ f, score });
  }
  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  if (scored.length > 1 && scored[0].score === scored[1].score && scored[0].score < 10) return null;
  return scored[0].f;
}

function findRole(nq, raw) {
  const text = ` ${String(raw || "").toLowerCase()} `;
  const roles = [
    ["vice chairman", /\b(vice[- ]?chairman|vc)\b/i],
    ["chairman", /\b(chairman|chairperson)\b/i],
    ["secretary", /\b(secretary)\b/i],
    ["principal", /\b(principal|prinsipal)\b/i],
    ["director", /\b(director)\b/i],
    ["dean academics", /\bdean\b.*\bacadem/i],
    ["dean r&d", /\bdean\b.*\b(r\s*&\s*d|research)/i],
    ["dean iqac", /\bdean\b.*\biqac/i],
    ["tpo", /\b(tpo|training\s*(and|&)\s*placement|placement officer)\b/i],
    ["registrar", /\bregistrar\b/i],
    ["exam controller", /\b(controller of examinations|exam controller|coe)\b/i],
  ];
  for (const [role, re] of roles) {
    if (re.test(text)) return role;
  }
  return "";
}

function resolveEntities(core, nq, raw, pages) {
  if (!core || !core.entities) return null;
  const entities = core.entities;
  // Document-specific questions ("X PDF gurinchi", "What does the document
  // X contain?") must be answered from that document, not by a generic
  // section shortcut (transport/hostel/placements page).
  const asksDocument =
    /\bpdf\b/i.test(raw) ||
    /what does the document/i.test(raw) ||
    /["“].{8,}["”]/.test(raw) ||
    /\bcirculars?\s+details\b/i.test(raw);
  const sources = [];
  const addSource = (id, url, title) => {
    const c = cardFor(core, id, url, title);
    if (c && !sources.some((s) => s.url === c.url)) sources.push(c);
  };

  // 1. A person's name in the faculty directory.
  const fac = matchFaculty(entities, nq, raw);
  if (fac) {
    const lines = [
      `**${fac.name}** — ${fac.designation || "Faculty"}${fac.departmentName ? `, ${fac.departmentName}` : ""}.`,
    ];
    if (fac.qualification) lines.push(`Qualification: ${fac.qualification}`);
    if (fac.joiningDate) lines.push(`Joined AITAM: ${fac.joiningDate}`);
    if (fac.profileUrl) lines.push(`Profile: ${fac.profileUrl}`);
    addSource(fac.sourceId, fac.sourceUrl, `Faculty — ${deptLabel(fac.department)}`);
    return {
      type: "faculty-person",
      confidence: 0.94,
      reply: lines.join("\n") + `\n\nSource: ${fac.sourceUrl}`,
      sources,
      facts: fac,
    };
  }

  // 2. Leadership / office holder.
  const role = findRole(nq, raw);
  if (role) {
    const c = pickContact(entities, new RegExp(role.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
    if (c) {
      const line = `${c.role}: **${c.name}**${contactLine(c) ? ` — ${contactLine(c)}` : ""}.`;
      addSource(c.sourceId, c.sourceUrl, c.role);
      return {
        type: "leadership",
        confidence: 0.92,
        reply: `${line}\n\nSource: ${c.sourceUrl}`,
        sources,
        facts: c,
      };
    }
  }

  // 3. Department / HOD / faculty listing.
  if (nq.branches && nq.branches.length) {
    const wanted = nq.branches;
    const depts = (entities.departments || []).filter((d) => wanted.includes(d.key));
    if (depts.length) {
      const asksSeats = /\b(seats?|intake|sanctioned)\b/i.test(raw);
      // Typo-tolerant faculty detection: a misspelled "faculty/professor"
      // token (facuty, faculity...) should still route to the faculty list.
      const fuzzyFaculty = (nq.tokens || []).some((t) => t.length >= 5 && (T.levenshtein(t, "faculty", 2) <= 2 || T.levenshtein(t, "professor", 2) <= 2));
      const asksFaculty = (nq.concepts || []).includes("faculty") || /\b(faculty|staff|teachers|professors|adhyapakulu)\b/i.test(raw) || fuzzyFaculty;
      const asksHod = /\b(hod|head of (the )?department|vibhagadhipati)\b/i.test(raw) || ((nq.intents || []).includes("departments") && /\bwho\b/i.test(raw));
      const asksCount =
        /\b(how many|count|number of|strength|entha mandi)\b/i.test(raw) &&
        /\b(faculty|staff|teachers|professors|adhyapakulu)\b/i.test(raw);
      // When several branches match (e.g. expansions add "cse" to a CSC/CSM
      // question), pick the most SPECIFIC one: an exact branch-code token in
      // the raw query wins, then long alias phrases present in the raw text.
      const rawTokenSet = new Set(nq.tokens || []);
      const rawLow = ` ${String(raw).toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
      const scoredDepts = depts
        .map((dd) => {
          let s = 0;
          if (rawTokenSet.has(dd.key)) s += 10;
          for (const a of T.BRANCH_ALIASES[dd.key] || []) {
            if (a.length > 3 && rawLow.includes(` ${a} `)) s += a.length;
          }
          return { dd, s };
        })
        .sort((a, b) => b.s - a.s);
      const d = scoredDepts[0] && scoredDepts[0].s > 0 ? scoredDepts[0].dd : depts[0];
      const contactHod = (entities.contacts || []).find((c) => {
        const rc = norm(c.role);
        return rc.includes("hod") && (rc.includes(norm(d.key)) || (d.key === "bsh" && rc.includes("bsh")));
      });
      const hodName = d.hod || (contactHod ? contactHod.name : "");
      if (asksHod && hodName && !asksSeats) {
        addSource(d.sourceId, d.sourceUrl, `${deptLabel(d.key)} department`);
        if (d.facultyPageId) addSource(d.facultyPageId, d.sourceUrl, `${deptLabel(d.key)} faculty`);
        if (contactHod) addSource(contactHod.sourceId, contactHod.sourceUrl, "Contact");
        return {
          type: "hod",
          confidence: 0.9,
          reply:
            `HOD of ${deptLabel(d.key)}: **${hodName}**` +
            (d.hodDesignation ? ` (${d.hodDesignation})` : "") +
            (contactHod && contactHod.email ? ` — ${contactHod.email}` : "") +
            (contactHod && contactHod.phone ? `, phone ${fmtPhone(contactHod.phone)}` : "") +
            `.\n\nSource: ${contactHod ? contactHod.sourceUrl : d.sourceUrl}`,
          sources,
          facts: { department: d, hod: hodName },
        };
      }
      if ((asksFaculty || asksCount) && !asksSeats) {
        const members = (entities.faculty || []).filter((f) => f.department === d.key);
        if (members.length) {
        const names = members.slice(0, 16).map((f) => `${f.name} — ${f.designation}`).filter(Boolean);
        addSource(d.facultyPageId || d.sourceId, d.sourceUrl, `${deptLabel(d.key)} faculty`);
        return {
          type: "faculty-list",
          confidence: 0.88,
          reply:
            `${deptLabel(d.key)} has **${d.facultyCount || members.length} faculty members**` +
            (d.hod ? `; HOD: **${d.hod}**` : "") +
            ".\n" +
            (names.length ? names.map((n) => `• ${n}`).join("\n") + (members.length > names.length ? `\n• …and ${members.length - names.length} more` : "") : "") +
            `\n\nSource: ${d.sourceUrl}`,
          sources,
          facts: { department: d, members: members.length },
        };
        }
      }
      if (
        ((nq.concepts || []).includes("departments") || /\bdepartment\b/i.test(raw)) &&
        !(nq.concepts || []).includes("placements")
      ) {
        addSource(d.sourceId, d.sourceUrl, `${deptLabel(d.key)} department`);
        return {
          type: "department",
          confidence: 0.82,
          reply:
            `${deptLabel(d.key)} department` +
            (d.hod ? ` — HOD **${d.hod}**` : "") +
            (d.intake ? `, intake ${d.intake}` : "") +
            (d.programs && d.programs.length ? `, programmes: ${d.programs.join(", ")}` : "") +
            `.\n\nSource: ${d.sourceUrl}`,
          sources,
          facts: d,
        };
      }
    }
  }

  // 4. Fees — sub-intent aware. Hostel/transport charges, management-quota
  // (B-Category) amounts and waiver/refund/supplementary questions are NOT
  // the generic tuition table; hijacking them with the tuition shortcut was
  // a systematic failure mode, so route each sub-intent explicitly and let
  // waiver/refund/supplementary queries fall through to page retrieval.
  const feeMention = (nq.concepts || []).includes("fees") || /\b(fee|fees|tuition|fee structure|how much|entha)\b/i.test(raw);
  const asksWaiverRefund = /\b(waiver|refund|reimbursement)\b/i.test(raw);
  const asksSuppFee = /\bsupple/i.test(raw) && /\bfee/i.test(raw);
  // "How do I pay / fee payment ela cheyali" is a payment-steps question
  // (onlinefeepayment page), not a fee-amount question; the tuition table
  // shortcut would answer the wrong thing, so let it fall through.
  const asksPaySteps = /\b(pay|payment|payments)\b/i.test(raw);
  const asksFee = !asksDocument && feeMention && !asksWaiverRefund && !asksSuppFee && !asksPaySteps;
  if (asksFee && entities.fees && entities.fees.length) {
    const asksB = /\b(cat[- ]?b|category\s*-?\s*b|management\s+quota|non[- ]?nri|b[- ]category)\b/i.test(raw);
    const asksA = /\b(category\s*-?\s*a|a[- ]category|counselling)\b/i.test(raw);
    const feeSource = entities.fees[0];
    // 4a. Hostel fee: the published fee structure lists tuition only.
    if (/\bhostel\b/i.test(raw) && entities.hostel) {
      addSource(entities.hostel.sourceId, entities.hostel.sourceUrl, "Hostels");
      addSource(feeSource.sourceId, feeSource.sourceUrl, "Fee structure");
      const c = defaultContact(entities);
      return {
        type: "hostel-fee",
        confidence: 0.82,
        reply:
          `AITAM hostel fee: the published fee structure lists tuition fees by programme/category — it does not publish a separate hostel charge. ` +
          `The hostels page describes two boys' hostels and two girls' hostels with independent mess, internet, uninterrupted power/water and warden facilities. ` +
          `For the current hostel charges, contact ${c.text}.\n\nSource: ${entities.hostel.sourceUrl}`,
        sources,
        facts: { hostel: entities.hostel },
      };
    }
    // 4b. Transport fee: not published on the fee-structure/transport pages.
    if (/\b(transport|bus)\b/i.test(raw) && entities.transport && (entities.transport.routes || []).length) {
      addSource(entities.transport.sourceId, entities.transport.sourceUrl, "Transport");
      addSource(feeSource.sourceId, feeSource.sourceUrl, "Fee structure");
      const tr = entities.transport;
      const contacts = (tr.contacts || []).slice(0, 3).map(fmtPhone).filter(Boolean).join(" / ");
      return {
        type: "transport-fee",
        confidence: 0.82,
        reply:
          `AITAM transport fee: a transport charge is not listed on the published fee-structure page or the transport page. ` +
          `College buses run on routes covering ${tr.routes.join(", ")}.${contacts ? ` For the current transport fee and route timings, contact the transport office: ${contacts}.` : ""}\n\nSource: ${tr.sourceUrl}`,
        sources,
        facts: tr,
      };
    }
    // 4c. Tuition, optionally category-specific (A-Counselling / B-Management).
    const progRe = /b\.?\s*tech|m\.?\s*tech|mba|mca|bba|bca|diploma|polytechnic/i;
    const prog = (String(raw).match(progRe) || [])[0];
    let rows = entities.fees;
    if (prog) {
      const p = norm(prog).replace(/\s+/g, "");
      rows = rows.filter((r) => norm(r.program).replace(/\s+/g, "").includes(p) || p.includes(norm(r.program).replace(/\s+/g, "")));
      if (!rows.length) rows = entities.fees;
    }
    const lines = rows.slice(0, 8).map((r) => {
      const parts = [`• ${r.program}${r.duration ? ` (${r.duration})` : ""}`];
      if (asksB) {
        if (r.bCategory != null) parts.push(`Management quota / B-Category (Non-NRI) ₹${Number(r.bCategory).toLocaleString("en-IN")}`);
        else parts.push(`Management quota / B-Category: shown as "INR (Upto)" on the fee page — no fixed amount is published for this programme`);
        if (r.aCategory != null) parts.push(`A-category (Counselling) ₹${Number(r.aCategory).toLocaleString("en-IN")}`);
      } else {
        if (r.aCategory != null) parts.push(`A-category ₹${Number(r.aCategory).toLocaleString("en-IN")}`);
        if (r.bCategory != null) parts.push(`B-category ₹${Number(r.bCategory).toLocaleString("en-IN")}`);
        else if (asksA) parts.push(`B-category: shown as "INR (Upto)" on the fee page`);
      }
      return parts.join(": ");
    });
    const source = rows[0] || entities.fees[0];
    addSource(source.sourceId, source.sourceUrl, "Fee structure");
    return {
      type: "fees",
      confidence: 0.9,
      reply: `${asksB ? "AITAM B-Category / management quota fees:" : "AITAM fee structure:"}\n${lines.join("\n")}\n\nSource: ${source.sourceUrl}`,
      sources,
      facts: rows,
    };
  }

  // 4d. CAT-B / management-quota SEATS (seat matrix, not a fee amount).
  if (!asksDocument && /\b(cat[- ]?b|category\s*-?\s*b|management\s+quota)\b/i.test(raw) && /\b(seats?|intake|quota)\b/i.test(raw)) {
    const feeSource = (entities.fees && entities.fees[0]) || { sourceId: "web:collegefee", sourceUrl: "https://adityatekkali.edu.in/collegefee.php" };
    addSource(feeSource.sourceId, feeSource.sourceUrl, "Fee structure");
    addSource("web:admissions", "https://adityatekkali.edu.in/admissions.php", "Admissions");
    return {
      type: "catb-seats",
      confidence: 0.84,
      reply:
        `AITAM seat categories (as shown on the fee-structure page): A-Category (Counselling) — 70% of seats; ` +
        `B-Category Non-NRI (management quota) — 15% of seats; B-Category NRI — 15% of seats. ` +
        `CAT-B refers to the B-Category (management quota) seats. See the Admissions page for the application process.\n\nSource: ${feeSource.sourceUrl}`,
      sources,
      facts: {},
    };
  }

  // 5. Programs / branches / intake. Syllabus/regulation questions are not
  // programme-list questions even when they mention a branch.
  const asksSyllabusLike =
    (nq.intents || []).includes("syllabus") ||
    (nq.regulations || []).length > 0 ||
    /\b(syllabus|curriculum|regulation|subjects|semester)\b/i.test(raw);
  const asksContactQ = (nq.concepts || []).includes("contact") || /\b(contact|phone|email|address)\b/i.test(raw);
  const asksPrograms =
    !asksDocument &&
    !asksSyllabusLike &&
    !((nq.concepts || []).includes("placements") && /\bplacements?\b/i.test(raw)) &&
    // A bare contact question ("transport department contact") must reach the
    // contact/transport handlers, not the programmes shortcut.
    !(asksContactQ && !/\b(programs?|programmes?|courses?|branches|intake|seats)\b/i.test(raw)) &&
    // A bare "departments" concept (e.g. "BS & H department", "departments
    // list") is a department question, not a programmes/intake question;
    // named departments are handled by section 3 above.
    ((nq.concepts || []).some((c) => ["btech", "mtech", "mba", "mca", "bba", "bca", "diploma", "branches"].includes(c)) ||
      /\b(programs?|programmes?|courses?|branches|intake|seats)\b/i.test(raw));
  if (asksPrograms && entities.programs && entities.programs.length) {
    let rows = entities.programs;
    const progRe = /b\.?\s*tech|m\.?\s*tech|mba|mca|bba|bca|diploma|polytechnic/i;
    const prog = (String(raw).match(progRe) || [])[0];
    if (prog) {
      const p = norm(prog).replace(/\s+/g, "");
      const filtered = rows.filter((r) => norm(r.program).replace(/\s+/g, "").includes(p));
      if (filtered.length) rows = filtered;
    }
    // Branch-code substring filtering would wrongly drop full-name rows
    // ("Computer Science and Engineering (Artificial Intelligence...)") when
    // the query branch code is "csm"; exact-match scoring below decides.
    if (rows.length) {
      // Prefer the programme whose branch name matches the question best
      // (e.g. "CSE (AI & ML)" over plain CSE), instead of the first filtered row.
      const rawNorm = ` ${norm(raw)} `;
      const progNorm = prog ? norm(prog).replace(/\s+/g, "") : "";
      const scored = rows.map((r) => {
        let s = 0;
        const branchWords = [...new Set(norm(r.branch).split(/\s+/).filter((w) => w.length > 2 && !["and", "the", "of", "eng", "engg"].includes(w)))];
        let unmatched = 0;
        for (const w of branchWords) {
          if (rawNorm.includes(` ${w} `) || rawNorm.includes(w)) s += 2;
          else unmatched += 1;
        }
        // Penalize branch qualifiers the user did not ask for ("Data Science"
        // in a plain CSE question, "Computer Science" in an AIML question).
        s -= unmatched * 1.5;
        if (progNorm && norm(r.program).replace(/\s+/g, "").includes(progNorm)) s += 3;
        if (nq.branches && nq.branches.some((b) => norm(r.branch).includes(b) || norm(r.program).includes(b))) s += 2;
        return { r, s };
      });
      scored.sort((a, b) => b.s - a.s);
      const best = scored[0] && scored[0].s >= 4 ? [scored[0].r] : rows;
      const lines = best.slice(0, 12).map((r) => `• ${r.program} — ${r.branch}${r.intake ? `: ${r.intake} seats` : ""}${r.duration ? ` (${r.duration})` : ""}`);
      if (scored[0] && scored[0].s < 4 && rows.length <= 12) {
        // Generic programmes question: list all intake rows.
      }
      const source = best[0];
      addSource(source.sourceId, source.sourceUrl, "Programs");
      // B.Tech/M.Tech intake also appears on the degree-level pages.
      if (/b\.?\s*tech/i.test(source.program)) addSource("web:btech", "https://adityatekkali.edu.in/btech.php", "B.Tech programmes");
      if (/m\.?\s*tech/i.test(source.program)) addSource("web:mtech", "https://adityatekkali.edu.in/mtech.php", "M.Tech programmes");
      return {
        type: "programs",
        confidence: 0.86,
        reply: `AITAM programmes and intake:\n${lines.join("\n")}\n\nSource: ${source.sourceUrl}`,
        sources,
        facts: rows,
      };
    }
  }

  // 6. Placements.
  if (!asksDocument && (nq.concepts || []).includes("placements") && entities.placements && (entities.placements.placed || (entities.placements.recruiters || []).length)) {
    const p = entities.placements;
    const lines = [];
    if (p.year && p.placed) lines.push(`• ${p.year}: ${p.placed}+ students placed`);
    else if (p.placed) lines.push(`• ${p.placed}+ students placed`);
    if (p.recruiters && p.recruiters.length) lines.push(`• Recruiters include ${p.recruiters.slice(0, 10).join(", ")}`);
    // Package questions: highest-package highlights are published on the
    // homepage carousel (builder-extracted into the entity), and no
    // average-package figure is published — say so instead of omitting it.
    const asksPackage = /\b(package|highest|average|avg|salary|lpa)\b/i.test(raw) || /\b(package|highest|average)\b/i.test(nq.text || "");
    if (asksPackage && p.highestPackage) {
      const others = (p.packageMentions || []).filter((m) => m !== p.highestPackage);
      lines.push(`• Highest package highlighted by AITAM: ${p.highestPackage}${others.length ? ` (homepage highlights also show ${others.join(", ")})` : ""}`);
      addSource("web:home", "https://adityatekkali.edu.in/", "AITAM homepage");
    }
    if (/\b(average|avg)\b/i.test(raw)) {
      lines.push("• A specific average-package figure is not published on the placements page.");
    }
    lines.push("• The Training & Placement Cell handles training, internships and campus recruitment.");
    addSource(p.sourceId, p.sourceUrl, "Placements");
    return {
      type: "placements",
      confidence: 0.84,
      reply: `AITAM placements:\n${lines.join("\n")}\n\nSource: ${p.sourceUrl}`,
      sources,
      facts: p,
    };
  }

  // 7. Hostel — sub-intent aware. Detail sentences (builder-extracted) are
  // selected by the aspect asked about (mess/wardens/rooms/girls-boys), so
  // every hostel question no longer receives the same boilerplate paragraph.
  // Scholarship/lodge/rent aspects are not covered by the hostels page and
  // fall through to retrieval/no-data handling instead.
  if (!asksDocument && (nq.concepts || []).includes("hostel") && entities.hostel && (entities.hostel.summary || (entities.hostel.details || []).length)) {
    if (!/\b(scholarship|lodge|rent|nearby)\b/i.test(raw)) {
      const h = entities.hostel;
      const details = (h.details || []).filter((s) => s.length >= 45 && /^[A-Z0-9]/.test(s.trim()));
      const aspectGroups = [
        [/\b(mess|food|meals?|dining|canteen|tinna|tinandi)\b/i, /mess|meals|food|cooks/i],
        [/\bwarden/i, /warden/i],
        [/\b(rooms?|ac|sharing|washroom)\b/i, /hostel|internet|telephone|sports|coolers|heaters|mess/i],
        [/\b(boys?|girls?|women|male|female)\b/i, /boys|girls/i],
        [/\b(admission|join|allot|stay)\b/i, /hostel|boarding|accommodate/i],
      ];
      let picked = [];
      for (const [qRe, sRe] of aspectGroups) {
        if (qRe.test(raw)) picked = picked.concat(details.filter((s) => sRe.test(s)));
      }
      if (!picked.length) picked = details.slice(0, 3);
      picked = [...new Set(picked)].slice(0, 4);
      const roomNote = /\b(rooms?|ac)\b/i.test(raw)
        ? "\n• The hostels page does not publish room-sharing or AC/non-AC room details."
        : "";
      addSource(h.sourceId, h.sourceUrl, "Hostels");
      return {
        type: "hostel",
        confidence: 0.84,
        reply: `AITAM hostel facilities:\n${picked.map((s) => `• ${s}`).join("\n")}${roomNote}\n\nSource: ${h.sourceUrl}`,
        sources,
        facts: entities.hostel,
      };
    }
  }

  // 8. Transport.
  if (!asksDocument && (nq.concepts || []).includes("transport") && entities.transport && (entities.transport.routes || []).length) {
    const tr = entities.transport;
    const lines = [`• College buses cover: ${tr.routes.join(", ")}.`];
    // Timings are not published on the transport page (it lists routes,
    // drivers/staff-incharge and contacts) — say so explicitly instead of
    // silently substituting the routes list for a timings answer.
    const asksTimings = /\b(timing|timings|time\s*table|schedule|departure|when)\b/i.test(`${raw} ${nq.text || ""}`);
    if (asksTimings) lines.push("• Bus timings are not listed on the transport page — it lists routes, drivers/staff-incharge and contact numbers. For route timings, please contact the transport office.");
    if (tr.contacts && tr.contacts.length) lines.push(`• Transport contact: ${tr.contacts.slice(0, 3).map(fmtPhone).filter(Boolean).join(" / ")}`);
    addSource(tr.sourceId, tr.sourceUrl, "Transport");
    return {
      type: "transport",
      confidence: 0.84,
      reply: `AITAM transport:\n${lines.join("\n")}\n\nSource: ${tr.sourceUrl}`,
      sources,
      facts: tr,
    };
  }

  // 8b. Accreditation (NAAC grade / AICTE / autonomous) — deterministic
  // entity answer from builder-extracted facts, instead of relying on the
  // LLM to extract the grade from a long about-page context. Guarded against
  // syllabus/regulation queries (whose expansion can mention "autonomous")
  // and requires an explicit accreditation word in the raw question.
  if (!asksDocument && !asksSyllabusLike && entities.accreditation && ((nq.concepts || []).includes("accreditation") || /\b(naac|nba|aicte|nirf|accredit\w*|autonomous|rating)\b/i.test(raw)) && /\b(naac|nba|aicte|nirf|accredit|autonomous|rating|ranking|approval)\b/i.test(raw)) {
    const a = entities.accreditation;
    const lines = [];
    if (a.naacGrade) lines.push(`NAAC: accredited with grade **${a.naacGrade}**${a.naacCgpa ? ` (CGPA ${a.naacCgpa})` : ""}${a.naacYear ? ` in ${a.naacYear}` : ""}.`);
    else if (a.naacAccredited) lines.push("NAAC: accredited (see the NAAC page for accreditation-cycle documents and AQARs).");
    if (a.aicteNote) lines.push(a.aicteNote);
    else if (/\baicte\b/i.test(raw)) lines.push("AICTE: approval / mandatory-disclosure documents are linked from the About page of the website.");
    if (a.autonomousNote) lines.push(a.autonomousNote);
    if (lines.length) {
      addSource(a.sourceId, a.sourceUrl, "About AITAM");
      addSource("web:naac", "https://adityatekkali.edu.in/naac.php", "NAAC");
      return {
        type: "accreditation",
        confidence: 0.86,
        reply: `AITAM accreditation:\n${lines.map((l) => `• ${l}`).join("\n")}\n\nSource: ${a.sourceUrl}`,
        sources,
        facts: a,
      };
    }
  }

  // 9. Generic contact.
  if ((nq.concepts || []).includes("contact") && /\b(contact|phone|email|address|number|call|reach)\b/i.test(raw)) {
    const d = defaultContact(entities);
    const principal = pickContact(entities, /principal/i);
    const lines = [d.text];
    if (principal && principal.email) lines.push(`Principal: ${principal.name} — ${principal.email}`);
    if (principal && principal.phone) lines.push(`Principal phone: ${fmtPhone(principal.phone)}`);
    return {
      type: "contact",
      confidence: 0.8,
      reply: `AITAM contact:\n${lines.map((l) => `• ${l}`).join("\n")}\n\nSource: ${d.url}`,
      sources: [cardFor(core, "", d.url, "Contact")].filter(Boolean),
      facts: { principal },
    };
  }

  return null;
}

/* ---------------- context building ---------------- */

function selectPagesForContext(results, maxPages = 4) {
  const picked = [];
  for (const r of results) {
    if (r.card.kind !== "web") continue;
    if (picked.some((p) => p.url === r.card.url)) continue;
    picked.push(r.card);
    if (picked.length >= maxPages) break;
  }
  return picked;
}

async function buildContext(nq, results, opts = {}) {
  const core = await loadCore();
  if (!core) return "";
  const cards = selectPagesForContext(results, opts.maxPages || 4);
  const pages = await loadPages();
  const parts = [];
  let budget = opts.charBudget || 26000;
  for (const card of cards) {
    const page = pages.get(card.id);
    let body = page && page.text ? page.text : card.summary || "";
    if (budget <= 0) break;
    body = body.slice(0, Math.min(budget, opts.maxCharsPerPage || 9000));
    budget -= body.length;
    parts.push(`PAGE: ${card.title}\nURL: ${card.url}\nSECTION: ${card.section}\nSUMMARY: ${card.summary}\n${body}`);
  }
  const docHits = await searchDocs(nq, { k: opts.maxDocChunks || 3, maxPerDoc: 2 });
  for (const h of docHits) {
    if (budget <= 0) break;
    const body = String(h.chunk.text || "").slice(0, Math.min(budget, 2400));
    budget -= body.length;
    parts.push(`DOCUMENT: ${h.chunk.title}\nURL: ${h.chunk.url}\n${body}`);
  }
  return parts.join("\n\n---\n\n");
}

function suggestionsFrom(results, nq, limit = 3) {
  const out = [];
  const push = (q) => {
    if (!q) return;
    const s = String(q).replace(/\s+/g, " ").trim();
    if (s.length < 4 || s.length > 90) return;
    if (out.some((x) => x.toLowerCase() === s.toLowerCase())) return;
    out.push(s);
  };
  for (const r of results) {
    for (const q of r.card.questions || []) push(q);
    if (out.length >= limit) break;
  }
  const fallbacks = [
    "What programmes does AITAM offer?",
    "What is the fee structure?",
    "Where is AITAM and how do I contact admissions?",
    "Tell me about hostel facilities",
  ];
  if ((nq.branches || []).length) {
    const b = deptLabel(nq.branches[0]);
    fallbacks.unshift(`Who are the faculty in ${b}?`, `${b} department details`, `Who is the HOD of ${b}?`);
  }
  for (const f of fallbacks) {
    if (out.length >= limit) break;
    push(f);
  }
  return out.slice(0, limit);
}

function clarifyFor(nq, results) {
  const intents = new Set(nq.intents || []);
  const concepts = new Set(nq.concepts || []);
  const branchButtons = ["CSE", "ECE", "EEE", "Mechanical", "Civil", "IT", "CSM (AI & ML)", "CSD (Data Science)", "CSC (Cyber Security)"];
  const asksSyllabus = intents.has("syllabus") || /\b(syllabus|curriculum|regulation|ar-?\d\d|subjects)\b/i.test(nq.text);
  const asksFaculty = concepts.has("faculty") || intents.has("faculty");
  const asksFees = concepts.has("fees");
  if ((asksSyllabus || asksFaculty) && !(nq.branches || []).length) {
    return {
      question: asksSyllabus
        ? "Which branch and regulation do you need? (e.g., CSE, CSD, CSC, ECE — AR25/AR23)"
        : "Which department's faculty list do you need?",
      buttons: branchButtons.map((b) => ({ label: b, value: b })),
    };
  }
  if (asksFees && !/\b(b\.?\s*tech|m\.?\s*tech|mba|mca|bba|bca|diploma|hostel|transport)\b/i.test(nq.text)) {
    return {
      question: "Which programme's fee do you want to see?",
      buttons: ["B.Tech", "M.Tech", "MBA", "MCA", "BBA", "BCA", "Diploma", "Hostel", "Transport"].map((b) => ({ label: b, value: b })),
    };
  }
  if (intents.has("examinations") && !(nq.branches || []).length && /\b(timetable|exam schedule|exam dates)\b/i.test(nq.text)) {
    return {
      question: "Which branch and year/semester do you need the exam schedule for?",
      buttons: branchButtons.slice(0, 6).map((b) => ({ label: b, value: b })),
    };
  }
  return null;
}

function stats() {
  const core = CORE;
  return {
    loaded: Boolean(core),
    error: LOAD_ERROR,
    cards: core ? core.cards.length : 0,
    sitemapChars: core ? core.sitemap.length : 0,
    faculty: core && core.entities.faculty ? core.entities.faculty.length : 0,
  };
}

module.exports = {
  warm,
  loadCore,
  loadPages,
  loadDocs,
  searchCards,
  searchDocs,
  resolveEntities,
  buildContext,
  suggestionsFrom,
  clarifyFor,
  defaultContact,
  deptLabel,
  stats,
  getSitemap: () => (CORE ? CORE.sitemap : ""),
  getCore: () => CORE,
};
