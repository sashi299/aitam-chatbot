# AITAM Chatbot — Final Report (phased overhaul)

Production: https://aitam-chatbot.vercel.app/ (Vercel, `api/*.js` bridges to Netlify handlers).
Knowledge source: public crawl of `adityatekkali.edu.in` + `exams.adityatekkali.edu.in`.
Method note: "training" = deterministic crawl/KB indexing (BM25 + local hashed embeddings +
structured entity answers). The LLM is used only for presentation/routing over retrieved
facts; structured facts are answered first and every LLM reply is grounding-validated.

---

## Phase 0 — Baseline (measured before changes)

Artifact: `reports/baseline_audit.md` / `.json` (script `scripts/baseline_audit.js`).

| Metric | Value |
|---|---|
| Crawl pages (unique URLs) | 357 |
| PDF records with text / total records | 816 / 817 |
| All discovered PDF URLs | 2,284 |
| Catalog-only PDFs (metadata only, no text) | 1,446 |
| Faculty-profile PDFs discovered / with text | 300 / 289 |
| Crawl failures (classified) | 88 (not-found 64, timeout 9, connection 7, forbidden 3, dns 2, too-large 2, other 1) |
| Excluded (non-PDF) URLs | 2,496 (814 non-PDF file links: .doc 328, .jpg 152, .docx 124, .zip 69, .rar 45, .xls 27, .xlsx 7, .jpeg 3, .png 1, .pptx 1) |
| Local traffic events scanned | 7,550 (80 direct-miss events, 30 unique questions) |
| Handler baseline (49 scenarios, LLM off) | 0 blank, 4 no-data, 6 clarify, 49 sourced, 10 with papers |

Confirmed Phase-0 failures (all addressed in Phases 1–4, re-verified in Phase 5/6):
Telugu-script name returned no-data; follow-up "subjects" repeated the profile;
follow-up "papers" returned the profile instead of asking for the missing slot;
compound DBMS teacher+paper question degraded to a name clarification;
one-word "faculty"/"hod"/"dbms" returned weak extractive snippets.

## Phase 1 — Complete ingestion (streaming, OCR, archives, all file types)

Implementation:
- `scraper/crawl.py`: streamed-to-disk large PDFs (250 MB cap, SHA-256), per-page
  extraction with table detection, OCR only for text-poor pages (`OCR_MAX_PAGES=240`,
  Tesseract tel+eng preferred, RapidOCR fallback), metadata inference
  (department/regulation/programme/semester/year/date/hash/source-parent).
- `scraper/file_ingest.py`: safe generic files — DOCX/XLSX/PPTX/CSV/TXT parsing,
  legacy Office readable-string extraction with junk filter, image OCR, in-memory
  ZIP/RAR/7Z recursion with traversal/symlink/size/ratio/depth caps, nested archives,
  parent-archive provenance for every extracted child.
- `scripts/ingest_all_files.py`: resumable/checkpointed driver (atomic JSON writes
  every 100 completions) covering catalog-only PDFs, retryable failures, every linked
  faculty profile PDF, and excluded supported files/images.
- KB builder merges `data/crawl/files.json` (hash, sourceParent, archivePath, metadata,
  tables, skip reasons) and emits `data/kb/file_catalog.json`.
- Coverage: `docs/coverage_report.md` §3b lists every non-indexed file with exact reason.

Numbers: **TBD after run completes** (`reports/ingest_phase1_summary.json` + MANIFEST).

Known ingestion limits (recorded, not hidden):
- Tesseract binary/tel data absent locally → RapidOCR used; Telugu OCR quality is
  lower than English (see coverage report).
- RAR extraction depends on `unrar`/`7z` availability; unextractable archives are
  recorded with exact reason in `docs/coverage_report.md`.
- 4 smoke-era legacy `.doc` records with binary junk were dropped by
  `scripts/cleanup_legacy_docs.py` and re-extracted with the junk filter.

## Phase 2 — Linked knowledge model

Built at KB build time (`scripts/build_knowledge.js` → `data/kb/entities.json`):
faculty (name variants/aliases, designation, department, qualification, joining date,
email, profile PDF, profile areas of interest/research), departments (HOD, intake,
source), programmes, regulations (derived from document metadata with counts + source
URLs), contacts/leadership, fees, hostel, transport, placements, accreditation.
Links are recorded only where a source states them, each with provenance; unknown
links (e.g. teacher→subject allocation, which the site does not publish) stay unknown
and are answered as such. Implausible scraped "names" (table-header blobs such as
"of Refereed Journal …") are rejected at build time and at runtime; initial-heavy real
names are kept (multi-letter-token rule, digit ID tokens excluded).

## Phase 3 — Understanding/planner + retrieval

- Telugu script is transliterated generically to Latin in normalization
  (`కిరణ్ కుమార్` → `kiran kumar`), so script names resolve/clarify through the
  faculty resolver; phrase substitutions are whole-token (names uncorrupted);
  Tanglish and mixed input keep working; replies match the user's language.
- Bare follow-ups after a resolved person: "subjects" lists the profile's sourced
  areas of interest and explicitly states the site publishes no teacher-wise
  subjects-taught allocation (interest ≠ assignment) with the office contact;
  "papers" explains papers are indexed by branch/semester/regulation (not teacher)
  and asks only the missing semester slot, with buttons + free text.
- Compound questions ("who teaches DBMS in CSE 3-2 and where is last year's paper")
  resolve faculty-by-subject first; the paper half is appended from verified results.
- One-word intents answered deterministically: "faculty" (per-department counts),
  "hod" (HOD list with emails), "dbms" (subject overview + next-step chips),
  "silver jubilee" (sourced homepage notices).
- Topical questions are never hijacked by the person matcher ("B.Tech fees at AITAM"
  previously returned a faculty clarification).
- Syllabus branch+semester without regulation answers with the newest regulation's
  list and states the assumption (previously blocked on a regulation question).
- True misses (after every index is searched) say what was searched, show closest
  pages, give 3 next questions + the official contact, and log to a knowledge-gap
  queue (`kind: "knowledge-gap"` in traffic) — never unrelated chips.

## Phase 4 — Grounded answer validation

Every LLM-produced reply is validated before sending (`validateGroundedReply`):
every URL must be a retrieved source or appear verbatim in the retrieved context;
every code-shaped token (employee IDs, digit-led subject codes like 18CST204,
AR## regulations) must appear in the context. Violations discard the LLM text and
fall back to the deterministic/extractive grounded answer. Contradictions, where the
site disagrees with itself, are cited from both sources by the structured layer.
Cards/chips carry source links; only public college information is published.

Unit-tested in `tests/node/grounding.test.js` (fake URL/code rejection, allowed-set
pass, Telugu transliteration).

## Phase 5 — Acceptance testing (deterministic, LLM off)

Harness: `scripts/acceptance_probe.js` → `reports/acceptance_probe.json`
(baseline pre-rebuild copy: `reports/acceptance_probe_baseline.json`).

| Section | Baseline (pre-rebuild) | After Phase 1 rebuild |
|---|---|---|
| A exact acceptance (4 name forms + subjects/papers follow-ups) | 6/6 | TBD |
| B one-word set | 10/10 | TBD |
| C 30 sampled faculty | 30/30 (+summary 1/1) | TBD |
| D Telugu/Tanglish | 10/10 | TBD |
| E complex multi-part | 4/4 | TBD |
| **Total** | **61/61** | **TBD** |

Regression suites: `npm test` 31/31; `scripts/universal_probe.js` 78/78;
`scripts/faculty_probe.js` 1125/1141 — all 16 remaining failures are 4 junk-name
records (table-header blobs) that the rebuilt KB drops; every real person passes
fullname/employee-ID/initials/joined modes. Frozen independent eval untouched
(SHA256 `5e898c79…`).

## Phase 6 — Live final testing (production, real LLM ON)

Harness: `scripts/live_probe.js` → `reports/live_probe.json`;
`scripts/secret_scan.js`; Playwright shots in `docs/screenshots/`.

Round 1+2 (runtime fixes deployed before the Phase-1 rebuild):
- Acceptance flows live: person/subjects/papers/Telugu-name all correct; 0 blanks.
- One-word set correct; compound question correct; topical hijack and syllabus
  assumption fixes verified live.
- Latency: deterministic paths 0.3–1.9 s; LLM syllabus/paper calls 3.5–8.3 s
  (single-run p95 7.3 s — above the 6 s gate on LLM-heavy queries; see remaining).
- Links handed out: 31/33 open; 2 external profile links HEAD-blocked by their
  sites (scopus.com 403, vidwan.inflibnet.ac.in 405) — real site URLs, not fabricated.
- Client bundle secret scan: 0 suspicious hits.

Final numbers (after rebuild + redeploy): **TBD** — acceptance set, 150 messy queries,
40 Telugu/Tanglish, load 10/30 users, 429/503 fallback, mobile 360px, screenshots.

## Remaining failures / honest limitations

1. **LLM latency**: syllabus/paper LLM answers can exceed 6 s (observed 7.3 s p95
   single-run). Deterministic paths are <2 s. Mitigation in place: grounded
   deterministic fallbacks on any LLM error; 429/503 never surface as errors.
2. **AR23 syllabus tables (pre-rebuild KB)**: zero AR23 CSE chunks existed before
   Phase 1 ingestion; the bot pointed to the official document instead of listing —
   expected to improve after rebuild (retest in Phase 6 final).
3. **Deterministic syllabus list extraction** misses some AR20/AR23 table formats
   when the LLM is unavailable (extractive fallback may be weak). Bot bug, tracked.
4. **Telugu OCR quality**: RapidOCR fallback (no Tesseract tel data locally) —
   Telugu-heavy scanned PDFs may have character errors; English text is reliable.
5. **RAR archives** without `unrar`/`7z` are inventoried with reason, not extracted.
6. **External profile links** (Scopus/Vidwan) block automated HEAD checks (403/405)
   though the URLs are genuine site-published links.
7. **Postgres migration** (question-paper catalogue) still needs the owner's local
   `DATABASE_URL`; until then the static catalogue fallback (1,667 papers) serves.
8. Teacher→subject *allocation* is not published on the website; the bot says so
   explicitly instead of inferring it (by requirement).
