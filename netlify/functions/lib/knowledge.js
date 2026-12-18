// Knowledge base loader + page-card retrieval + deterministic entity resolver.
// Data is produced by scripts/build_knowledge.js (data/kb/*).
//
// Cold start is kept small: cards/index/entities/sitemap load together; the
// large full-page and PDF-chunk files are lazy-loaded only when needed.

const fs = require("fs");
const path = require("path");
const T = require("./text");
const S = require("./suggestions");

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

// DB-first KB snapshots (Neon). The full built KB is mirrored in
// public.kb_snapshots by scripts/migrate_kb_to_db.js; when DATABASE_URL is
// configured the runtime loads identical structures from Postgres and falls
// back to the bundled JSON files on any DB error/timeout.
//
// Failures are tracked PER SNAPSHOT, never as one global "DB down" latch:
// the four core snapshots load in parallel on a cold pool, and a single
// connection-timeout victim (observed locally: the entities query losing
// the cold-connect race at the 6s pool timeout) must not poison its
// siblings into the bundled fallback for the life of the instance. A failed
// snapshot is not retried on this instance (fail fast to the verified
// bundled mirror); the others still come from Postgres.
const SNAPSHOT_FAILED = new Set();
async function loadSnapshot(name) {
  try {
    if (SNAPSHOT_FAILED.has(name)) return null;
    if (!process.env.DATABASE_URL) return null;
    const { hasDatabase, query } = require("./db");
    if (!hasDatabase()) return null;
    // Cap the DB wait well below the platform timeout: the bundled JSON
    // files are a hash-verified mirror of the same dataset, so a slow or
    // cold DB must fall back fast instead of stalling the answer. 4s (not
    // 8s) because core and pages loads can stack on a cold instance;
    // observed live, stacked 8s caps pushed general queries past the
    // ~20s edge window where the platform drops the connection.
    const res = await query("select payload from public.kb_snapshots where name = $1", [name], {
      queryTimeoutMs: 4000,
    });
    const row = res && res.rows && res.rows[0];
    if (!row || row.payload == null) return null;
    // Payloads are stored as TEXT (raw file contents); if a future schema
    // stores JSONB, pg returns them already parsed — hand objects through
    // untouched instead of paying a stringify+reparse cycle on multi-MB
    // snapshots (docs.json is ~72 MB).
    return row.payload;
  } catch (_) {
    SNAPSHOT_FAILED.add(name);
    return null;
  }
}

function parseSnapshot(text) {
  if (!text) return null;
  if (typeof text === "object") return text;
  try { return JSON.parse(text); } catch (_) { return null; }
}

function loadCore() {
  if (CORE) return Promise.resolve(CORE);
  if (CORE_PROMISE) return CORE_PROMISE;
  CORE_PROMISE = (async () => {
    let cards = null;
    let index = null;
    let entities = {};
    let sitemap = "";
    const [snapCardsText, snapIndexText, snapEntitiesText, snapSitemap] = await Promise.all([
      loadSnapshot("cards"),
      loadSnapshot("index"),
      loadSnapshot("entities"),
      loadSnapshot("sitemap"),
    ]);
    const snapCards = parseSnapshot(snapCardsText);
    const snapIndex = parseSnapshot(snapIndexText);
    let coreSource = "bundled-files";
    if (snapCards && snapIndex) {
      cards = snapCards;
      index = snapIndex;
      // A single failed sibling snapshot (e.g. entities losing the cold
      // connection race) falls back to its bundled file individually —
      // never an empty entities directory, which would silently break
      // faculty resolution for the life of the instance.
      entities = parseSnapshot(snapEntitiesText);
      if (!entities) {
        const entitiesPath = findFile("entities.json");
        entities = entitiesPath ? readJson(entitiesPath) : {};
      }
      sitemap = typeof snapSitemap === "string" ? snapSitemap : "";
      if (!sitemap) {
        const sitemapPath = findFile("sitemap.txt");
        sitemap = sitemapPath ? fs.readFileSync(sitemapPath, "utf8") : "";
      }
      coreSource = "postgres";
    } else {
      const cardsPath = findFile("cards.json");
      const indexPath = findFile("index.json");
      if (!cardsPath || !indexPath) {
        LOAD_ERROR = `knowledge files not found (looked in ${KB_CANDIDATES.join(", ")})`;
        return null;
      }
      cards = readJson(cardsPath);
      index = readJson(indexPath);
      const entitiesPath = findFile("entities.json");
      entities = entitiesPath ? readJson(entitiesPath) : {};
      const sitemapPath = findFile("sitemap.txt");
      sitemap = sitemapPath ? fs.readFileSync(sitemapPath, "utf8") : "";
    }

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

    CORE = { cards, byId, index, entities, sitemap, embeddings, vocab, vocabByFirst, titleTokens, slugNorms, loadedAt: Date.now(), source: coreSource };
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
    let list = parseSnapshot(await loadSnapshot("pages"));
    if (!Array.isArray(list)) {
      const p = findFile("pages.json");
      if (!p) return new Map();
      list = readJson(p);
    }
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
    const snap = parseSnapshot(await loadSnapshot("docs"));
    if (snap && Array.isArray(snap.chunks)) {
      DOCS = snap;
      return DOCS;
    }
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

/**
 * Students often type joined words with no space ("kirankumar",
 * "hostelfees"). If a query token is not in the vocabulary but splits cleanly
 * into two vocabulary tokens, add both parts so BM25 can match them.
 */
function splitJoinedVocab(vocab, tok) {
  if (!tok || tok.length < 6 || !vocab || typeof vocab.has !== "function" || vocab.has(tok)) return [];
  // The index vocabulary is stemmed (lemmaTokens), so a joined token like
  // "facilitieshostel" only splits when each side is checked in stemmed form
  // too ("facility" + "hostel"). Map each side to its vocabulary form when
  // one exists; fall back to a single-sided match ("canteenfood" -> the
  // indexed "canteen") when the other side is not indexed at all.
  const vocabForm = (w) => {
    if (vocab.has(w)) return w;
    const stemmed = T.stem(w);
    if (stemmed !== w && vocab.has(stemmed)) return stemmed;
    // Plural surface forms whose stem is not the indexed form.
    if (w.endsWith("ies") && vocab.has(w.slice(0, -3) + "y")) return w.slice(0, -3) + "y";
    if (w.endsWith("s") && vocab.has(w.slice(0, -1))) return w.slice(0, -1);
    return null;
  };
  let best = null;
  let bestScore = -1;
  let bestPartial = null;
  let bestPartialScore = -1;
  for (let i = 2; i <= tok.length - 2; i++) {
    const l = tok.slice(0, i);
    const r = tok.slice(i);
    const lv = vocabForm(l);
    const rv = vocabForm(r);
    const balance = Math.min(i, tok.length - i);
    if (lv && rv) {
      const exactBonus = (lv === l && rv === r ? 100 : 50) + balance;
      if (exactBonus > bestScore) { bestScore = exactBonus; best = [lv, rv]; }
    } else if ((lv && r.length >= 3) || (rv && l.length >= 3)) {
      // Single-sided: only trust a reasonably long indexed fragment.
      const matched = lv || rv;
      if (matched && matched.length >= 4) {
        const s = balance + matched.length;
        if (s > bestPartialScore) { bestPartialScore = s; bestPartial = [matched]; }
      }
    }
  }
  return best || bestPartial || [];
}

function correctTokens(core, tokens) {
  const out = new Set();
  for (const tok of tokens) {
    out.add(tok);
    for (const part of splitJoinedVocab(core.vocab, tok)) out.add(part);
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
  // Person/profile questions and employee-ID lookups may need faculty profile
  // chunks even when no generic "faculty" intent word was typed.
  const looksPerson =
    /\b(profile|publications?|qualifications?|experience|responsibilities|achievements?|employee)\b/i.test(nq.text || "") ||
    (nq.tokens || []).some((t) => t.length >= 7 && /\d/.test(t) && /[a-z]/.test(t));
  const allowed =
    intentSet.has("syllabus") || intentSet.has("circulars") || intentSet.has("fees") ||
    intentSet.has("examinations") || intentSet.has("results") || intentSet.has("faculty") ||
    intentSet.has("departments") || looksPerson;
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
  const dfVocab = new Set(Object.keys(df));
  const expanded = new Set(
    T.lemmaTokens(`${nq.text || ""} ${(nq.branches || []).join(" ")} ${(nq.regulations || []).join(" ")}`),
  );
  for (const t of [...(nq.tokens || []), ...(nq.expandedTokens || [])]) {
    expanded.add(t);
    for (const part of splitJoinedVocab(dfVocab, t)) expanded.add(part);
  }
  const tokens = [...expanded];
  // Chunk lengths are computed once per loaded dataset and cached on the
  // docs object: the BM25 loop previously re-split the full chunk text for
  // every posting hit (tens of thousands of splits per syllabus query).
  if (!docs._chunkLengths || docs._chunkLengths.length !== chunks.length) {
    docs._chunkLengths = chunks.map((c) => String(c.text || "").split(/\s+/).length || avgLen);
  }
  const chunkLengths = docs._chunkLengths;
  const scores = new Float64Array(chunks.length);
  for (const t of new Set(tokens)) {
    const posting = postings[t];
    if (!posting) continue;
    const idfv = Math.log(1 + (N - (df[t] || 0) + 0.5) / ((df[t] || 0) + 0.5));
    for (const [idx, tf] of posting) {
      scores[idx] += (idfv * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * chunkLengths[idx]) / avgLen));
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
    if (sec === "faculty" && (intentSet.has("faculty") || looksPerson)) s += 0.2;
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

const NAME_HONORIFICS = new Set(["dr", "prof", "professor", "sri", "smt", "mr", "mrs", "ms", "miss", "kumari", "sir", "madam"]);
const NAME_DEGREES = new Set(["phd", "ph", "mtech", "btech", "mba", "mca", "msc", "bsc", "miste", "miete", "fie"]);
const NAME_FILLERS = new Set([
  "who", "is", "what", "this", "that", "an", "the", "of", "about", "profile", "details", "detail",
  "please", "tell", "me", "give", "show", "gurinchi", "cheppu", "cheppandi", "evaru", "evadu", "sir", "madam",
  "faculty", "teacher", "teachers", "staff", "hod", "department", "aitam", "college", "pdf", "papers", "paper",
]);

/**
 * Name parts keep single-letter initials (they are discriminating evidence,
 * e.g. the "B" in Dr. B. Kiran Kumar), drop honorifics and trailing degrees.
 */
const NAME_LABEL_TOKENS = new Set([
  "employee", "designation", "department", "address", "mobile", "email", "father", "mother",
  "reservation", "category", "uan", "vidwan", "joining", "birth", "number", "details", "detail",
  "aitam", "nationality", "gender", "mailing", "fathers", "mothers",
]);

function nameParts(name) {
  const parts = norm(name)
    .split(" ")
    .filter((t) => t && !NAME_HONORIFICS.has(t) && !NAME_LABEL_TOKENS.has(t));
  while (parts.length > 1 && NAME_DEGREES.has(parts[parts.length - 1])) parts.pop();
  if (parts.length > 1 && parts[parts.length - 1] === "d" && parts[parts.length - 2] === "ph") {
    parts.pop();
    parts.pop();
  }
  return parts;
}

// Backwards-compatible helper (length>1 name tokens).
function nameTokens(name) {
  return nameParts(name).filter((t) => t.length > 1);
}

/**
 * Meaningful query tokens for person matching, taken from the RAW text so
 * dotted initials ("dr.b.kirankumar" -> dr, b, kirankumar) survive. Branch
 * words, regulations and generic question filler are removed (branch is
 * handled separately via nq.branches).
 */
function queryNameTokens(nq, raw) {
  const branchToks = new Set();
  for (const b of nq.branches || []) {
    branchToks.add(b);
    for (const a of T.BRANCH_ALIASES[b] || []) for (const t of norm(a).split(" ")) if (t) branchToks.add(t);
  }
  // Telugu-script input is transliterated into Latin only in the
  // normalized form, so for such input tokenize the normalized text;
  // otherwise keep the raw tokens exactly (deduping would collapse
  // repeated initials like "G.S.S.S.S.V." and break scoring).
  const hasTelugu = /[\u0C00-\u0C7F]/.test(String(raw || ""));
  const merged = hasTelugu
    ? [...new Set(norm(nq && nq.normalized).split(" "))].filter(Boolean)
    : norm(raw).split(" ");
  return merged
    .filter((t) => {
      if (!t) return false;
      if (NAME_HONORIFICS.has(t) || NAME_FILLERS.has(t) || branchToks.has(t)) return false;
      if (/^ar\d{2}$/.test(t)) return false;
      return true;
    })
    .map((t) => {
      // Joined forms copied from card footers ("sahukaruaitam") carry a
      // trailing college-name suffix that is not part of the person's name.
      if (t.length > 7 && t.endsWith("aitam")) return t.slice(0, -5);
      return t;
    })
    .filter((t) => t.length >= 1);
}

function facultyCodeOf(f) {
  const id = String(f.employeeId || "").trim().toUpperCase();
  // Placeholder IDs from listing pages ("A5BSH000T1XX") must never match.
  if (!id || id.length < 7 || /X{2,}/.test(id) || !/\d/.test(id) || !/[A-Z]/.test(id)) return "";
  return id;
}

function facultyVariants(f) {
  const names = [f.name, f.listingName, f.profileName, f.profile && f.profile.name, ...(f.aliases || [])];
  const seen = new Set();
  const out = [];
  for (const n of names) {
    // Skip implausible scraped variants (e.g. a profile-PDF publications
    // header merged as profile.name): their token count would inflate the
    // coverage denominator and block confident matches for the real name.
    if (!n || !plausiblePersonName(n)) continue;
    const parts = nameParts(n || "");
    // Non-primary variants (aliases / scraped profile names) with digit
    // parts or initial-soup shape ("S. J. 2. R. ... build") are junk
    // fragments; they must not inflate the coverage denominator. The
    // primary directory name (names[0]) is always kept.
    if (n !== names[0]) {
      if (parts.some((p) => /^\d+$/.test(p))) continue;
      if (parts.length >= 6 && parts.filter((p) => p.length >= 3).length < 2) continue;
    }
    if (!parts.length) continue;
    const key = parts.join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parts);
  }
  return out;
}

/**
 * Score one name variant against the query tokens. Matches may be exact
 * tokens, single-letter initials, fuzzy (typo) tokens, or joined tokens
 * equal to the concatenation of two or more name parts in either order
 * ("kirankumar" -> kiran+kumar).
 */
function scoreNameVariant(parts, qtoks, qset, denom) {
  if (!parts.length) return null;
  const den = Math.max(denom || parts.length, 1);
  const usedQ = new Set(); // query token indexes consumed (each token matches once)
  const matchW = new Array(parts.length).fill(0);
  const matched = new Set();
  let hasLongHit = false;
  let longToken = "";
  const noteLong = (tok) => {
    if (tok.length >= 7) { hasLongHit = true; if (tok.length > longToken.length) longToken = tok; }
  };
  // 1) Joined tokens: a query token equal to a contiguous run of name parts
  //    ("kirankumar", "drsivasantosh" = d+r+siva+santosh). Longest run wins.
  qtoks.forEach((q, qi) => {
    if (q.length < 4 || usedQ.has(qi)) return;
    let bestRun = null;
    for (let i = 0; i < parts.length; i++) {
      let joinedStr = "";
      for (let j = i; j < parts.length; j++) {
        joinedStr += parts[j];
        if (joinedStr.length > q.length) break;
        if (j > i && joinedStr === q && (!bestRun || j - i > bestRun[1] - bestRun[0])) bestRun = [i, j];
      }
    }
    if (bestRun) {
      for (let k = bestRun[0]; k <= bestRun[1]; k++) { matchW[k] = Math.max(matchW[k], 1); matched.add(k); }
      usedQ.add(qi);
      noteLong(q);
    }
  });
  // 2) Exact tokens (including single-letter initial parts, which are real
  //    name parts when the student types them).
  parts.forEach((p, i) => {
    if (matched.has(i)) return;
    const qi = qtoks.findIndex((t, idx) => !usedQ.has(idx) && t === p);
    if (qi >= 0) {
      usedQ.add(qi);
      matchW[i] = Math.max(matchW[i], 1);
      matched.add(i);
      if (p.length > 1) noteLong(p);
    }
  });
  // 3) Fuzzy (typo) tokens for long parts.
  parts.forEach((p, i) => {
    if (matched.has(i) || p.length < 5) return;
    const max = p.length >= 9 ? 2 : 1;
    const qi = qtoks.findIndex((t, idx) => !usedQ.has(idx) && t.length >= 5 && t[0] === p[0] && T.levenshtein(t, p, max) <= max);
    if (qi >= 0) { usedQ.add(qi); matchW[i] = Math.max(matchW[i], 0.7); matched.add(i); }
  });
  // 4) Initial evidence: a lone letter standing for the first name part.
  if (parts[0] && parts[0].length > 1 && !matched.has(0)) {
    const qi = qtoks.findIndex((t, idx) => !usedQ.has(idx) && t.length === 1 && t === parts[0][0]);
    if (qi >= 0) { usedQ.add(qi); matchW[0] = Math.max(matchW[0], 0.5); matched.add(0); }
  }
  const weighted = matchW.reduce((a, b) => a + b, 0);
  if (weighted < 1) return null;
  const coverage = weighted / den;
  let score = coverage * 10 + weighted;
  if (coverage >= 0.99) score += 4;
  if (qtoks.some((t) => t.length >= 4 && usedQ.has(qtoks.indexOf(t)) && parts.some((p, i) => matched.has(i) && matchW[i] >= 1 && t.includes(p) && t !== p))) score += 1.5;
  const qStr = ` ${qtoks.join(" ")} `;
  // Phrase bonus: a contiguous full-name phrase is strong evidence, but a
  // phrase containing initials only counts when at least two distinct
  // initials in the query corroborate it — otherwise rivals matching the
  // same long tokens plus that initial stay tied (genuinely ambiguous).
  const singleParts = parts.filter((p) => p.length === 1).length;
  const distinctSingleQtoks = new Set(qtoks.filter((t) => t.length === 1)).size;
  if (
    parts.length >= 2 &&
    parts.every((_, idx) => matchW[idx] >= 1) &&
    qStr.includes(` ${parts.join(" ")} `) &&
    (singleParts === 0 || distinctSingleQtoks >= 2)
  ) {
    score += 5;
  }
  const lastIdx = parts.length - 1;
  if (parts[lastIdx].length > 3 && matched.has(lastIdx) && matchW[lastIdx] >= 1) score += 1;
  return { score, coverage, weighted, parts, hasLongHit, longToken, qMatched: usedQ.size };
}

/**
 * Rank faculty candidates for a person query. Returns an exact employee-ID
 * match immediately; otherwise scored candidates plus an ambiguity verdict
 * so the caller can ask the student to choose instead of guessing.
 */
function plausiblePersonName(name) {
  const n = String(name || "").replace(/\s+/g, " ").trim();
  if (!n) return false;
  // Count only multi-letter tokens: initial-heavy real names ("Dr. V. V. V.
  // S. S. P. S. Srikanth") have many single-letter tokens but few words,
  // while scraped table-header blobs have many multi-letter words.
  const longToks = n.split(" ").filter((t) => /[A-Za-z]{2,}/.test(t) && !/\d/.test(t));
  if (!longToks.length || longToks.length > 5) return false;
  if (/^(of|the|and|in|on|for|to)\b/i.test(n)) return false;
  if (/\b(refereed|journal|international|national|title\s+of|year\s+of|publications?|conference|proceedings)\b/i.test(n)) return false;
  return true;
}

function facultyCandidates(entities, nq, raw) {
  const qtoks = queryNameTokens(nq, raw);
  const qset = new Set(qtoks);
  const qUpper = new Set(qtoks.map((t) => t.toUpperCase()));
  const scored = [];
  for (const f of entities.faculty || []) {
    if (!plausiblePersonName(f.name)) continue;
    const code = facultyCodeOf(f);
    let codeHit = false;
    if (code && qUpper.has(code)) codeHit = true;
    if (!codeHit && f.profileUrl) {
      const base = decodeURIComponent(String(f.profileUrl).split("/").pop() || "").replace(/\.pdf$/i, "").toUpperCase();
      if (base && base.length >= 7 && qUpper.has(base)) codeHit = true;
    }
    if (!codeHit) {
      // ID-shaped tokens carried in the person's own name/aliases (some
      // listing names embed a misprinted ID, e.g. "… Faculty ID:
      // A5ECET0021", while the stored employeeId is A5ECE00T21).
      for (const alias of f.aliases || []) {
        for (const tok of String(alias || "").toUpperCase().split(/[^A-Z0-9]+/)) {
          if (tok.length >= 8 && /\d/.test(tok) && /[A-Z]/.test(tok) && qUpper.has(tok)) {
            codeHit = true;
            break;
          }
        }
        if (codeHit) break;
      }
    }
    if (codeHit) {
      scored.push({ f, score: 100, coverage: 1, weighted: 99, employee: true });
      continue;
    }
    let best = null;
    const variants = facultyVariants(f);
    // Coverage is measured against the person's fullest name form, so short
    // alias subsets (e.g. first+last only) cannot inflate coverage.
    const denom = variants.reduce((m, v) => Math.max(m, v.length), 1);
    for (const parts of variants) {
      const s = scoreNameVariant(parts, qtoks, qset, denom);
      if (s && (!best || s.score > best.score)) best = s;
    }
    if (!best) continue;
    let score = best.score;
    // Prefer an exact branch-code token in the raw query ("CSM ...") over the
    // expanded branch list (which also contains "cse" for a CSM question).
    const rawToks = norm(raw).split(" ").filter(Boolean);
    const specific = Object.keys(T.BRANCH_ALIASES || {}).filter((b) => rawToks.includes(b));
    const branchSet = specific.length ? specific : nq.branches || [];
    if (branchSet.length) {
      score += branchSet.includes(String(f.department || "").toLowerCase()) ? 2 : -3;
    }
    if (score <= 0) continue;
    scored.push({ f, score, coverage: best.coverage, weighted: best.weighted, hasLongHit: best.hasLongHit, longToken: best.longToken, qMatched: best.qMatched || 0, employee: false });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored[0] || null;
  const second = scored[1] || null;
  const margin = top && second ? top.score - second.score : Infinity;
  // Duplicate records of the same person (same valid ID + same name parts)
  // must not block a confident answer.
  const samePersonSecond =
    !!second && !!top &&
    facultyCodeOf(second.f) !== "" &&
    facultyCodeOf(second.f) === facultyCodeOf(top.f) &&
    nameParts(second.f.name).join(" ") === nameParts(top.f.name).join(" ");
  // If the runner-up matches the same distinctive long token(s) almost as
  // completely as the top candidate (e.g. several "K. Srinivasa Rao"s where
  // the initial is exact for one and an initial-of-word for the others), the
  // query is genuinely ambiguous — ask the student instead of guessing.
  const rivalMatchesTop =
    !!second && !!top &&
    !!top.longToken &&
    second.longToken === top.longToken &&
    second.weighted >= top.weighted - 0.5 &&
    second.coverage >= top.coverage - 0.2 &&
    (second.qMatched || 0) >= (top.qMatched || 0);
  const unique =
    !!top &&
    (top.employee ||
      samePersonSecond ||
      (!rivalMatchesTop && top.score >= 8 && top.coverage >= 0.66 && margin >= 1.5) ||
      // A single distinctive long name token (exact or joined) that no rival
      // shares is enough evidence on its own (e.g. a rare surname typed alone).
      (!rivalMatchesTop && top.hasLongHit && top.weighted >= 1 && margin >= 2.5 && (!second || second.longToken !== top.longToken)));
  return { candidates: scored, top, second, unique, employee: !!top && top.employee, qtoks };
}

function matchFaculty(entities, nq, raw) {
  const fc = facultyCandidates(entities, nq, raw);
  return fc.unique ? fc.top.f : null;
}

function compactLine(s, n) {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n).trim()}…`;
}

function displayName(name) {
  // Some parsed/listing names carry a trailing institution suffix
  // ("M. Varalakshmi AITAM") from glued PDF headers; strip it for display.
  return String(name || "").replace(/\s+AITAM\s*(?:—.*)?$/i, "").trim() || String(name || "");
}

function profileAreaItems(fac) {
  const p = (fac && fac.profile) || {};
  const raw = String(p.areasOfInterest || (fac && fac.areasOfInterest) || "");
  if (!raw.trim()) return [];
  const head = raw.split(/\bPh\.?\s?D\.?\s+Guiding\b|\bAcademic Projects\b|\bMemberships?\b|\bPublications\b|\bHonours?\b|\bResponsibilities\b|\bAchievements?\b/i)[0];
  const numbered = head.split(/\s+(?=\d+[.)]\s*)/).map((s) => s.replace(/^\d+[.)]\s*/, "").trim()).filter(Boolean);
  const items = numbered.length > 1 ? numbered : [head.replace(/^\d+[.)]\s*/, "").trim()].filter(Boolean);
  return items.map((s) => compactLine(s, 180)).filter(Boolean);
}

function facultyReplyLines(fac) {
  const lines = [
    `**${displayName(fac.name)}** — ${fac.designation || "Faculty"}${fac.departmentName ? `, ${fac.departmentName}` : ""}.`,
  ];
  const code = facultyCodeOf(fac) || fac.employeeId;
  if (code) lines.push(`Employee ID: ${code}`);
  const p = fac.profile || {};
  const qualification = p.qualification || fac.qualification || "";
  if (qualification) lines.push(`Qualification: ${compactLine(qualification, 420)}`);
  if (p.experience) lines.push(`Experience: ${compactLine(p.experience, 200)}`);
  if (fac.joiningDate) lines.push(`Joined AITAM: ${fac.joiningDate}`);
  if (p.areasOfInterest) lines.push(`Areas of interest: ${compactLine(p.areasOfInterest, 420)}`);
  if (p.responsibilities) lines.push(`Responsibilities: ${compactLine(p.responsibilities, 420)}`);
  if (p.publications) lines.push(`Publications: ${compactLine(p.publications, 520)}`);
  if (p.achievements) lines.push(`Achievements: ${compactLine(p.achievements, 420)}`);
  if (p.email) lines.push(`Email: ${p.email}`);
  if (fac.profileUrl) lines.push(`Profile PDF: ${fac.profileUrl}`);
  return lines;
}

function cardFor(core, id, url, title) {
  if (id && core.byId.has(id)) {
    const c = core.byId.get(id);
    return { id: c.id, url: c.url, title: c.title, section: c.section, summary: c.summary };
  }
  if (id || url) return { id: id || "", url: url || "", title: title || "", section: "", summary: "" };
  return null;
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

function roleKey(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function findContactForRole(entities, role) {
  const all = [...(entities.contacts || []), ...(entities.leadership || [])].filter(
    (c) => c && c.name && plausiblePersonName(c.name)
  );
  const key = roleKey(role);
  let hit = all.find((c) => roleKey(c.role) === key);
  if (hit) return hit;
  if (role === "dean r&d") {
    hit = all.find((c) => /^dean/.test(norm(c.role)) && /\br\s*&\s*d\b|\bresearch\b/.test(norm(c.role)));
    if (hit) return hit;
  }
  if (role === "director") {
    hit = all.find(
      (c) =>
        /\bdirector\b/.test(norm(c.role)) &&
        !/\br\s*&\s*d\b|\bresearch\b/.test(norm(c.role)) &&
        !/\b(academic|placement|physical|student)\b/.test(norm(c.role))
    );
    if (hit) return hit;
  }
  if (role === "tpo") {
    hit = all.find((c) => /placement/.test(norm(c.role)));
    if (hit) return hit;
  }
  if (role === "exam controller") {
    hit = all.find((c) => /controller of examination|exam controller/.test(norm(c.role)));
    if (hit) return hit;
  }
  return null;
}

function hodKeysFromRole(role) {
  const raw = String(role || "").toLowerCase().trim();
  if (!/\bhod\b|head\s+of\s+(?:the\s+)?department|department\s+head/.test(raw)) return [];
  // "HOD-BSH (CSE,CSM,CSD,IT)" is the HOD of BSH, not of CSE/CSM/CSD/IT:
  // only the part before any parenthetical branch list identifies the dept.
  let part = raw.replace(/^.*?\bhod\b[-:\s]*/, "").split(/[\(\[]/)[0].trim();
  if (!part || part === raw) part = raw.replace(/^.*?\bhod\b[-:\s]*/, "");
  const keys = [];
  for (const k of ["civil", "eee", "ece", "mech", "cse", "it", "csm", "csd", "csc", "bsh", "mba", "mca", "bba", "bca"]) {
    if (new RegExp(`(^|[^a-z])${k}([^a-z]|$)`).test(part)) keys.push(k);
  }
  return keys;
}

function officialHodFor(entities, key) {
  const rows = (entities.contacts || [])
    .filter((c) => c && plausiblePersonName(c.name) && hodKeysFromRole(c.role).includes(key))
    .map((c) => {
      let score = 0;
      if (c.email) score += 4;
      if (/\/contact\.php/i.test(c.sourceUrl || "")) score += 3;
      if (/^hod/i.test(String(c.role || "").trim())) score += 1;
      return { c, score };
    })
    .sort((a, b) => b.score - a.score);
  return rows.length ? rows[0].c : null;
}

function hodForDepartment(entities, d) {
  const official = officialHodFor(entities, d.key);
  if (official && official.name) {
    return {
      name: official.name,
      role: official.role || "",
      email: official.email || "",
      phone: official.phone || "",
      sourceId: official.sourceId || "",
      sourceUrl: official.sourceUrl || "",
      contact: official,
    };
  }
  if (d.hod && plausiblePersonName(d.hod)) {
    return {
      name: d.hod,
      role: d.hodDesignation || "",
      email: "",
      phone: "",
      sourceId: d.sourceId || "",
      sourceUrl: d.sourceUrl || "",
      contact: null,
    };
  }
  return null;
}

/* ---------------- programme helpers ---------------- */

function requestedProgrammeCode(raw) {
  const s = norm(raw);
  if (/\bmba\b|master of business administration|management studies/.test(s)) return "MBA";
  if (/\bmca\b|master of computer applications?/.test(s)) return "MCA";
  if (/\bbba\b|bachelor of business administration/.test(s)) return "BBA";
  if (/\bbca\b|bachelor of computer applications?/.test(s)) return "BCA";
  if (/\bdiploma\b|\bpolytechnic\b|\bpoly\b/.test(s)) return "Diploma";
  if (/\bm\s*tech\b|\bmtech\b/.test(s)) return "M.Tech";
  if (/\bb\s*tech\b|\bbtech\b/.test(s)) return "B.Tech";
  return "";
}

function canonicalProgram(program) {
  const p = norm(program);
  if (/^b\s*tech|^btech/.test(p)) return "B.Tech";
  if (/^m\s*tech|^mtech/.test(p)) return "M.Tech";
  if (/\bmba\b|master of business|management studies/.test(p)) return "MBA";
  if (/\bmca\b|master of computer application/.test(p)) return "MCA";
  if (/\bbba\b|bachelor of business/.test(p)) return "BBA";
  if (/\bbca\b|bachelor of computer application/.test(p)) return "BCA";
  if (/diploma|polytechnic/.test(p)) return "Diploma";
  return String(program || "").replace(/\s+/g, " ").trim();
}

function canonicalProgrammeBranch(branch) {
  let b = String(branch || "")
    .toLowerCase()
    .replace(/\s*\((?:cse|civil|civ|ece|eee|mech|me|csm|csd|csc|mba|mca|bba|bca)\s*\)\s*$/i, "")
    .replace(/&/g, " and ")
    .replace(/\b(and|of)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // btech/mtech pages spell the same branch "CIVIL - STRUCTURAL ENGINEERING";
  // programs.php says "Structural Engineering". Collapse so rows never double.
  if (/^(?:civil\s+)?structural engineering$/.test(b)) b = "structural engineering";
  return b;
}

function programmeDeptKey(r) {
  if (r && r.department) return String(r.department).toLowerCase();
  const s = `${(r && r.program) || ""} ${(r && r.branch) || ""}`.toLowerCase();
  if (/diploma|polytechnic/.test(s)) return "diploma";
  if (/\bbba\b|business administration/.test(s)) return "bba";
  if (/\bbca\b|bachelor of computer application/.test(s)) return "bca";
  if (/\bmba\b|master of business|management studies/.test(s)) return "mba";
  if (/\bmca\b|master of computer application/.test(s)) return "mca";
  if (/data science|\(ds\)|\bcsd\b|siesdi|sisdi/.test(s)) return "csd";
  if (/artificial intelligence|machine learning|aiml|\bcsm\b/.test(s)) return "csm";
  if (/cyber security|\bcsc\b/.test(s)) return "csc";
  if (/information technology/.test(s)) return "it";
  if (/electronics\s*(?:&|and)\s*communication|\bece\b/.test(s)) return "ece";
  if (/electrical|\beee\b/.test(s)) return "eee";
  if (/mechanical|\bmech\b/.test(s)) return "mech";
  if (/civil/.test(s)) return "civil";
  if (/computer science|computer engineering|\bcse\b/.test(s)) return "cse";
  return "";
}

function normalizedProgrammes(entities) {
  const seen = new Map();
  for (const r of entities.programs || []) {
    if (!r || !r.branch || !r.program) continue;
    const prog = canonicalProgram(r.program);
    const category = norm(r.category || "");
    const key = `${prog}|${canonicalProgrammeBranch(r.branch)}|${category}`;
    let score = 0;
    if (r.intake) score += 2;
    if (r.duration) score += 1;
    if (/\/programs\.php/i.test(r.sourceUrl || "")) score += 2;
    if (r.category) score += 1;
    if (r.name) score += 1;
    const prev = seen.get(key);
    if (!prev || score > prev.score) seen.set(key, { score, r: { ...r, program: prog } });
  }
  const order = ["B.Tech", "M.Tech", "MBA", "MCA", "BBA", "BCA", "Diploma"];
  return [...seen.values()]
    .map((x) => x.r)
    .sort((a, b) => {
      const ai = order.indexOf(a.program);
      const bi = order.indexOf(b.program);
      if (ai !== bi) return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
      const ac = /working/i.test(a.category || "") ? 1 : 0;
      const bc = /working/i.test(b.category || "") ? 1 : 0;
      if (ac !== bc) return ac - bc;
      return String(a.branch).localeCompare(String(b.branch));
    });
}

function programmeLine(r) {
  const bits = [`${r.intake ? `${r.intake} seats` : "intake not published"}`];
  if (r.duration) bits.push(r.duration);
  if (r.category && /working/i.test(r.category)) bits.push("Working Professionals");
  return `• ${r.branch || r.program} — ${bits.join(", ")}`;
}

function programmeListing(core, entities, nq, raw, addSource) {
  let rows = normalizedProgrammes(entities);
  if (!rows.length) return null;
  const rawText = String(raw || "");
  const nonBtech =
    /\b(apart\s+from|other\s+than|besides|excluding|except|non[- ]?|without)\b[^.!?]{0,40}\bb\.?\s*tech\b/i.test(rawText) ||
    /\bb\.?\s*tech\b[^.!?]{0,30}\b(apart|other\s+than|besides|excluding|except|non)\b/i.test(rawText);
  const progCode = requestedProgrammeCode(rawText);
  const branches = (nq.branches || []).filter((b) => b && ["cse", "ece", "eee", "mech", "civil", "it", "csm", "csd", "csc", "bsh", "mba", "mca", "bba", "bca", "diploma"].includes(b));
  if (nonBtech) {
    rows = rows.filter((r) => r.program !== "B.Tech");
  } else if (progCode) {
    rows = rows.filter((r) => r.program === progCode);
  }
  if (branches.length) {
    // When user asks for "CSE branches" (or similar broad queries), include
    // all CSE department specializations: CSE, CSM, CSD, CSC.
    const cseRelated = branches.includes("cse") && branches.length === 1;
    const allowedDeptKeys = cseRelated ? ["cse", "csm", "csd", "csc"] : branches;
    const filtered = rows.filter((r) => allowedDeptKeys.includes(programmeDeptKey(r)));
    if (filtered.length) rows = filtered;
    // "CSE branches" should stay a B.Tech branch listing unless another
    // programme was explicitly requested.
    if (!progCode && !nonBtech && branches.some((b) => !["mba", "mca", "bba", "bca", "diploma"].includes(b)) &&
        /\b(branches|branch|b\.?\s*tech|btech|intake|seats)\b/i.test(rawText)) {
      const ug = rows.filter((r) => r.program === "B.Tech");
      if (ug.length) rows = ug;
    }
  }
  if (!rows.length) return null;

  for (const r of rows.slice(0, 4)) {
    const url = r.sourceUrl || "https://adityatekkali.edu.in/programs.php";
    addSource(r.sourceId || "", url, "Programmes");
  }
  const asksDetails = /\b(details?|about|info|information|duration|eligibility|structure)\b/i.test(rawText);
  let reply;
  const specific = rows.length === 1 || ((progCode === "MCA" || progCode === "MBA" || progCode === "BBA" || progCode === "BCA") && branches.length && rows.every((r) => r.program === progCode));
  if (specific && rows.length <= 2) {
    if (rows.length > 1) {
      reply = `AITAM ${rows[0].program} programme details:\n${rows.map((r) => `${programmeLine(r)}${r.level ? ` — ${r.level}` : ""}`).join("\n")}\n\nSource: ${rows[0].sourceUrl || "https://adityatekkali.edu.in/programs.php"}`;
    } else {
      const r = rows[0];
      const lines = [r.branch && r.branch !== r.program ? `${r.program} — ${r.branch}` : r.program];
      lines.push(`• Level: ${r.level || r.program}`);
      if (r.duration) lines.push(`• Duration: ${r.duration}`);
      lines.push(`• Intake: ${r.intake ? `${r.intake} seats` : "not published on the official programme page"}`);
      if (r.category && /working/i.test(r.category)) lines.push("• Category: Working Professionals");
      if (r.sourceUrl) lines.push(`• Source: ${r.sourceUrl}`);
      reply = `AITAM ${r.program} programme details:\n${lines.join("\n")}`;
    }
  } else {
    const groups = new Map();
    for (const r of rows) {
      if (!groups.has(r.program)) groups.set(r.program, []);
      groups.get(r.program).push(r);
    }
    const parts = [];
    for (const [prog, list] of groups) {
      parts.push(`${prog} (${list.length}):\n${list.map(programmeLine).join("\n")}`);
    }
    const header = nonBtech
      ? `AITAM programmes other than B.Tech (${rows.length}):`
      : progCode
        ? `AITAM ${progCode} programmes (${rows.length}):`
        : `AITAM programmes offered (${rows.length} official programmes):`;
    reply = `${header}\n${parts.join("\n\n")}\n\nIntake figures are as published; "intake not published" means the official page does not state a number.${asksDetails ? "" : ""}`;
  }
  const suggestionPool = [];
  const pushSuggestion = (label, value, kind = "new-topic", intentId = "programs", context = null, targetCategory = "programs") => {
    if (suggestionPool.some((x) => x.value.toLowerCase() === String(value).toLowerCase())) return;
    suggestionPool.push({ label, value, kind, intentId, context, targetCategory });
  };
  if (specific && rows.length <= 2 && rows[0]) {
    const r0 = rows[0];
    pushSuggestion("What are its fees?", "What are its fees?", "contextual-followup", "fees", { programme: r0.program, branch: r0.branch }, "fees");
    pushSuggestion(`Who is the HOD of ${r0.program}?`, `Who is the HOD of ${r0.program}?`, "new-topic", "hod", null, "departments");
    pushSuggestion("Show all programmes", "What are all the programmes offered by AITAM?", "new-topic", "programs", null, "programs");
    if (r0.program !== "MCA") pushSuggestion("MCA details", "MCA details", "new-topic", "programs", null, "programs");
    if (r0.program !== "MBA") pushSuggestion("MBA details", "MBA details", "new-topic", "programs", null, "programs");
  } else {
    pushSuggestion("B.Tech branches", "B.Tech branches", "new-topic", "programs", null, "programs");
    pushSuggestion("MBA details", "MBA details", "new-topic", "programs", null, "programs");
    pushSuggestion("MCA details", "MCA details", "new-topic", "programs", null, "programs");
    pushSuggestion("List all departments", "List all departments", "new-topic", "department-list", null, "departments");
  }
  return {
    type: "programs",
    confidence: 0.9,
    reply,
    sources: [],
    facts: { programmes: rows, filter: { program: nonBtech ? "non-B.Tech" : progCode || "", branches } },
    suggestions: suggestionPool.slice(0, 4),
    suggestionsAreStructured: true,
  };
}

/* ---------------- department / HOD / R&D answers ---------------- */

function departmentNamesAnswer(core, entities, addSource) {
  const depts = (entities.departments || []).filter((d) => d && (d.key || d.name));
  if (!depts.length) return null;
  const names = depts.map((d) => d.name || deptLabel(d.key));
  addSource("web:departments", "https://adityatekkali.edu.in/departments.php", "Departments");
  // BBA/BCA are official departments whose pages are separate from the
  // departments.php overview list; cite them directly.
  for (const key of ["bba", "bca"]) {
    const d = depts.find((x) => x.key === key);
    if (d && d.sourceUrl) addSource(d.sourceId || "", d.sourceUrl, `${deptLabel(key)} department`);
  }
  return {
    type: "department-list",
    confidence: 0.92,
    reply: `AITAM has ${depts.length} departments:\n${names.map((n) => `• ${n}`).join("\n")}\n\nSource: https://adityatekkali.edu.in/departments.php`,
    sources: [],
    facts: { departments: depts.map((d) => ({ key: d.key, name: d.name || deptLabel(d.key) })) },
    suggestions: [
      { label: "List all HODs", value: "List all HODs", kind: "new-topic", intentId: "hod-list", targetCategory: "departments" },
      { label: "List all departments with their HODs", value: "List all departments with their HODs", kind: "new-topic", intentId: "hod-list", targetCategory: "departments" },
      { label: "CSE department details", value: "CSE department details", kind: "new-topic", intentId: "department", targetCategory: "departments" },
      { label: "Who are the faculty in CSE?", value: "Who are the faculty in CSE?", kind: "new-topic", intentId: "faculty", targetCategory: "faculty" },
    ],
    suggestionsAreStructured: true,
  };
}

function hodListAnswer(core, entities, addSource) {
  const depts = (entities.departments || []).filter((d) => d && (d.key || d.name));
  if (!depts.length) return null;
  const lines = [];
  const missing = [];
  for (const d of depts) {
    const hod = hodForDepartment(entities, d);
    if (!hod || !plausiblePersonName(hod.name)) {
      missing.push(d.name || deptLabel(d.key));
      continue;
    }
    const bits = [`**${displayName(hod.name)}**`];
    if (hod.role && /professor|associate|assistant/i.test(hod.role)) bits.push(hod.role);
    if (hod.email) bits.push(hod.email);
    lines.push(`• ${d.name || deptLabel(d.key)}: ${bits.join(" — ")}`);
    if (hod.sourceId || hod.sourceUrl) addSource(hod.sourceId || "", hod.sourceUrl, "Contacts");
  }
  if (!lines.length) return null;
  addSource("web:contact", "https://adityatekkali.edu.in/contact.php", "Contact");
  return {
    type: "hod-list",
    confidence: 0.92,
    reply:
      `Heads of Departments (HODs) at AITAM:\n${lines.join("\n")}` +
      (missing.length ? `\n\nHOD not published on the official site for: ${missing.join(", ")}.` : "") +
      `\n\nSource: https://adityatekkali.edu.in/contact.php`,
    sources: [],
    facts: { hods: depts.map((d) => ({ key: d.key, department: d.name || deptLabel(d.key), hod: (hodForDepartment(entities, d) || {}).name || "" })) },
    suggestions: [
      { label: "List all departments", value: "List all departments", kind: "new-topic", intentId: "department-list", targetCategory: "departments" },
      { label: "Who is the HOD of CSE?", value: "Who is the HOD of CSE?", kind: "new-topic", intentId: "hod", targetCategory: "departments" },
      { label: "Who is the HOD of ECE?", value: "Who is the HOD of ECE?", kind: "new-topic", intentId: "hod", targetCategory: "departments" },
      { label: "CSE faculty names list", value: "CSE faculty names list", kind: "new-topic", intentId: "faculty", targetCategory: "faculty" },
    ],
    suggestionsAreStructured: true,
  };
}

function researchAnswer(core, entities, nq, raw, addSource) {
  const r = entities.research || {};
  const dean = r.dean || findContactForRole(entities, "dean r&d");
  let director = r.director || findContactForRole(entities, "director r&d");
  if (!director) {
    director = (entities.contacts || []).find(
      (c) => c && /\bdirector\b/.test(norm(c.role)) && /\br\s*&\s*d\b|\bresearch\b/.test(norm(c.role))
    );
  }
  const rawText = String(raw || "");
  const wantsDean = /\bdean\b/i.test(rawText) && /\b(r\s*&\s*d|r\s+and\s+d|rnd|research)\b/i.test(rawText);
  const wantsDirector = /\bdirector\b/i.test(rawText) && /\b(r\s*&\s*d|r\s+and\s+d|rnd|research)\b/i.test(rawText);
  const wantsIncharge = /\bin[-\s]?charge\b/i.test(rawText);
  const wantsHead = wantsDean || wantsDirector || /\b(who|whose|name|evaru)\b/i.test(rawText) && /\b(head|heads|heading|lead|leads|dean|director|in[-\s]?charge|r\s*&\s*d|research)\b/i.test(rawText) || /\b(head|heads|heading|leads?)\s+(?:of\s+)?(?:the\s+)?(?:r\s*&\s*d|research)\b/i.test(rawText);
  const baseUrl = r.sourceUrl || "https://adityatekkali.edu.in/researchanddevelopment.php";
  const baseId = r.sourceId || "web:researchanddevelopment";
  addSource(baseId, baseUrl, "Research And Development Cell");
  if (wantsDean && dean) addSource(dean.sourceId || "web:contact", dean.sourceUrl || "https://adityatekkali.edu.in/contact.php", "Contact");
  if (wantsDirector && director) addSource(director.sourceId || "web:contact", director.sourceUrl || "https://adityatekkali.edu.in/contact.php", "Contact");

  const personLine = (c, label) => {
    if (!c || !c.name) return "";
    const bits = [`${label}: **${displayName(c.name)}**`];
    if (c.email) bits.push(c.email);
    if (c.phone) bits.push(`phone ${fmtPhone(c.phone)}`);
    return `• ${bits.join(" — ")}`;
  };

  if (wantsHead && (wantsDean || wantsDirector || /\b(who|whose|name|evaru)\b/i.test(rawText) || /\b(head|heads|heading|leads?)\b/i.test(rawText))) {
    const lines = [];
    if (wantsDirector && !wantsDean) {
      if (director) lines.push(personLine(director, "Director (R&D)"));
      else lines.push("• Director (R&D): not published on the official contacts page.");
    } else if (wantsDean && !wantsDirector) {
      if (dean) lines.push(personLine(dean, "Dean R&D"));
      else lines.push("• Dean R&D: not published on the official contacts page.");
    } else {
      if (dean) lines.push(personLine(dean, "Dean R&D"));
      else lines.push("• Dean R&D: not published on the official contacts page.");
      if (director) lines.push(personLine(director, "Director (R&D)"));
    }
    if (wantsIncharge && (r.coordinators || []).length) {
      lines.push(`• R&D in-charges listed on the official R&D Cell page: ${r.coordinators.slice(0, 6).map((c) => `${displayName(c.name)}${c.department ? ` (${c.department})` : ""}${c.role ? `, ${c.role}` : ""}`).join("; ")}.`);
    }
    if (!lines.length) return null;
    return {
      type: "research-head",
      confidence: 0.94,
      reply:
        `AITAM R&D leadership (as published on the official contacts/R&D Cell pages):\n${lines.join("\n")}\n\n` +
        `Source: ${(dean && dean.sourceUrl) || (director && director.sourceUrl) || "https://adityatekkali.edu.in/contact.php"}`,
      sources: [],
      facts: { dean: dean || null, director: director || null },
      suggestions: [
        { label: "R&D Cell activities", value: "What are the R&D activities at AITAM?", kind: "new-topic", intentId: "research", targetCategory: "research" },
        { label: "Research centres", value: "Research centres at AITAM", kind: "new-topic", intentId: "research", targetCategory: "research" },
        { label: "R&D policy", value: "AITAM R&D policy", kind: "new-topic", intentId: "research", targetCategory: "research" },
      ],
      suggestionsAreStructured: true,
    };
  }

  const activities = Array.isArray(r.activities) ? r.activities : [];
  const docs = Array.isArray(r.documents) ? r.documents : [];
  const asksCentres = /\b(centres?|centers?|recognition|jntu|ph\.?\s*d|scholars?|supervisors?)\b/i.test(rawText);
  const asksReports = /\breports?\b/i.test(rawText) && !/\bquestion\s*papers?\b/i.test(rawText);
  const asksPolicy = /\bpolicy\b/i.test(rawText);
  const asksPublications = /\b(publications?|patents?|ipr|journals?|books?|consultancy|funding|projects?|fdp|conferences?)\b/i.test(rawText);

  if (asksCentres) {
    const centreUrl = r.centreUrl || "https://adityatekkali.edu.in/researchcenter.php";
    addSource(r.centreId || "web:researchcenter", centreUrl, "AITAM Research Center");
    const note =
      r.centreNote ||
      "The official AITAM Research Center page describes recognition as a Research Center by JNT University, Kakinada for the CSE, Mechanical and ECE departments (2014-15 & 2015-16) and lists research facilities (computer labs, journals, reference books) and research activities.";
    return {
      type: "research-centres",
      confidence: 0.88,
      reply: `AITAM research centre:\n• ${note}\n• Research supervisors and scholars are listed on the official Research Supervisors page.\n\nSource: ${centreUrl}`,
      sources: [],
      facts: { centreNote: note },
      suggestions: [
        { label: "Research supervisors", value: "AITAM research supervisors", kind: "new-topic", intentId: "research", targetCategory: "research" },
        { label: "PhD faculty list", value: "AITAM PhD faculty list", kind: "new-topic", intentId: "research", targetCategory: "research" },
        { label: "R&D Cell", value: "R&D", kind: "new-topic", intentId: "research", targetCategory: "research" },
      ],
      suggestionsAreStructured: true,
    };
  }
  if (asksReports) {
    const reportUrl = r.reportsUrl || "https://adityatekkali.edu.in/researchreports.php";
    addSource(r.reportsId || "web:researchreports", reportUrl, "AITAM - Research Reports");
    return {
      type: "research-reports",
      confidence: 0.86,
      reply:
        `AITAM's official Research Reports page lists sponsored research project reports (UGC/AICTE-funded projects across ECE, IT, MBA, Maths, ME and others). ` +
        `The R&D Cell page also links the R&D Policy, research publications, patents, consultancy and external funding documents.\n\nSource: ${reportUrl}`,
      sources: [],
      facts: { reportUrl },
      suggestions: [
        { label: "R&D Cell", value: "R&D", kind: "new-topic", intentId: "research", targetCategory: "research" },
        { label: "External funding", value: "AITAM external funding research", kind: "new-topic", intentId: "research", targetCategory: "research" },
        { label: "Research publications", value: "AITAM research publications", kind: "new-topic", intentId: "research", targetCategory: "research" },
      ],
      suggestionsAreStructured: true,
    };
  }
  if (asksPolicy) {
    const policyDocs = docs.filter((d) => /polic/i.test(d.label || ""));
    const links = policyDocs.slice(0, 3).map((d) => `• ${d.label}: ${d.url}`).join("\n");
    return {
      type: "research-policy",
      confidence: 0.88,
      reply:
        `AITAM's R&D Cell page publishes the R&D Policy documents` +
        (links ? `:\n${links}` : " (R&D Policy and R&D Policy w.e.f. 2027).") +
        `\n\nSource: ${baseUrl}`,
      sources: [],
      facts: { policyDocs },
      suggestions: [
        { label: "R&D Cell", value: "R&D", kind: "new-topic", intentId: "research", targetCategory: "research" },
        { label: "Research centres", value: "Research centres at AITAM", kind: "new-topic", intentId: "research", targetCategory: "research" },
      ],
      suggestionsAreStructured: true,
    };
  }
  if (asksPublications) {
    const relevant = docs.filter((d) => /publication|patent|ipr|consult|fund|fdp|membership|conference|book|citation|h-index|ethics|phd/i.test(d.label || ""));
    const bullets = relevant.slice(0, 6).map((d) => `• ${d.label}${d.url ? ` — ${d.url}` : ""}`);
    if (bullets.length) {
      return {
        type: "research-activities",
        confidence: 0.86,
        reply: `Official R&D Cell documents/pages for your query:\n${bullets.join("\n")}\n\nSource: ${baseUrl}`,
        sources: [],
        facts: { documents: relevant.slice(0, 6) },
        suggestions: [
          { label: "R&D Cell", value: "R&D", kind: "new-topic", intentId: "research", targetCategory: "research" },
          { label: "Who heads R&D?", value: "Who heads R&D?", kind: "new-topic", intentId: "research-head", targetCategory: "research" },
        ],
        suggestionsAreStructured: true,
      };
    }
  }

  // Overview (R&D / research / R&D cell / activities).
  const lines = [];
  lines.push(`AITAM has a **Research and Development Cell (R&D Cell)** that coordinates research at the institute.`);
  if (dean) lines.push(personLine(dean, "Dean R&D"));
  if (director) lines.push(personLine(director, "Director (R&D)"));
  if (activities.length) {
    lines.push(`Official R&D Cell page lists: ${activities.slice(0, 12).join(", ")}${activities.length > 12 ? " and more" : ""}.`);
  } else {
    lines.push("The official R&D Cell page links the R&D Policy, IPR/patents, research publications, consultancy, FDPs, external funding, research centre recognition and PhD/research supervisor lists.");
  }
  if ((r.coordinators || []).length) {
    lines.push(`Department R&D in-charges listed on the R&D Cell page include: ${r.coordinators.slice(0, 6).map((c) => `${displayName(c.name)}${c.department ? ` (${c.department})` : ""}`).join(", ")}${r.coordinators.length > 6 ? ", …" : ""}.`);
  }
  lines.push(`Research Centre page: ${r.centreNote || "AITAM Research Center recognition and facilities are described on the official Research Center page (researchcenter.php)."}`);
  return {
    type: "research-overview",
    confidence: 0.88,
    reply: `${lines.join("\n")}\n\nSource: ${baseUrl}`,
    sources: [],
    facts: { dean: dean || null, director: director || null, activities },
    suggestions: [
      { label: "Who heads R&D?", value: "Who heads R&D?", kind: "new-topic", intentId: "research-head", targetCategory: "research" },
      { label: "R&D activities", value: "What are the R&D activities at AITAM?", kind: "new-topic", intentId: "research", targetCategory: "research" },
      { label: "Research centres", value: "Research centres at AITAM", kind: "new-topic", intentId: "research", targetCategory: "research" },
      { label: "R&D policy", value: "AITAM R&D policy", kind: "new-topic", intentId: "research", targetCategory: "research" },
    ],
    suggestionsAreStructured: true,
  };
}

function resolveEntities(core, nq, raw, pages, opts) {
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

  // 1. A person's name / employee ID in the faculty directory.
  const fc = facultyCandidates(entities, nq, raw);

  // 1a. R&D is its own distinct category (never faculty/placements/
  // programmes). Answer only from the official R&D Cell page + contacts.
  const rawLowForCats = String(raw || "").toLowerCase();
  const researchCue =
    (nq.concepts || []).includes("research") ||
    /\br\s*&\s*d\b|\br\s+and\s+d\b|\brnd\b|\bresearch(\s*(?:&|and)\s*development)?\b/.test(rawLowForCats);
  const honorificPersonCue = norm(raw).split(" ").some((t) => NAME_HONORIFICS.has(t));
  if (researchCue && !(honorificPersonCue && fc.unique)) {
    const rOut = researchAnswer(core, entities, nq, raw, addSource);
    if (rOut) {
      rOut.sources = sources.slice();
      return rOut;
    }
  }

  // 1a-ter. "Apart from B.Tech" / "other than B.Tech" / "programmes excluding
  // B.Tech" is a programme-list query with a non-B.Tech filter — never a
  // person-name search (the "B" token used to match every B-initial faculty).
  const rawLowCue = String(raw || "").toLowerCase();
  const nonBtechCue =
    /\b(apart\s+from|other\s+than|besides|excluding|except|without)\b[^.!?]{0,40}\bb\.?\s*tech\b/i.test(rawLowCue) ||
    /\bb\.?\s*tech\b[^.!?]{0,30}\b(apart|other\s+than|besides|excluding|except)\b/i.test(rawLowCue);
  if (nonBtechCue && !asksDocument && entities.programs && entities.programs.length) {
    const pOut = programmeListing(core, entities, nq, raw, addSource);
    if (pOut) {
      pOut.sources = sources.slice();
      return pOut;
    }
  }

  // 1a-quater. Single-programme detail queries ("MBA details", "MCA
  // details", "M.Tech details", "Diploma details"): answer from the official
  // programme rows BEFORE department/faculty matching. The programme code
  // also names a department (and "M.Tech" used to match unrelated faculty),
  // but the student asked about the programme itself. Queries that explicitly
  // say "department" stay on the department route below.
  const rawForProg = String(raw || "").trim();
  const turnTextEarly = String((opts && opts.lastText) || "").trim();
  // A fee follow-up ("What are its fees?" / "MBA fees") must reach the fee
  // handler even when the combined context contains the previous programme
  // detail question ("MBA details").
  const asksFeesNow = /\b(fees?|fee\s+structure|tuition|how\s+much|entha)\b/i.test(turnTextEarly);
  const wantsOtherDetailNow = /\b(department|dept|eligibility|duration|intake|seats?|hostel|placements?|cutoff|cut-off)\b/i.test(turnTextEarly);
  const progCodeEarly = requestedProgrammeCode(rawForProg);
  const progOnlyWord = /^(?:b\.?\s*tech|m\.?\s*tech|mba|mca|bba|bca|diploma)\??$/i.test(rawForProg);
  const progDetailCue = /\b(details?|about|info|information|duration|eligibility|intake|seats?|fee|fees|structure|programme|program|course|courses)\b/i.test(rawForProg);
  if (
    progCodeEarly &&
    (progOnlyWord || progDetailCue || (nq.intents || []).includes("programs")) &&
    !(asksFeesNow && !wantsOtherDetailNow) &&
    !asksDocument &&
    !(nq.concepts || []).includes("research") &&
    !(nq.concepts || []).includes("placements") &&
    !/\b(department|dept)\b/i.test(rawForProg) &&
    entities.programs &&
    entities.programs.length
  ) {
    const pEarly = programmeListing(core, entities, nq, raw, addSource);
    if (pEarly) {
      pEarly.sources = sources.slice();
      return pEarly;
    }
  }

  // 1a-bis. Generic department / HOD listings ("List all departments",
  // "Department names only", "List all HODs", "List all departments with
  // their HODs"). Single-branch HOD/faculty/department queries continue to
  // the branch-aware block below.
  const branchList = nq.branches || [];
  const asksHodsWording =
    /\b(hods?|heads?\s+of\s+(?:the\s+)?departments?|department\s+heads?|head\s+of\s+department|hod\s+list)\b/i.test(raw) ||
    (/\b(hod|hods)\b/i.test(String((nq.text || ""))));
  const asksDepartmentsWording = /\bdepartments?\b|\bdept\b/i.test(raw);
  const asksFacultyWording = /\b(faculty|staff|professors?|teachers?|adhyapakulu)\b/i.test(raw);
  if ((asksHodsWording || ((nq.concepts || []).includes("departments") && asksHodsWording)) && !branchList.length && !asksFacultyWording) {
    const hOut = hodListAnswer(core, entities, addSource);
    if (hOut) {
      hOut.sources = sources.slice();
      return hOut;
    }
  }
  if (
    asksDepartmentsWording &&
    !branchList.length &&
    !asksHodsWording &&
    !asksFacultyWording &&
    !(nq.concepts || []).includes("placements")
  ) {
    const dOut = departmentNamesAnswer(core, entities, addSource);
    if (dOut) {
      dOut.sources = sources.slice();
      return dOut;
    }
  }

  // Topical questions ("B.Tech fees at AITAM") must not be hijacked by the
  // person matcher (the token "b" matches every B-initial faculty member).
  // Yield to the topical entity steps unless an honorific or an ID-shaped
  // token signals a person query. Bare follow-ups are unaffected.
  const topicalQuery = /\b(fees?|hostel|transport|placements?|admissions?|intake|seats?|library|timetable|syllabus|curriculum|scholarships?|canteen|cafeteria|bus|research|rnd|departments?|hods?|programmes?|programs?|program|projects?|courses?|branches|b\s*tech|m\s*tech|btech|mtech|mba|mca|bba|bca|diploma|degree|patents?|publications?|faculty|staff|professors?|teachers?|details?)\b/i.test(
    String(raw || "").toLowerCase()
  ) || /\br\s*&\s*d\b|\br\s+and\s+d\b/.test(norm(raw));
  const honorificCue = norm(raw).split(" ").some((t) => NAME_HONORIFICS.has(t));
  const codeCue = (norm(raw).match(/\b[a-z0-9]{7,}\b/g) || []).some((t) => /\d/.test(t) && /[a-z]/.test(t));
  const personIntent = !topicalQuery || honorificCue || codeCue;

  // 0. Bare follow-ups after a resolved person ("subjects" / "papers"):
  // answer the follow-up itself instead of repeating the profile. Subjects
  // are answered only from what the official profile states, with the
  // interest-vs-allocation distinction made explicit; papers are indexed
  // by branch/semester/regulation, so ask for the one missing slot.
  const lastOnly = String((opts && opts.lastText) || "").trim();
  const isFollowupTurn = !!lastOnly && norm(raw) !== norm(lastOnly);
  const bareSubjects = isFollowupTurn && /^(?:list\s+)?subjects?(?:\s+list)?\s*[.!?]*$/i.test(lastOnly);
  const barePapers = isFollowupTurn && /^(?:question\s+)?papers?\s*[.!?]*$/i.test(lastOnly);
  if (fc.top && fc.unique && (bareSubjects || barePapers)) {
    const fac = fc.top.f;
    if (fac.profileUrl) addSource(null, fac.profileUrl, `${displayName(fac.name)} — faculty profile`);
    addSource(fac.sourceId, fac.sourceUrl, `Faculty — ${deptLabel(fac.department)}`);
    const who = displayName(fac.name);
    if (bareSubjects) {
      const items = profileAreaItems(fac);
      const deptTxt = fac.departmentName || deptLabel(fac.department);
      const contact = defaultContact(entities);
      const reply = items.length
        ? `${who}'s official profile (${deptTxt}) lists these areas of interest:\n${items.slice(0, 8).map((x) => `• ${x}`).join("\n")}\n\nImportant: the AITAM website does not publish a teacher-wise "subjects taught" allocation for ${who}, so I cannot confirm from the site which subjects they are assigned this semester. Areas of interest are not the same as a course allocation.\n\nFor the current allocation, please confirm with the ${deptLabel(fac.department)} department office (${contact.text}). If you meant a different branch/semester's subject list, tell me the branch and semester.\n\nSource: ${fac.profileUrl || fac.sourceUrl}`
        : `${who}'s official profile on the AITAM website does not list subjects or areas of interest, and the site publishes no teacher-wise subjects-taught allocation for ${who} — so I cannot confirm assigned subjects from the website.\n\nIf you meant the subject list for a branch/semester, tell me i.e. "CSE 3-2 subjects". For the current allocation, please confirm with the ${deptLabel(fac.department)} department office (${contact.text}).\n\nSource: ${fac.profileUrl || fac.sourceUrl}`;
      return {
        type: "faculty-person",
        confidence: 0.9,
        reply,
        sources,
        facts: fac,
        suggestions: [
          { label: `Who is the HOD of ${deptLabel(fac.department)}?`, value: `Who is the HOD of ${deptLabel(fac.department)}?`, kind: "new-topic", intentId: "hod", targetCategory: "departments" },
          { label: `Who are the faculty in ${deptLabel(fac.department)}?`, value: `Who are the faculty in ${deptLabel(fac.department)}?`, kind: "new-topic", intentId: "faculty", targetCategory: "faculty" },
          { label: `${deptLabel(fac.department)} department details`, value: `${deptLabel(fac.department)} department details`, kind: "new-topic", intentId: "department", targetCategory: "departments" },
        ],
        suggestionsAreStructured: true,
      };
    }
    const deptKey = String(fac.department || "").toUpperCase();
    const buttons = ["1-1", "1-2", "2-1", "2-2", "3-1", "3-2", "4-1", "4-2"].map((sem) => ({
      label: sem,
      value: deptKey ? `${deptKey} ${sem} question papers` : `${sem} question papers`,
    }));
    const reply =
      `Question papers on the AITAM site are indexed by branch/semester/regulation — they are not linked to individual teachers, and no papers are published under ${who}'s name.\n\n` +
      `Assuming you want ${deptLabel(fac.department)} papers, which semester? (Or type the branch/semester/regulation yourself.)`;
    return {
      type: "faculty-person",
      confidence: 0.7,
      reply,
      sources,
      clarify: S.clarify(
        { question: "Which branch/semester papers do you want?", buttons },
        { intentId: "qp", context: deptKey ? { branch: deptKey } : null, targetCategory: "question-papers" }
      ),
      facts: fac,
      suggestions: [],
      suggestionsAreStructured: true,
    };
  }
  if (personIntent && fc.top && fc.unique) {
    const fac = fc.top.f;
    if (fac.profileUrl) addSource(null, fac.profileUrl, `${fac.name} — faculty profile`);
    addSource(fac.sourceId, fac.sourceUrl, `Faculty — ${deptLabel(fac.department)}`);
    return {
      type: "faculty-person",
      confidence: 0.94,
      reply: facultyReplyLines(fac).join("\n") + `\n\nSource: ${fac.profileUrl || fac.sourceUrl}`,
      sources,
      facts: fac,
    };
  }
  // Ambiguous short name: several people genuinely match. Ask the student to
  // pick one (buttons carry employee IDs / full names from the directory)
  // instead of silently returning a possibly-wrong person or "not available".
  if (personIntent && fc.candidates.length && fc.top && !fc.employee) {
    const near = fc.candidates
      .filter((c) => c.score >= Math.max(4, fc.top.score - 2.5) || c.weighted >= fc.top.weighted - 1)
      .slice(0, 6);
    const personLike = fc.qtoks.length >= 1 && fc.qtoks.every((t) => t.length === 1 || /^[a-z][a-z0-9-]*$/.test(t));
    if (personLike && near.length >= 2 && fc.top.weighted >= 1) {
      const buttons = near.map(({ f }) => ({
        label: `${displayName(f.name)} — ${deptLabel(f.department)}`,
        value: facultyCodeOf(f) || `${displayName(f.name)} (${deptLabel(f.department)})`,
      }));
      for (const { f } of near) {
        if (f.profileUrl) addSource(null, f.profileUrl, `${displayName(f.name)} — faculty profile`);
        addSource(f.sourceId, f.sourceUrl, `Faculty — ${deptLabel(f.department)}`);
      }
      const reply =
        `I found ${near.length} faculty matching "${raw.trim()}". Which person did you mean?\n` +
        near.map(({ f }) => `• ${displayName(f.name)} — ${f.designation || "Faculty"}, ${f.departmentName || deptLabel(f.department)}`).join("\n");
      return {
        type: "faculty-ambiguous",
        confidence: 0.45,
        lowConfidence: true,
        reply,
        sources,
        clarify: S.clarify(
          { question: "Which person did you mean?", buttons },
          { intentId: "faculty-lookup", context: raw.trim(), targetCategory: "faculty" }
        ),
        facts: { candidates: near.map((c) => c.f) },
        suggestions: [],
        suggestionsAreStructured: true,
      };
    }
  }

  // 1b. Bare one-word / short intents ("faculty", "hod", "dbms",
  // "silver jubilee"): answer deterministically from the entity directory
  // and pages instead of returning a weak extractive snippet.
  {
    const bare = norm(raw).trim();
    const facultyAll = (entities.faculty || []).filter((f) => plausiblePersonName(f.name));
    if (/^(faculty|staff|teachers?|professors?)$/.test(bare) && facultyAll.length) {
      const counts = new Map();
      for (const f of facultyAll) counts.set(f.department, (counts.get(f.department) || 0) + 1);
      const lines = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([d, n]) => `• ${deptLabel(d)}: ${n} faculty`);
      for (const d of entities.departments || []) addSource(d.sourceId, d.sourceUrl, `${deptLabel(d.key)} department`);
      return {
        type: "faculty-overview",
        confidence: 0.9,
        reply: `AITAM has **${facultyAll.length} faculty members** across its departments:\n${lines.join("\n")}\n\nTell me a department (e.g. "CSE faculty") or a person's name for details.`,
        sources,
        facts: {},
        suggestions: [
          { label: "CSE faculty names list", value: "CSE faculty names list", kind: "new-topic", intentId: "faculty", targetCategory: "faculty" },
          { label: "Who is the HOD of CSE?", value: "Who is the HOD of CSE?", kind: "new-topic", intentId: "hod", targetCategory: "departments" },
          { label: "How many faculty members are in ECE?", value: "How many faculty members are in ECE?", kind: "new-topic", intentId: "faculty", targetCategory: "faculty" },
        ],
        suggestionsAreStructured: true,
      };
    }
    if (/^(hod|heads?|head of department)$/.test(bare)) {
      const lines = [];
      for (const d of entities.departments || []) {
        const contactHod = (entities.contacts || []).find((c) => {
          const rc = norm(c.role);
          return rc.includes("hod") && (rc.includes(norm(d.key)) || (d.key === "bsh" && rc.includes("bsh")));
        });
        const name = contactHod && contactHod.email ? contactHod.name : d.hod || (contactHod ? contactHod.name : "");
        if (!name || !plausiblePersonName(name)) continue;
        const bits = [`**${displayName(name)}**`];
        if (contactHod && contactHod.email) bits.push(contactHod.email);
        lines.push(`• ${deptLabel(d.key)}: ${bits.join(" — ")}`);
        addSource(d.sourceId, d.sourceUrl, `${deptLabel(d.key)} department`);
      }
      if (lines.length) {
        return {
          type: "hod-list",
          confidence: 0.9,
          reply: `Heads of Departments (HODs) at AITAM:\n${lines.join("\n")}\n\nAsk "HOD of CSE" (or any branch) for contact details.`,
          sources,
          facts: {},
          suggestions: [
            { label: "Who is the HOD of CSE?", value: "Who is the HOD of CSE?", kind: "new-topic", intentId: "hod", targetCategory: "departments" },
            { label: "Who is the HOD of ECE?", value: "Who is the HOD of ECE?", kind: "new-topic", intentId: "hod", targetCategory: "departments" },
            { label: "CSE faculty names list", value: "CSE faculty names list", kind: "new-topic", intentId: "faculty", targetCategory: "faculty" },
          ],
          suggestionsAreStructured: true,
        };
      }
    }
    const SUBJECT_TOKENS = {
      dbms: "Database Management Systems",
      mfcs: "Mathematical Foundation in Computer Science",
      oop: "Object Oriented Programming",
      daa: "Design and Analysis of Algorithms",
      toc: "Theory of Computation",
      cn: "Computer Networks",
      os: "Operating Systems",
    };
    if (SUBJECT_TOKENS[bare]) {
      const full = SUBJECT_TOKENS[bare];
      for (const c of core.cards || []) {
        if (new RegExp(full.split(" ")[0], "i").test(c.title || "") && /syllabus/i.test(`${c.title} ${c.section || ""}`)) addSource(c.id, c.url, c.title);
        if (sources.length >= 2) break;
      }
      return {
        type: "subject-overview",
        confidence: 0.8,
        reply: `${bare.toUpperCase()} stands for **${full}** at AITAM.\n\nI can show its syllabus units, previous question papers, subject code, or faculty whose profiles list it as an area of interest — which branch/regulation do you need?`,
        sources,
        facts: {},
        suggestions: [
          { label: `${full} question papers`, value: `${full} question papers`, kind: "new-topic", intentId: "qp", targetCategory: "question-papers" },
          { label: `${full} units`, value: `${full} units`, kind: "new-topic", intentId: "syllabus", targetCategory: "syllabus" },
          { label: `Who teaches ${full}?`, value: `Who teaches ${full}?`, kind: "new-topic", intentId: "faculty", targetCategory: "faculty" },
        ],
        suggestionsAreStructured: true,
      };
    }
    if (/silver\s+ju(?:bilee|nilee|bilee)/i.test(raw) && pages) {
      const snippets = [];
      const pageList = pages instanceof Map ? [...pages.values()] : Array.isArray(pages) ? pages : [];
      for (const p of pageList) {
        const t = String((p && p.text) || "").replace(/\s+/g, " ");
        const m = t.match(/.{0,80}SILVER\s+JU\w{4,}.{0,80}/i);
        if (m && !snippets.some((s) => s.url === p.url)) {
          snippets.push({ url: p.url, text: m[0].trim() });
          addSource(p.id || null, p.url, p.title || "AITAM page");
        }
        if (snippets.length >= 2) break;
      }
      if (snippets.length) {
        return {
          type: "event-overview",
          confidence: 0.85,
          reply: `AITAM marked its Silver Jubilee (25 years) with celebrations announced in late November–December 2026. The website mentions:\n${snippets.map((s) => `• “${s.text}”`).join("\n")}\n\nSee the linked notice(s) on the homepage/circulars for the schedule.`,
          sources,
          facts: {},
          suggestions: [
            { label: "Latest circulars", value: "Latest circulars", kind: "new-topic", intentId: "circulars", targetCategory: "circulars" },
            { label: "What is the NAAC rating?", value: "What is the NAAC rating?", kind: "new-topic", intentId: "accreditation", targetCategory: "accreditation" },
            { label: "About AITAM college", value: "About AITAM college", kind: "new-topic", intentId: "about", targetCategory: "about" },
          ],
          suggestionsAreStructured: true,
        };
      }
    }
  }

  // 2. Leadership / office holder.
  const role = findRole(nq, raw);
  if (role) {
    const c = findContactForRole(entities, role);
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
      const asksHod = /\b(hod|head of (the )?department|head\s+of\s+dept|vibhagadhipati)\b/i.test(raw) || ((nq.intents || []).includes("departments") && /\bwho\b/i.test(raw));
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
      const hodInfo = hodForDepartment(entities, d);
      const contactHod = hodInfo ? hodInfo.contact : null;
      const hodName = hodInfo && hodInfo.name ? hodInfo.name : "";
      if (asksHod && hodName && !asksSeats) {
        addSource(d.sourceId, d.sourceUrl, `${deptLabel(d.key)} department`);
        if (d.facultyPageId) addSource(d.facultyPageId, d.sourceUrl, `${deptLabel(d.key)} faculty`);
        if (contactHod) addSource(contactHod.sourceId, contactHod.sourceUrl, "Contact");
        return {
          type: "hod",
          confidence: 0.9,
          reply:
            `HOD of ${deptLabel(d.key)}: **${hodName}**` +
            (d.hodDesignation || (contactHod && contactHod.role) ? ` (${d.hodDesignation || contactHod.role})` : "") +
            (contactHod && contactHod.email ? ` — ${contactHod.email}` : "") +
            (contactHod && contactHod.phone ? `, phone ${fmtPhone(contactHod.phone)}` : "") +
            `.\n\nSource: ${contactHod ? contactHod.sourceUrl : d.sourceUrl}`,
          sources,
          facts: { department: d, hod: hodName },
        };
      }
      if ((asksFaculty || asksCount) && !asksSeats) {
        const members = (entities.faculty || []).filter((f) => f.department === d.key && plausiblePersonName(f.name));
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
        !asksFeesNow &&
        ((nq.concepts || []).includes("departments") || /\bdepartment\b/i.test(raw) || /\bdetails?\b/i.test(raw)) &&
        !(nq.concepts || []).includes("placements")
      ) {
        addSource(d.sourceId, d.sourceUrl, `${deptLabel(d.key)} department`);
        const canonicalDeptPrograms = normalizedProgrammes(entities)
          .filter((r) => programmeDeptKey(r) === d.key)
          .map((r) => {
            const base = r.branch && String(r.branch).toLowerCase() !== String(r.program).toLowerCase()
              ? `${r.program} ${r.branch}`
              : r.program;
            return /working/i.test(r.category || "") ? `${base} (Working Professionals)` : base;
          });
        const deptProgramsShown = canonicalDeptPrograms.length
          ? canonicalDeptPrograms
          : (d.programs || []);
        const deptHodName = hodName || d.hod || "";
        return {
          type: "department",
          confidence: 0.82,
          reply:
            `${deptLabel(d.key)} department` +
            (deptHodName ? ` — HOD **${deptHodName}**` : "") +
            (/^\d+$/.test(String(d.intake || "").trim()) ? `, intake ${d.intake}` : "") +
            (deptProgramsShown.length ? `, programmes: ${deptProgramsShown.join(", ")}` : "") +
            `.\n\nSource: ${d.sourceUrl}`,
          sources,
          facts: d,
        };
      }
    }
  }

  // 3b. Admissions eligibility (percentage / marks / "avvalante entha").
  // This must run BEFORE the fees shortcut: "entha" in an eligibility
  // question previously hijacked it into the tuition table. Exam-attendance
  // eligibility ("eligible to appear for exams") is a different question and
  // falls through to retrieval. Only officially published facts are stated:
  // counselling-route seats are allotted by entrance rank (no fixed minimum
  // percentage is published for that route), while the NRI admissions page
  // publishes a 50% rule for Category-B NRI seats.
  const asksEligibility =
    !asksDocument &&
    /\b(eligib\w*|avvalante|avvali|avvante|entha\s+percentage|minimum\s+(marks|percentage|percent)|required\s+(marks|percentage|percent|score)|entry\s+criteria)\b/i.test(raw) &&
    !/\b(exam|attendance|appear|detention)\b/i.test(raw);
  if (asksEligibility && ((entities.contacts || []).length >= 0)) {
    addSource("web:admissions", "https://adityatekkali.edu.in/admissions.php", "Admissions");
    addSource(null, "https://adityatekkali.edu.in/admissions_nri.php", "NRI admissions");
    const c = defaultContact(entities);
    const wantsFreeSeat = /\b(free\s*seat|category\s*[- ]?\s*a|a[- ]category|counselling|counseling|eapcet)\b/i.test(raw);
    const wantsCatB = /\b(cat[- ]?b|category\s*[- ]?\s*b|management\s+quota|nri)\b/i.test(raw);
    const lines = [];
    if (wantsFreeSeat || !wantsCatB) {
      lines.push(
        "Free-seat / Category-A (counselling) admission is allotted through the AP EAPCET counselling process based on entrance rank — the AITAM admissions page does not publish a single minimum percentage cutoff for this route, so eligibility depends on your EAPCET rank and the counselling schedule/closing ranks for that year.",
      );
    }
    if (wantsCatB || !wantsFreeSeat) {
      lines.push(
        "Category-B NRI seats: the official NRI admissions page states candidates must have passed the qualifying examination with not less than 50% marks in the prescribed group subjects, or 50% aggregate marks, or a CGPA equivalent to 5 on a 10-point scale (this page references the AICTE/affiliation intake for AY 2022-23, so confirm the current year's notification).",
      );
    }
    lines.push("Admission procedure, counselling and category details are on the Admissions page linked below.");
    lines.push(`For the current year's exact criteria, contact the admissions office: ${c.text}.`);
    return {
      type: "admissions-eligibility",
      confidence: 0.85,
      reply: `AITAM admission eligibility:\n${lines.map((l) => `• ${l}`).join("\n")}\n\nSource: https://adityatekkali.edu.in/admissions.php`,
      sources,
      facts: {},
    };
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
  const asksFee = !asksDocument && feeMention && !asksWaiverRefund && !asksSuppFee && !asksPaySteps && !asksEligibility;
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
    /\b(syllabus|curriculum|course\s+structure|regulation|subjects|semester)\b/i.test(raw);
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
  if (
    asksPrograms &&
    !(nq.concepts || []).includes("research") &&
    entities.programs &&
    entities.programs.length
  ) {
    const pOut = programmeListing(core, entities, nq, raw, addSource);
    if (pOut) {
      pOut.sources = sources.slice();
      return pOut;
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

/**
 * Faculty-by-subject: "professors database subject", "who teaches DBMS?".
 * Searches individual faculty-profile chunks for the subject named under an
 * Areas-of-Interest / Specialization / Subjects-Taught segment and lists those
 * faculty. It never claims a subject allocation: unless a profile explicitly
 * says "subjects taught", the answer states that interest is not assignment.
 */
async function facultyBySubject(nq, raw) {
  const text = String(raw || "");
  if (!/\b(faculty|professor|professors|teacher|teachers|staff|who\s+teaches|teaches|adhyapakulu)\b/i.test(text)) return null;
  const stop = new Set([
    "faculty", "professor", "professors", "teacher", "teachers", "staff", "subject", "subjects",
    "details", "detail", "who", "teaches", "teaching", "taught", "teach", "tell", "me", "all", "list",
    "names", "name", "kavali", "kavala", "chupinchu", "cheppu", "cheppandi", "enti", "evaru", "the", "a",
    "an", "in", "for", "of", "aitam", "college", "department", "dept", "branch", "are", "there", "any",
    "have", "has", "is", "do", "we", "you", "i", "want", "need", "gurinchi",
    // Paper clause of a compound question ("...and where is last year's
    // paper") must not become the subject needle.
    "paper", "papers", "last", "year", "years", "previous", "old", "question", "where",
    "download", "pdf", "get", "give", "show",
  ]);
  const branchKeys = new Set((nq && nq.branches) || []);
  const rawTokens = norm(text).split(/\s+/).filter(Boolean);
  const content = rawTokens.filter((t) => !stop.has(t) && !branchKeys.has(t) && t.length >= 2 && !/^\d+$/.test(t));
  if (!content.length) return null;
  const expansions = { dbms: ["database", "management", "systems"], os: ["operating", "systems"], cn: ["computer", "networks"], mfcs: ["mathematical", "foundation", "computer", "science"] };
  const needles = new Set(content);
  for (const t of content) for (const e of expansions[t] || []) needles.add(e);
  // Distinctive needle: the longest content token (e.g. "database").
  const distinctive = [...content].sort((a, b) => b.length - a.length)[0];
  if (!distinctive || distinctive.length < 3) return null;

  const docs = await loadDocs();
  const chunks = (docs && docs.chunks) || [];
  const core = CORE;
  const faculty = (core && core.entities && core.entities.faculty) || [];
  const byProfile = new Map();
  for (const f of faculty) if (f.profileUrl) byProfile.set(String(f.profileUrl).toLowerCase(), f);

  const scored = new Map(); // profileUrl -> {score, chunk, fac}
  for (const ch of chunks) {
    const url = String(ch.url || "");
    if (!/faculty\/profiles\/|\/Files\/Faculty\//i.test(url)) continue;
    const txt = String(ch.text || "");
    const low = txt.toLowerCase();
    if (![...needles].some((t) => low.includes(t))) continue;
    // Prefer the Areas-of-Interest / Specialization / Subjects-Taught window.
    let windowText = "";
    const seg = txt.match(/(areas?\s*of\s*(?:interest|speciali[sz]ation)|speciali[sz]ation|subjects?\s*taught|research\s*interests?)[\s\S]{0,700}/i);
    if (seg) windowText = seg[0].toLowerCase();
    let score = 0;
    if (windowText) {
      for (const t of needles) if (windowText.includes(t)) score += 2;
      if (windowText.includes(distinctive)) score += 3;
    } else {
      // No explicit interest segment: only count a chunk that matches several
      // needles (avoids incidental publication-title mentions).
      let hits = 0;
      for (const t of needles) if (low.includes(t)) hits += 1;
      if (hits >= 2 && low.includes(distinctive)) score = 2;
    }
    if (score < 3) continue;
    const fac = byProfile.get(url.toLowerCase()) || null;
    if (fac && branchKeys.size && !branchKeys.has(String(fac.department || "").toLowerCase())) continue;
    const key = fac ? String(fac.profileUrl).toLowerCase() : url.toLowerCase();
    const cur = scored.get(key);
    if (!cur || score > cur.score) scored.set(key, { score, chunk: ch, fac });
  }
  const hits = [...scored.values()].sort((a, b) => b.score - a.score).slice(0, 6);
  if (!hits.length) return null;

  const subjectLabel = content.join(" ");
  const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());
  const lines = hits.map(({ chunk, fac }) => {
    if (fac) {
      const bits = [`**${displayName(fac.name)}**`];
      if (fac.designation) bits.push(fac.designation);
      bits.push(deptLabel(fac.department));
      const emp = fac.employeeId || facultyCodeOf(fac);
      return `• ${bits.join(" — ")}${emp ? ` (${emp})` : ""}`;
    }
    const name = String(chunk.title || urlName(chunk.url) || "Faculty member").replace(/— Faculty Profile/g, "").trim();
    return `• **${name}**`;
  });
  const sources = [];
  for (const { chunk, fac } of hits) {
    const url = (fac && fac.profileUrl) || chunk.url;
    if (url && !sources.some((s) => s.url === url)) {
      sources.push({ id: "", url, title: fac ? `${fac.name} — faculty profile` : chunk.title || url, section: "", summary: "" });
    }
    if (fac && fac.sourceUrl && sources.length < 3 && !sources.some((s) => s.url === fac.sourceUrl)) {
      sources.push({ id: fac.sourceId || "", url: fac.sourceUrl, title: `Faculty — ${deptLabel(fac.department)}`, section: "", summary: "" });
    }
    if (sources.length >= 3) break;
  }
  const c = defaultContact((core && core.entities) || {});
  const reply =
    `Faculty whose official profiles list ${titleCase(subjectLabel)} related interests: \n${lines.join("\n")}\n\n` +
    `Note: listing a subject as an area of interest is not the same as an official course allocation. I could not find an official document assigning who teaches ${titleCase(subjectLabel)} to a specific branch/batch, so please confirm the timetable/allocation with the department office (${c.text}).`;
  const depts = [...new Set(hits.map((h) => h.fac && h.fac.department).filter(Boolean))];
  return {
    type: "faculty-by-subject",
    confidence: 0.8,
    reply,
    sources,
    facts: { departments: depts, subject: subjectLabel },
  };
}

function urlName(u) {
  const m = String(u || "").match(/\/([A-Za-z0-9]+)\.pdf$/i);
  return m ? m[1] : "";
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
  return S.list(out.slice(0, limit), { kind: "new-topic", targetCategory: "general" }, limit);
}

function clarifyFor(nq, results) {
  const intents = new Set(nq.intents || []);
  const concepts = new Set(nq.concepts || []);
  const branchButtons = ["CSE", "ECE", "EEE", "Mechanical", "Civil", "IT", "CSM (AI & ML)", "CSD (Data Science)", "CSC (Cyber Security)"];
  const asksSyllabus = intents.has("syllabus") || /\b(syllabus|curriculum|regulation|ar-?\d\d|subjects)\b/i.test(nq.text);
  const asksFaculty = concepts.has("faculty") || intents.has("faculty");
  const asksFees = concepts.has("fees");
  if ((asksSyllabus || asksFaculty) && !(nq.branches || []).length) {
    return S.clarify({
      question: asksSyllabus
        ? "Which branch and regulation do you need? (e.g., CSE, CSD, CSC, ECE — AR25/AR23)"
        : "Which department's faculty list do you need?",
      buttons: branchButtons.map((b) => ({ label: b, value: b })),
      intentId: asksSyllabus ? "syllabus" : "faculty",
      context: asksSyllabus ? "syllabus" : "faculty",
      targetCategory: asksSyllabus ? "syllabus" : "faculty",
    }, { intentId: asksSyllabus ? "syllabus" : "faculty", context: asksSyllabus ? "syllabus" : "faculty" });
  }
  if (asksFees && !/\b(b\.?\s*tech|m\.?\s*tech|mba|mca|bba|bca|diploma|hostel|transport)\b/i.test(nq.text)) {
    return S.clarify({
      question: "Which programme's fee do you want to see?",
      buttons: ["B.Tech", "M.Tech", "MBA", "MCA", "BBA", "BCA", "Diploma", "Hostel", "Transport"].map((b) => ({ label: b, value: b })),
      intentId: "fees",
      context: "fees",
      targetCategory: "fees",
    }, { intentId: "fees", context: "fees", targetCategory: "fees" });
  }
  if (intents.has("examinations") && !(nq.branches || []).length && /\b(timetable|exam schedule|exam dates)\b/i.test(nq.text)) {
    return S.clarify({
      question: "Which branch and year/semester do you need the exam schedule for?",
      buttons: branchButtons.slice(0, 6).map((b) => ({ label: b, value: b })),
      intentId: "examinations",
      context: "exam timetable",
      targetCategory: "examinations",
    }, { intentId: "examinations", context: "exam timetable" });
  }
  return null;
}

function stats() {
  const core = CORE;
  const ent = core && core.entities ? core.entities : {};
  return {
    loaded: Boolean(core),
    error: LOAD_ERROR,
    cards: core ? core.cards.length : 0,
    sitemapChars: core ? core.sitemap.length : 0,
    faculty: ent.faculty ? ent.faculty.length : 0,
    programmes: ent.programs ? ent.programs.length : 0,
    departments: ent.departments ? ent.departments.length : 0,
    leadership: ent.leadership ? ent.leadership.length : 0,
    contacts: ent.contacts ? ent.contacts.length : 0,
    research: Boolean(ent.research && ent.research.unitName),
    source: core ? core.source || null : null,
    dbDown: SNAPSHOT_FAILED.size > 0,
    snapshotFailures: [...SNAPSHOT_FAILED],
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
  facultyBySubject,
  buildContext,
  suggestionsFrom,
  clarifyFor,
  defaultContact,
  deptLabel,
  splitJoinedVocab,
  facultyCandidates,
  scoreNameVariant,
  nameParts,
  queryNameTokens,
  hodForDepartment,
  officialHodFor,
  normalizedProgrammes,
  requestedProgrammeCode,
  findContactForRole,
  stats,
  getSitemap: () => (CORE ? CORE.sitemap : ""),
  getCore: () => CORE,
};
