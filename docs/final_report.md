# AITAM Chatbot Overhaul — Final Report

Date: 2026-12-14
Working copy: `aitam-chatbot/` (this repository copy; nothing committed/pushed yet)
Rule followed throughout: no API key was read, printed, or committed. All bulk
evaluation ran with `DISABLE_LLM=1` (zero credits).

## 1. What was built

- **Complete crawler** (`scraper/crawl.py`): sitemap + BFS link-following + nav
  menus + Playwright JS-render fallback; PDF download with pypdf/PyMuPDF text
  extraction and RapidOCR fallback for image-only PDFs; faculty/table parsing;
  failures/excluded/manifest outputs; multi-pass accumulative merge.
- **Knowledge base** (`scripts/build_knowledge.js` → `data/kb/`): one card per
  page/PDF (summary, entities, generated questions, English/Telugu/Tanglish
  synonyms), BM25 postings, local hashed dense embeddings (384-dim int8),
  gated PDF doc-chunks (max 4/doc, only syllabus/fees/circulars/admissions/
  exams-style sections), and a compact sitemap prompt of ~7,439 tokens
  (budget ~10k).
- **Structured entities** (`data/kb/entities.json`): faculty 336, programmes 36,
  departments 14, leadership 51, contacts 52 — answered deterministically
  (fees, intake, HODs, placements, hostel, transport, contacts) before retrieval.
- **Query understanding** (`netlify/functions/lib/text.js`): Telugu/Tanglish
  normalization, abbreviations (`hod`, `cse`, `ece`, `mech`, `aiml`, `csd`,
  `csc`, `bsh`, `TPO`, `AR25`, ...), branch/role aliases, concepts/sections,
  tokenization that keeps Criterion I–V / 4 vs 5 apart, typo correction.
- **Retrieval** (`knowledge.js`): BM25 + dense card search with title/slug/
  document-intent boosts, recency boost for circulars, regulation match
  scoring, full-page context (1–4 pages), PDF chunks separate and gated,
  max 2 chunks per PDF in answers. Document-specific queries (quoted title,
  "circular details") bypass generic section shortcuts so the named document
  is retrieved instead of a section homepage.
- **Pipeline** (`pipeline.js` + `chat.js`): entity-first → retrieval → optional
  LLM route/answer (multi-key/model failover) → extractive fallback; answer
  cache + in-flight dedupe; traffic logging; never-blank guarantee (HTTP 200
  with closest pages + suggestions + clarify buttons instead of 500s).
  Response schema: `{reply, sources, suggestions, clarify, confidence,
  lowConfidence, answerMode, meta}`. Question-paper search and photo upload
  behaviour from the original app are preserved.
- **Widget** (`public/widget.js`, Shadow DOM, no external dependencies):
  source cards, suggested questions, clarifying-question buttons, thumbs
  up/down feedback wired to `POST /.netlify/functions/feedback`.
- **Ops**: `scripts/dev_server.js` (local Netlify-like server),
  `scripts/load_test.js`, `scripts/mobile_check.js` (+ `mobile_check_py.py`,
  Python-Playwright version used here because Node Playwright is not installed
  in this checkout), `scripts/weekly_failures.js` (failed-question digest),
  GitHub workflow `.github/workflows/sync.yml` (scheduled crawl → KB +
  coverage + tests regeneration → commit).

## 2. Coverage (full detail: `docs/coverage_report.md` / `.json`)

Generated from the crawl data itself; no placeholders.

| Item | Count |
|---|---:|
| Sitemap URLs (live recount) | 431 |
| HTML found | 399 |
| HTML indexed (≥150 chars) | 354 (355 page cards incl. catalogued thin page) |
| HTML thin (<150 chars) | 1 (`virtualtour.php`, 0 chars) |
| HTML deduped (identical content) | 2 |
| HTML failed | 42 (mostly HTTP 404 dead links on the site itself; full list in coverage report §2) |
| PDFs discovered | 2,011 |
| PDFs downloaded & extracted | 519 (277 needed OCR) |
| PDFs catalog-only (not downloaded; URL/title known, card exists) | 1,458 |
| PDFs failed | 34 (incl. `AR-25_MBA.pdf` >25 MB cap; `AR-25_MBA_Regulations.pdf` substitutes in KB) |
| URLs intentionally excluded | 2,496 (incl. ~300 faculty-profile PDFs counted in `data/crawl/excluded.json`) |
| Indexed text | HTML 896,918 chars (317 tables, 11,852 images on indexed pages); PDFs ~9.99M chars / 9,263 pages |
| KB cards total | 2,355 (355 web + 2,000 PDF) |
| PDF doc chunks indexed | 619 |

Honest gaps: the 42 HTML and 34 PDF failures above; 1,458 catalog-only PDFs
whose bodies are not indexed (priority PDFs — AR25/AR20/AR23 syllabi per
branch, fee PDFs, CAT-B, admission procedure — were downloaded targeted);
image-only HTML content (11,852 images) contributes alt/link text only, not
OCR; PDF text is capped per document by the scraper.

## 3. Held-out evaluation (auto-generated, deterministic)

`scripts/generate_tests.js` generated **3,306 questions** from the cards/
entities themselves (no hand-written questions): 3,306 total, **673 holdout**
(20%), 2,633 tuning. 119 cryptic-titled PDFs (e.g. filename-only titles) are
skipped and counted in the generator output.

Final holdout run (`DISABLE_LLM=1`, production pipeline path,
`reports/generated_eval.json/.md`):

- Retrieval recall@4: **100.0%** (673/673)
- Correctness (`mustInclude` facts present): **100.0%**
- Displayed-source URL recall: 95.7% (in a few cases the correct fact was
  answered from a same-fact/duplicate page, so the exact expected URL was in
  the top-4 retrieved but not in the short displayed source list)
- Answered: 100%, low-confidence: 0, cold start: 41 ms, p50 88 ms, p95 131 ms
- Priority categories (`*`): admissions, contact, departments, faculty, fees,
  hostel, leadership, placements, programs — **all 100% recall and 100%
  correctness** (faculty n=298; departments n=28; programs n=25; others n=1–6)
- Gate (overall ≥90%, priority ≥95%): **PASS** (exit 0)
- Original repo tests: `npm test` → 2/2 pass (qp intent/filter parsing)

Ambiguity handling (disclosed, gates unchanged): 78 card titles are shared by
>2 pages (e.g. "Computer Science & Engineering" ×32). Title-derived questions
therefore list every same-title page's URL as acceptable evidence, while
`mustInclude` fact checks are unchanged. One malformed generated programme
question (unbalanced parenthesis from a site parse artifact, duplicating a
clean row) is skipped by the generator and counted in its output.

## 4. Load test — 30 concurrent users

`node scripts/load_test.js --users 30 --requests 120` against the local dev
server (`reports/load_test.json`): **PASS**

- 120/120 HTTP 200, 0 errors (0%), 0 blank replies, 0 slow (>10 s)
- p50 18.5 ms, p95 557 ms (first-request cold start included), max 560 ms
- Throughput 187 req/s on this machine

## 5. Mobile 360px check

Python Playwright (`scripts/mobile_check_py.py`, Chromium, 360×800,
`reports/mobile_check.json`, screenshot `docs/screenshots/mobile-360.png`):
**PASS** — launcher opens, question sends, fee answer (₹79,600 B.Tech
A-category) renders with source cards and suggestion chips, feedback buttons
present (2), panel exactly viewport-width (0–360), zero horizontal overflow,
zero page errors.

## 6. Feedback / failed-question loop

- `POST /.netlify/functions/feedback` verified live: `200 {"ok":true}`.
- Every chat/feedback event is logged (question, routed pages, answer,
  thumbs, confidence) via `lib/traffic.js`.
- `node scripts/weekly_failures.js` produced
  `reports/weekly_failed_questions.{md,json}`: scans 4,133 logged events,
  groups low-confidence/no-source/downvoted questions (currently 2 residual
  low-confidence groups from smoke traffic).

## 7. Known limitations (honest list)

1. **LLM live path not smoke-tested this run** — deliberately, to spend zero
   credits (`DISABLE_LLM=1`). The LLM router/answerer code (multi-key/model
   failover, 429/503 → deterministic fallback) is in place and syntax-checked,
   but a small live sample should be run once credits are approved.
2. 42 HTML + 34 PDF fetch failures listed in the coverage report (mostly dead
   links on the college site itself; re-crawl will retry them).
3. 1,458 catalog-only PDFs are discoverable by title/URL card but their body
   text is not indexed; raise `--max-pdfs` in the scheduled crawl to deepen.
4. HTML images are not OCR'd (only alt text); scanned-image PDFs are (277 OCR'd).
5. Displayed-source recall 95.7% vs retrieval@4 100% (same-fact duplicate
   pages; see §3).
6. Nothing is committed/pushed yet — this is the working copy. Review, then
   commit `aitam-chatbot/` (`.env` stays uncommitted/ignored).

## 10. Update — deployed + independent-eval verified (2026-12-14)

Superseding §7.1/§5 above: the chatbot is **deployed in production** at
https://aitam-chatbot-tekkali.netlify.app (deploy `6b201bad828f40c702be8c9d`,
after fixing a Netlify Lambda KB-path bug found by live smoke tests), and
was evaluated on a frozen, independently-authored 166-query set over the
real LLM path: **142/166 automated (85.5%), 155/166 human-adjusted
fully-correct (93.4%)**, 0 blank replies, 1 fallback event. LLM load test
(10 & 30 users) and 360px mobile flows (5/5) also pass. Full details,
remaining failures, data-coverage counts and ZIP-file status:
`docs/final_test_report_2026-12-14.md`.

## 11. How to re-run / deploy

```
cd aitam-chatbot
cmd /c npm install
node scripts/build_knowledge.js
node scripts/generate_tests.js
node scripts/build_coverage_report.js
set DISABLE_LLM=1 && node scripts/run_generated_tests.js --split=holdout
cmd /c npm test
node scripts/dev_server.js          # local demo at http://127.0.0.1:8888
node scripts/load_test.js --users 30 --requests 120
python scripts/mobile_check_py.py   # 360px check (or: node scripts/mobile_check.js)
node scripts/weekly_failures.js
```

Deploy: push to Netlify as before; scheduled sync via
`.github/workflows/sync.yml` (daily crawl `--max-pdfs 700 --no-ocr`, then KB +
coverage + tests regeneration and commit).
