# AITAM Chatbot — Delivery Report, Phase 2 (2026-12-15)

Continuation of the universal-assistant overhaul (`docs/universal_delivery_report_2026-12-15.md`).
All fixes below are generic (no per-person/per-query hardcoding).

## Commits (this phase)

| SHA | Summary |
|---|---|
| `15ac927` | Eligibility answers, faculty-by-subject, syllabus units + all-years, QP follow-ups, full syllabus page indexing, intake flagship fix, workflow repairs, rebuilt KB, faculty screenshots |
| `5f1ffa1` | LLM regulation-question replies replaced with grounded syllabus list; paper answers cite the papers as sources |
| `17a0ea1` | Syllabus-question guard widened ("Which academic regulation…") |
| `db0a8d4` | Syllabus-question guard broadened further (specify/choose/select phrasing) |
| (this report) | Documentation + final screenshots commit |

Previous pushed HEAD before this phase: `6bd45c3`.

## Deployments (Vercel project `aitam-chatbot`, CLI-driven)

| Deployment | Type | Notes |
|---|---|---|
| `aitam-chatbot-cnpsfdif0-…` | Preview | Build succeeded; static assets 200. Preview API is behind Vercel deployment protection (401 for unauthenticated calls), so API smoke was done on production instead. |
| `aitam-chatbot-1r6uohbdl-…` | Production | `https://aitam-chatbot.vercel.app` ready; full smoke passed (below). |
| `aitam-chatbot-j5vk1qljc-…` | Production | Paper-source fix. |
| `aitam-chatbot-n26v1z3b5-…` | Production | Guard widening 1. |
| `aitam-chatbot-8l2gxsad6-…` | Production (latest) | Guard widening 2; all-years syllabus verified live (`syllabus-direct`). |

Netlify (`aitam-chatbot-tekkali.netlify.app`) unchanged — rollback path. No DNS changes.

## What was fixed this phase

1. **Eligibility intent** (`knowledge.js` §3b, before fees): "eligible avvalante entha percentage" no longer hijacked by the fee shortcut. Answers only with published facts: AP EAPCET counselling seats are rank-based (no fixed minimum % published for that route); Category-B NRI = 50% rule from `admissions_nri.php` (labelled with its AY 2022-23 reference). Exam-attendance eligibility excluded.
2. **Faculty-by-subject** (`knowledge.js` `facultyBySubject` + pipeline hook): "professors database subject" / "DBMS faculty" list faculty whose profile *Areas of Interest / Specialization* match, explicitly without claiming a subject allocation.
3. **Syllabus all-years** (`chat.js`): "all 4 years CSE syllabus" skips year/semester and regulation clarifications; deterministic verbatim subject list (`parseCourseRows`/`buildSyllabusDirectReply`) replaces weak LLM/extractive replies — including LLM replies that merely ask "which regulation?".
4. **Subject units** (`chat.js` units intent): "DBMS units" returns UNIT-I…V topics from the detailed syllabus pages (subject heading + unit headings), stopping at the next subject's heading; falls through honestly when no unit table is indexed.
5. **QP follow-ups** (`qp-search.js`, `chat.js`, `widget.js`): digits-only residue ("show page 2" → "2") no longer treated as a subject; no clarification when papers already found; page/PDF commands matched anywhere ("inka 2nd page open chey", "next page"); bare "show page 2"/"download PDF" with no prior paper asks for a paper instead of returning an unrelated page. Paper answers cite the papers' own PDF URLs, not unrelated retrieval hits.
6. **Full syllabus indexing** (`scraper/crawl.py`, `scripts/build_knowledge.js`): root cause found — the crawler kept only the first 60 page texts and the builder only 4 arbitrary word windows per syllabus doc, so detailed unit pages (and years 3–4) were silently dropped. Caps raised coherently (crawler 240 page texts / 800k chars; builder 220 page chunks per syllabus doc, 9,000 total); 55 long PDFs re-extracted from the local raw cache (53 capped + OCR-long; AR-25 CSC full OCR now 147k chars). KB rebuilt: **7,974 chunks** (5,966 syllabus), `docs.json` 58 MB.
7. **Department intake** (`build_knowledge.js` + runtime guard): dept intake was a concatenated list of every programme's intake ("360, 240, 120, 60, 18, 12, 360"). Now the department's largest regular UG programme intake (CSE 360, CSM 240, CSD 120, CSC 60, ECE 300, IT 120, Mech 120, EEE 120, Civil 60, MCA 120); the 30-seat working-professionals rows no longer shadow main programmes. Runtime only displays single numeric intakes.
8. **Person answers**: display names strip glued trailing "AITAM"; person-answer suggestion chips are department-based instead of BM25 runner-ups.
9. **GitHub Actions audit** (`.github/workflows/`):
   - `sync.yml`: **staging bug fixed** — `data/crawl/` is gitignored, so the old `git add data/crawl/…` failed every run; now force-added (`git add -f`). OCR enabled (installs `rapidocr-onnxruntime`+`numpy`, dropped `--no-ocr` which left scanned PDFs unindexed). `--max-pdfs` 700 → 1500 (faculty profiles keep their separate 400 budget). Added 300-min timeout, `kb-sync` concurrency, cron staggered to 02:30 UTC (ingest-qp runs 02:00 — no push races), and `docs/source_manifest.json` added to the commit set.
   - `ingest-qp.yml`: audited OK (incremental SHA-256 manifest, corpus cache, 120-min timeout, concurrency). Requires the `DATA_REPO_TOKEN` secret by design.
   - `worker-batch.yml`: audited OK; intentionally dormant until `DATABASE_URL` + R2 secrets exist. Added concurrency group.

## QP archive reconciliation (46 archives, 1,667 papers, 2,874 pages)

- **2-1 Nov-2025**: present twice — `qp_698af1b05f926.zip` (55 classified papers) and a re-upload `qp_692405b20d8d2.zip` contributing 1 unique paper (20CET203 Strength of Materials). Coverage complete.
- **2-1 Supplementary Mar-2026**: present, 44 papers, extracted successfully.
- **4-1 Nov-2025** second upload and **III MBA Nov-2025** duplicate (identical SHA-256) contribute 0 unique papers — correctly deduped.
- **Feb/Mar-2024 RAR 1-1 archives**: 0 unique papers because their PDFs are byte-identical to papers already catalogued from the OLD archive (26 Feb-2024 + 17 Mar-2024 papers exist under `qp_6794a62781e7b.zip`). Content not missing.
- 0 orphan papers; every classified paper links to an archive entry; all `classificationStatus = classified`.

## Knowledge-base counts (after rebuild)

2,618 cards (355 web + 2,263 PDF) · 7,974 chunks (faculty 1,770, syllabus 5,966, circulars 208, admissions 17, examinations 8, fees 5) · 332 faculty · 318 faculty-profile docs (295 with text) · 36 programmes · 14 departments · 49 leadership · 50 contacts · 5,202 source-manifest entries · 88 crawl failures recorded · 817 PDFs with extracted text, 1,446 catalog-only metadata-only.

## Test evidence (local, this phase)

- `npm test` — **23/23 pass**.
- `scripts/faculty_probe.js` — **1141/1141** (fullname 332/332, employeeid 322/322, initials 158/158, joined 329/329).
- `scripts/universal_probe.js` — **78/78** (papers EN/Tanglish/shorthand 14/14 each, subject-code 14/14, broad-clarify 8/8, syllabus 14/14).
- Handler-level acceptance sweep (`acceptance2.js`, direct handler calls): eligibility ✓, all-4-years syllabus ✓, DBMS faculty-by-subject ✓, 2024-papers catalogue clarify + branch pick ✓, CSD 2-1 DBMS papers ✓ (alternatives honestly labelled), MFCS papers ✓ exact, multi-turn `show page 2`/`download PDF` preserve papers ✓, bare follow-ups → no-paper-context ✓, gibberish → no-data with contact source only ✓, `dr.b.kirankumar` entity 0.94 ✓, `Kiran sir` clarify with employee-ID buttons ✓, syllabus multi-turn CSE → 1-1 → regulation → AR25 ✓, DBMS units ✓.

## Production smoke (live, `https://aitam-chatbot.vercel.app`)

- `dr.b.kirankumar` → entity 0.94, sources = only `faculty/profiles/csm/A5AIML00T20.pdf` + CSM faculty page ✓
- `Kiran sir details` → clarify, 5 employee-ID candidate buttons ✓
- `MFCS papers` → 4 real papers with GitHub Pages PDF links; sources = the papers' PDFs ✓
- `DBMS units` → correct UNIT-I…V list, source `AR-25_CSE.pdf` ✓
- `eligible avvalante entha percentage` → Tanglish entity-llm answer with official sources ✓
- `all 4 years CSE syllabus` → `syllabus-direct` verbatim subject list (after guard fixes) ✓
- `xyzzy nonsense qq` → clarify, **zero sources** ✓
- `2024 old papers` → branch clarify, zero sources ✓
- Multi-turn `MFCS papers` → `show page 2` keeps 4 papers ✓
- Foreign-origin (evil.example.com) chat POST → **403**, no `Access-Control-Allow-Origin` ✓
- Home / index / widget.js → 200 ✓

## Screenshots (genuine, production widget)

Desktop: `faculty-profile-desktop.png`, `faculty-ambiguous-desktop.png`, `syllabus-all-years-desktop.png`, `question-papers-desktop.png`, `paper-viewer-desktop.png` (real MFCS page image, Page 1/2, Prev/Next), `original-pdf-desktop.png` (browser PDF viewer on the real paper PDF), `general-courses-tanglish-desktop.png`, `eligibility-tanglish-desktop.png`.
Mobile 360px: `faculty-profile-mobile360.png`, `clarify-papers-360.png` (dynamic branch buttons), `papers-after-clarify-360.png`, `syllabus-all-years-360.png` (no horizontal overflow).
Capture scripts: `scripts/shots_desktop_py.py`, `scripts/shots_mobile_pdf_py.py`, `scripts/shots_pdf_py.py`; step log: `reports/final_shots.json`.

## Known limitations / blocked items

1. **Postgres migration blocked on credentials** — local `.env` has no `DATABASE_URL`. Owner must paste the Neon pooled connection string into the local `.env` only (never chat/git), then `node scripts/migrate_db.js --apply`, set the Vercel production env by value-pipe, redeploy, and smoke DB + static fallback paths. Static catalogue serves everything until then.
2. `data/kb/docs.json` is 58 MB — GitHub warns above 50 MB (hard limit 100 MB). Monitor growth.
3. AR-25 CSC syllabus is scanned; OCR text is space-glued in places, so retrieval/units for that book are weaker. One `mandatory disclosure.pdf` (space-URL) record remains at the old 60-page cap; its `%20` twin is fully extracted.
4. 19 faculty profile PDFs 404 on the official site (recorded failures); 88 total crawl failures; 1,446 catalog-only PDFs metadata-only.
5. Preview deployments sit behind Vercel deployment protection — unauthenticated preview API smoke isn't possible from here; preview build/static verified, identical code redeployed to production and smoke-tested there instead.
6. Vercel GitHub auto-deploy still not connected (GitHub App permission) — CLI deploys used.
7. Frozen independent eval not rerun this phase (by design it must not be tuned on); generated probes above are regression evidence only.

## Rollback

Netlify rollback site unchanged. Vercel: `vercel rollback` to the previous production deployment, or redeploy any earlier commit SHA.
