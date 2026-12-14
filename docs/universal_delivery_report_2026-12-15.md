# AITAM Universal Assistant — Delivery Report (2026-12-15)

Production: https://aitam-chatbot.vercel.app (Vercel, CLI-deployed; GitHub
`sashi299/aitam-chatbot` HEAD `df2f741` + this report commit). Netlify
(https://aitam-chatbot-tekkali.netlify.app) remains a fallback host;
production deploys there are paused on operational credits until the Dec 22
reset.

## Phase 1 — Website ingestion (existing crawl, verified inventory)

From `docs/coverage_report.json` / `data/kb/MANIFEST.json` (built 2026-12-14):

- Sitemap URLs: 431; HTML pages in crawl: 357 (354 indexed + 1 thin + 2 deduped);
  failed HTML fetches: 42.
- KB cards: 2,355 (355 web + 2,000 PDF); PDF chunks: 619.
- PDF catalog URLs: 1,865; downloaded/indexed: 519 (277 via OCR);
  catalog-only (metadata indexed, body not downloaded): 1,481;
  failed PDFs: 34. Total crawl failures: 76 (42 HTML + 34 PDF).
- Entities: faculty 336, programmes 36, departments 14, leadership 51,
  contacts 52.
- All 20 syllabus documents from the web catalog were downloaded and
  body-indexed (see `docs/catalog_pdf_report.md`); the 1,481 catalog-only
  PDFs are mostly circulars/notifications whose metadata is indexed.

## Phase 2 — Universal academic knowledge

Catalogue (`data/catalogue.json`, daily `ingest-qp` sync): 1,667 papers,
46 archives, 2,874 page images, 0 ingestion failures.

- Programmes: B.Tech 1,519 · MBA 58 · M.Tech 46 · MCA 23 · BCA 11 · BBA 10.
- Regulations: AR13 169 · AR16 177 · AR18 234 · AR19 3 · AR20 589 ·
  AR22 94 · AR23 329 · AR24 23 · AR25 49.
- Academic years 2013-14 → 2026-27; student years I–IV; semesters I–II.

Syllabus answering is data-driven: missing dimensions are clarified one at a
time (branch → year/semester → regulation, options counted from the
catalogue, newest regulation first). With branch+year/semester+regulation,
the answer grounds in the matching syllabus document's course-structure
chunk (direct scan of branch/regulation-titled docs in `docs.json`), lists
subjects with course codes, and cites that exact document. AR25 branch
syllabi (CSE/CSD/CSC/ECE/…) ground precisely. Known limit: some older
regulation docs (e.g. AR20 CSE) are not branch-titled in the chunk index, so
older-regulation syllabus answers fall back to the regulations book and may
be less precise — the official document link is still shared and no subjects
are invented.

## Phase 3 — Universal question-paper engine (no subject hardcoding)

- Intent: explicit paper phrases, any bare "paper(s)" (except
  research/presentation senses), and shorthand searches with no "paper" word
  ("2024 DBMS CSE 2-1", subject codes) are all treated as paper requests.
- Filters extracted in any order: subject, subject code, branch, programme,
  academic year, regulation, student year, semester, regular/supplementary,
  mid. Tanglish fillers (kavali, chupinchu, inka, naku, vaddu, …) are stripped
  from the residual subject so follow-ups don't become bogus subjects.
- Broad requests with no subject/branch/year-semester ask exactly ONE
  question ("Which branch are you studying?") with buttons counted from the
  actual catalogue constrained by already-supplied filters.
- Follow-ups inherit the previous search ("Inka 2023 vi chupinchu" after a
  DBMS CSE 2-1 search keeps subject/branch/semester, changes only the year).
- Exact vs alternative is explicit: cards carry Exact/Alternative badges and
  the answer context instructs the model to say the exact paper is not
  indexed when exact=0, never presenting alternatives as the requested year.
- "What is the subject code for X?" is answered deterministically from
  catalogue code groups (branch/regulation aware), even without the LLM.

## Phase 4 — Real paper images and PDFs

Every indexed paper (1,667/1,667) has a real PDF and page images on GitHub
Pages (`aitam-qp-data`); page-image and PDF URLs belong to the same record
(unit-tested). Widget paper cards show subject/code, branch, year-sem,
regulation, academic year, exam type, first-page thumbnail, a full-size
page viewer (per-page navigation, counter, Open PDF), and the original PDF.
Verified live: MFCS card → viewer loaded the real 25BCA1006 paper page
(`docs/screenshots/universal-desktop-paper-viewer.png`).

## Phases 5–7 — General assistant, language, sources

Entity-first answers (principal/HOD cross-checked live during this work),
BM25 + local hashed embeddings (not a neural embedding model — stated
honestly), gated PDF chunks (max 2/PDF), fee/placement/hostel honesty rules
from the earlier overhaul, Tanglish/Telugu/typo normalization, and
syllabus answers now cite only the exact branch/regulation document used
(no more unrelated ME/IT source chips).

## Phase 8 — Frontend (incl. a real CORS bug found and fixed)

- New: paper cards, image viewer, quick-reply clarification buttons,
  local "Page 2 open chey" / "PDF download ivvu" actions on shown papers.
- **Bug found by genuine browser screenshots:** the Vercel origin
  (`aitam-chatbot.vercel.app`) was missing from the CORS allowlist, so the
  real browser widget got 403 on every question (API-only tests without an
  Origin header had missed this). Fixed in chat/feedback/qp-search
  handlers: production origin + `aitam-chatbot*.vercel.app` previews;
  unknown origins still 403 (verified locally).

## Phase 9 — Testing (actual results)

- `npm test`: **15/15 pass** (existing catalogue/subject-gate tests + new
  universal-intent, shorthand, clarification, and follow-up tests).
- Catalogue-derived universal probe (`scripts/universal_probe.js`,
  deterministic, no LLM): **78/78** — per-branch English/Tanglish/shorthand
  paper searches and subject-code lookups (14 branches each), broad-query
  clarification (8 academic years), syllabus grounding (14 combos).
  One shorthand failure found and fixed during development (IT branch token
  leaking into the subject residual), then re-run to 78/78.
- Live Vercel API spot checks: broad-query clarification, Maths paper
  (exact, pages attached), subject-code direct answer, syllabus regulation
  clarification → AR25 answer listing I-year subjects with codes,
  multi-turn "Inka 2023 vi chupinchu" (alternatives), branch follow-up
  after clarification, principal entity — all behaved as designed.
- Genuine browser screenshots (`scripts/universal_shots_py.py`, live
  production, **ok=true**, 0 page errors):
  `universal-desktop-paper-cards.png`, `universal-desktop-paper-viewer.png`,
  `universal-mobile-clarify.png`, `universal-mobile-papers-after-clarify.png`,
  `universal-mobile-syllabus-clarify.png`,
  `universal-mobile-syllabus-answer.png` — desktop 1280px and 360px mobile,
  no horizontal overflow.
- Frozen independent eval (pre-existing, not re-run this round):
  142/166 automated (85.5%), 155/166 (93.4%) human-adjusted fully correct;
  known real failures ind-045/ind-133/ind-134. The card-derived generated
  eval (100%) remains a regression gate only, never used as trust evidence.

## Database migration status (Vercel Postgres path) — pending user step

`scripts/migrate_db.js` is ready and dry-run-validated (46 archives,
1,667 papers, 2,874 pages → Postgres schema
`supabase/migrations/0001_aitam_qp_schema.sql`; idempotent truncate+bulk
insert; assets stay on GitHub Pages). It was **not** executed because no
`DATABASE_URL` exists in the local `.env` yet (only GEMINI_* names present).
Production currently runs the verified static-catalogue path on Vercel.
To finish: paste the Neon pooled connection string as `DATABASE_URL=` in
`C:\Users\hp\Downloads\aitam-chatbot\aitam-chatbot\.env` (never in chat),
then the migration + Vercel env var + redeploy can run in one pass. The
existing Neon project (`my-neon-project`, Singapore, suspended compute)
will wake on the first direct connection; tables were never applied there.

## Remaining gaps (honest)

1. 1,481 catalog-only PDFs are metadata-indexed only (bodies not downloaded).
2. 76 crawl failures (42 HTML + 34 PDF) — pages/PDFs unreachable at crawl time.
3. Older-regulation (pre-AR25) syllabus docs are not all branch-titled in the
   chunk index; grounding there is coarser (document link always shared).
4. Vercel GitHub auto-deploy is not connected (Vercel GitHub App install
   needs a repo-admin click); production deploys are CLI-driven.
5. Postgres path inactive until the `DATABASE_URL` paste above.

## Files changed this round

`netlify/functions/chat.js` (QP/syllabus/subject-code wiring, CORS),
`netlify/functions/lib/qp-search.js` (universal intent/shorthand/
clarification/follow-ups, honesty note), `netlify/functions/lib/static-catalogue.js`
(maths synonym), `netlify/functions/feedback.js` + `qp-search.js` (CORS),
`public/widget.js` (paper cards/viewer/local actions/CSS),
`tests/node/qp_search.test.js` (4 new tests), `scripts/universal_probe.js`,
`scripts/universal_shots_py.py`, screenshots/reports under
`docs/screenshots/` and `reports/`.
