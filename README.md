# AITAM College Chatbot

RAG chatbot for the AITAM (Aditya Institute of Technology and Management, Tekkali) website (`https://adityatekkali.edu.in` and `https://exams.adityatekkali.edu.in`). Any student can ask in simple English, Telugu, Tanglish, abbreviations, typos, or short follow-ups ("show page 2", "download PDF") and get source-grounded answers from the indexed official site: faculty profiles/PDFs, programmes, syllabi/regulations, question papers (with page images and original PDFs), fees, admissions, hostel, transport, placements, notices, leadership and contacts.

## Production

| Item | Value |
|---|---|
| Production (Vercel, primary) | `https://aitam-chatbot.vercel.app` |
| Rollback (Netlify) | `https://aitam-chatbot-tekkali.netlify.app` (deploys paused on credits until 2026-12-22) |
| Question-paper assets | `https://sashi299.github.io/aitam-qp-data/` (GitHub Pages, repo `sashi299/aitam-qp-data`) |
| Source repo | `github.com/sashi299/aitam-chatbot` (`main`) |

Deploys are CLI-driven through the Vercel project linked in `.vercel/` (GitHub auto-deploy is not connected — the Vercel GitHub App lacks repo permission):

```bash
npx.cmd -y vercel@latest deploy          # preview (note: previews sit behind Vercel deployment protection)
npx.cmd -y vercel@latest deploy --prod   # production
```

`api/*.js` are thin bridges to the untouched Netlify handlers in `netlify/functions/`. `vercel.json` bundles `data/kb/**` + `data/catalogue.json` into the chat/QP/feedback/admin functions. CORS is restrictive on every endpoint (allowlist of production/preview origins, foreign origins rejected with 403). Never commit secrets; env vars are referenced by name only (see `.env.example`).

## How it works

```
scraper/crawl.py                  recursive crawl: sitemap + HTML + PDFs (faculty profiles in their
                                  own budget), RapidOCR fallback for scanned PDFs
                                  -> data/crawl/{pages,pdfs,failures,excluded,manifest}.json (gitignored)
scripts/ingest_faculty_profiles.py
                                  targeted idempotent ingestion of every faculty profile PDF
scripts/build_knowledge.js        builds the KB: cards, BM25 index, page-aware chunks, entities
                                  (332 faculty, programmes, departments, leadership, contacts),
                                  source manifest -> data/kb/{cards,index,docs,entities}.json
worker/                           question-paper ingestion/catalogue builder (ZIP/RAR archives -> Pages assets)
netlify/functions/chat.js         request handler: QP/syllabus intercepts, clarifications, fallbacks
netlify/functions/lib/knowledge.js
                                  KB loading, BM25 + hashed-embedding retrieval, entity answers,
                                  generic faculty resolver (aliases/initials/joined tokens/typos/employee IDs)
netlify/functions/lib/pipeline.js answer pipeline (entity -> retrieval -> optional LLM phrasing)
netlify/functions/lib/qp-search.js
                                  paper filter extraction, follow-up context, clarification building
public/widget.js                  embeddable widget: paper cards, page-image viewer (Prev/Next),
                                  Open PDF, clarification buttons, Telugu/Tanglish aware
public/index.html                 demo page
data/catalogue.json               static QP catalogue (1,667 papers / 46 archives / 2,874 pages)
```

Answer order: exact structured records first (faculty, HOD, fees, eligibility, programmes/intake, faculty-by-subject), then question-paper and syllabus intercepts in `chat.js`, then retrieval with optional Gemini phrasing. Deterministic fallbacks (verbatim syllabus subject lists, unit lists, paper listings) replace weak extractive/LLM-question replies for syllabus and paper intents; LLM answers are otherwise untouched. Ambiguous people and broad paper/syllabus requests get **one** clarification with real, dynamically generated candidates (buttons carry employee IDs or `Name (DEPT)`). Gibberish returns an honest no-data/clarify with no unrelated source chips.

Question papers resolve DB → static catalogue (`data/catalogue.json`, used whenever Postgres is absent) → KB metadata. Paper cards show the real subject/code/branch/year/semester/regulation/exam type, every actual page image, full-size preview with page navigation, and the original PDF. Alternatives are honestly labelled; exact matches are never replaced by a generic portal link.

## Knowledge base status

- 2,618 cards (355 web + 2,263 PDF), 7,974 page-aware chunks (5,966 syllabus — full per-page coverage of syllabus books up to 240 pages, 1,770 faculty-profile pages).
- 332 faculty entities, 318 faculty-profile PDFs indexed (295 with extracted text), 36 programmes, 14 departments, 49 leadership, 50 contacts.
- 817 PDFs downloaded with text extraction; 1,446 catalogue-only PDFs are metadata-only (see `docs/catalog_pdf_report.md`). 88 crawl failures are recorded in the source manifest (`docs/source_manifest.json`, 5,202 entries) — nothing is silently skipped.
- QP archives: all 46 reconciled (1,667 papers). Nov-2025 2-1 (two uploads, 55+1 unique papers) and Mar-2026 supplementary (44 papers) are present and extracted; duplicate re-uploads are deduped by content SHA.

## Updating the data

```bash
# Full refresh (crawler -> KB -> coverage -> generated tests):
npm run sync:site        # python scraper/crawl.py --workers 8 ... (see package.json)

# KB only (after crawl data changes):
npm run build:knowledge  # node scripts/build_knowledge.js
npx vercel deploy --prod # or preview first: npx vercel deploy
```

Scheduled sync (`.github/workflows/sync.yml`, daily 02:30 UTC) crawls with OCR enabled and commits regenerated KB/coverage/tests. `.github/workflows/ingest-qp.yml` (daily 02:00 UTC, requires the `DATA_REPO_TOKEN` secret for `sashi299/aitam-qp-data`) refreshes the QP catalogue and assets. `.github/workflows/worker-batch.yml` is the optional DB+R2 batch worker and stays dormant until `DATABASE_URL` + R2 secrets are configured.

## Tests

```bash
npm test                          # node:test suites (resolver, QP search, widgets logic) — 23/23
node scripts/faculty_probe.js     # all-faculty resolution probe — 1141/1141
node scripts/universal_probe.js   # QP/syllabus probe — 78/78
```

Card-derived generated tests are regression evidence only. The frozen independent eval (`tests/eval_*.json`, SHA256 `5e898c79…`) was run without tuning; see `docs/final_test_report_2026-12-14.md` and `docs/universal_delivery_report_2026-12-15.md`.

## Environment variables (names only)

`GEMINI_API_KEY` (+ optional `GEMINI_API_KEY_2`, `GEMINI_MODEL`), `DATABASE_URL` (optional; enables the Postgres QP path), `ALLOWED_ORIGIN`/`ALLOWED_ORIGINS`, `RATE_LIMIT_MAX`. See `.env.example`. The owner's local `.env` must never be committed (it is gitignored).

## Database migration (pending owner credential)

`scripts/migrate_db.js` is ready (dry-run by default; `--apply` executes the schema in `supabase/migrations/0001_aitam_qp_schema.sql` and loads 46 archives / 1,667 papers / 2,874 pages). It is blocked only on the Neon Postgres connection string: paste it into the **local** `.env` as `DATABASE_URL` (never into chat or git), then:

```bash
node scripts/migrate_db.js --apply
```

After migration, set the same value as the Vercel production env var (by value-pipe, never printed), redeploy, and smoke both the DB path and the static-catalogue fallback. Until then the static catalogue is the runtime QP path and works fully.

## Known limitations

- `data/kb/docs.json` is ~58 MB (GitHub warns above 50 MB; hard limit 100 MB). Watch growth if page coverage expands further.
- AR-25 CSC syllabus is a scanned PDF; its OCR text is space-glued in places, so subject/unit retrieval for that one book is weaker than for born-digital books.
- 19 faculty profile PDFs return 404 on the official site and are recorded as failures; a few listing-page name/profile misalignments exist on the official site itself.
- 1,446 catalogue PDFs have metadata only (no body text) — question papers among them are still served from the QP catalogue.
- Preview deployments are behind Vercel deployment protection, so unauthenticated preview API smoke is not possible; preview build + static assets are verified, then the identical build is promoted by redeploying to production and smoke-testing there.

## Embed on the real college site

```html
<script src="https://aitam-chatbot.vercel.app/widget.js" data-api="https://aitam-chatbot.vercel.app/api/chat" defer></script>
```

## Rollback

Production rollback is the Netlify site (`https://aitam-chatbot-tekkali.netlify.app`); its handlers are untouched by Vercel deploys. To roll Vercel back, redeploy the previous commit (`git checkout <sha>` in a scratch clone or `vercel rollback` to the prior production deployment).
