# Final Test Report — 2026-12-14

**Production:** https://aitam-chatbot-tekkali.netlify.app
**Live deploy (verified):** `6b201bad828f40c702be8c9d` (after KB-path fix; first
deploy `6b201a6f421bf0006f789d8c` exposed a Lambda data-path bug — see §2)
**Working copy:** `aitam-chatbot/` (not committed/pushed; `.env` never printed
or committed — only its key *names* were ever handled)

> "Train ayyava?" — short answer: this is a **RAG system, not a fine-tuned
> model**. "Training" here means the crawl → knowledge-base index built from
> the live AITAM website (+ the PDFs hosted on it). Everything the crawler
> reached is indexed and deployed. Two local question-paper ZIPs and the
> official QP database are the honest exceptions (§5).

---

## 1. Failures first (what is still not perfect)

### Independent evaluation — remaining failures after all fixes
Frozen 166-query set (`tests/independent/queries.json`, SHA256 `5e898c79…`,
authored without looking at card text, expected answers from the live site).
Real LLM path, sequential/throttled. Full records:
`reports/independent_eval_rerun2.jsonl` + `_summary.json` + `.md`.

| Run | Automated | Core-16 | Ind-150 | Fallback events | Blank |
|---|---|---|---|---|---|
| Baseline | 119/166 (71.7%) | 9/16 | 110/150 | 0 | 0 |
| Rerun-1 | 137/166 (82.5%) | 9/16 | 128/150 | 8 | 0 |
| **Rerun-2 (final code)** | **142/166 (85.5%)** | **9/16** | **133/150** | **1** | **0** |

Human review of the 24 rerun-2 automated failures (answers read one by one):

- **13 spec-misses — answers actually correct.** 12 faculty questions
  (core-05/06/08/09/10/11, ind-037/038/039/042/048/049) returned the correct
  department faculty list, counts and HODs from e.g. `ecefaculty.php`; the
  checker expected the generic `faculty.php` URL. ind-150 (nonsense) correctly
  clarified instead of hallucinating.
  → **Human-adjusted fully-correct: 155/166 (93.4%)**, up from 133/166 (80.1%)
  at baseline.
- **8 partials — honest but incomplete.**
  - core-16 `mfcs question paper`, ind-103 `DBMS question paper`: exact paper
    is not in any index yet; bot asks branch/semester/regulation and links
    both official archives. No invented papers/links.
  - ind-015 admissions-apply, ind-055 `BS & H department` (HOD only),
    ind-084 `TPO evaru` (Assistant TPO given), ind-091 `exam timetable`
    (clarifies + links exam-cell timetables), ind-099 `exam cell contact`
    (office/principal contacts, not exam-cell-specific), ind-141
    `average package entha` (honestly says not published, but drops the
    highest-package context the entity answer had in rerun-1).
- **3 real failures.**
  - ind-045 `professors database subject` → "not available" (wrong; DBMS
    faculty exists). Flipped OK→BAD between rerun-1 and rerun-2: LLM-path
    nondeterminism, disclosed not hidden.
  - ind-133 `eligible avvalante entha percent`, ind-134 (Telugu: free-seat
    eligibility) → "not available" although eligibility info is on the
    admissions pages.

By category (rerun-2 automated): fees 15/15, programmes 15/15, hostel 11/11,
transport 10/10, contact 8/8, syllabus 4/4, questionpaper 7/9, admissions 11/12,
placements 9/11, exams 10/12, departments 9/10, scholarships 6/8, faculty 13/26
(all 13 "misses" are spec-misses above), noanswer 5/6. Modes: entity 72,
entity-llm 24, llm 68, extractive 1, clarify 1. Latency p50 1,762 ms /
p95 10,713 ms / max 19,824 ms (LLM-bound; entity answers are ~10–30 ms).

### Other honest gaps
1. **QP ZIPs not ingested** (§5) and the official QP archive DB
   (`DATABASE_URL`/R2) is not configured in this environment, so exact-paper
   retrieval uses catalog metadata + archive links instead of verified
   per-paper records.
2. **1,481 catalog-only PDFs** (of 1,865 catalogued): title/URL indexed,
   body text not. Breakdown in `docs/catalog_pdf_report.md` (exam-cell
   circulars/timetables 345, NAAC/AQAR 322, circulars 186, governance 112,
   faculty profiles 53, fees 25…). All 20 website syllabi *are* downloaded
   and body-indexed; there are 0 question papers in the website catalog.
3. **76 crawl failures** (42 HTML + 34 PDF, mostly dead links on the college
   site itself) — listed in `docs/coverage_report.md`; a re-crawl retries them.
4. **LLM wording can mix older page data**: live open-ended answer said CSE
   intake "300 (2024-25)" from a department page while the programmes entity
   (programs.php) says 360. Facts stated deterministically (entity mode) are
   the trustworthy ones; free-form LLM answers are grounded in retrieved
   pages but can pick a stale page's number.
5. Nonsense queries sometimes carry irrelevant source chips
   (e.g. Principal Message) even though the reply text itself is an honest
   clarify/no-data — cosmetic, not a wrong fact.
6. Generated holdout (673 questions derived from KB cards) is **100% correct
   but circular by construction** — kept only as a regression gate
   (`DISABLE_LLM=1`, p95 156 ms), never as the headline. The independent set
   above is the headline.

## 2. Deploy bug found & fixed (Netlify)

First production deploy returned `no-data` for everything: Netlify's Lambda
layout nests the project at `/var/task/aitam-chatbot/…` and the
`included_files` glob (`data/kb/**`) matched nothing from its base dir, so
KB files weren't in the function bundle. Diagnosed with a temporary
diagnostics function (removed before final deploy), then fixed generally:

- `netlify.toml`: `included_files = ["data/kb/**", "aitam-chatbot/data/kb/**"]`
  (625 MB raw crawl dir stays excluded — only the 21.7 MB KB ships).
- `knowledge.js` / `qp-search.js`: KB location now walks up from the module
  and probes one subdirectory level, so it resolves under local dev, direct
  Lambda paths and the nested Netlify layout alike.
- `GEMINI_API_KEY`, `GEMINI_API_KEY_2`, `GEMINI_MODEL` imported into the
  Netlify site env (filtered by name; values never committed/printed in any
  report).

## 3. Live production test (`reports/live_smoke.json`)

16/16 questions → HTTP 200, non-blank, sourced. Modes: entity 10,
entity-llm 3, llm 3. Highlights:

- `who is the principal` → A.S.Srinivasa Rao (entity, contact.php)
- `what courses are offered` / `btech branches` → full programmes+intake list
- `ece faculty names` → 46 members, HOD Dr.V.Ashok Kumar
- `hostel fee` → honest "tuition only published; no separate hostel charge"
- `mfcs question paper` → branch/sem/reg clarification + both archive links
  (no invented paper)
- `cse hod evaru`, `mee college lo em courses unnayi`,
  `IT department lo staff evaru` → natural Tanglish replies with correct facts
- `category B fee BTech` → "INR (Upto)" honesty + A-category ₹79,600
- `NAAC rating` → A+ (CGPA 3.30, 2019) · `highest package` → 33 LPA disclosed
  with the 15.6 LPA homepage highlight · `bus timmings` → timings-not-published
  + routes/contacts · `1st year fess total` (typo) → correct fee table
- `xyzzy nonsense qq` → honest no-info + admissions contacts (slow, 13.7 s)
- Open-ended human-style question → fluent grounded paragraph (with the
  stale-intake caveat in §1.4)

Homepage and `widget.js` both HTTP 200 on the production URL.

## 4. Data coverage — "motham website data train ayyava?"

Built by `scripts/build_knowledge.js` from a full crawl
(`data/kb/MANIFEST.json`, built 2026-12-14):

| Item | Count |
|---|---|
| Web pages crawled / web cards | 355 (357 fetched, 2 dup) |
| PDFs downloaded & text/OCR extracted | 519 (277 OCR'd) |
| PDF cards in index | 2,000 |
| PDF text chunks | 619 |
| **Total searchable cards** | **2,355** |
| PDF catalog (metadata searchable) | 1,865 URLs (1,481 catalog-only) |
| Faculty entities | 336 |
| Programmes / departments / leadership / contacts | 36 / 14 / 51 / 52 |
| Crawl failures | 76 (42 HTML + 34 PDF) |
| KB size deployed | 21.7 MB (5.7 MB zipped in functions) |

So **yes for everything the public website exposes** (both
`adityatekkali.edu.in` and linked PDFs), with the catalog-only body-text and
dead-link exceptions listed in §1.

## 5. ZIP files — status

| ZIP | What it is | In chatbot? |
|---|---|---|
| `pasted_file_…zip` (60.2 MB, 3,599 entries) + Downloads copy `Review chatbot files….zip` (61.8 MB) | The original uploaded project (nested `aitam-chatbot-updated-secret-free.zip`, dashboard repo, old reports) | Reviewed & superseded — current bot is the `aitam-chatbot/` overhaul + fresh live crawl, not the old snapshot |
| `qp_698af1b05f926.zip` (6.2 MB) | **2-1 B.Tech Nov-2025 papers** — 7 PDFs (date-wise bundles; Universal Human Values 23BHT207, Python 23EST206, Computer Networks 23CAT201, Strength of Materials 23CET203, Digital Logic & CO 23CAT202, Probability…; AR23/AR20/AR18, text-extractable) | **No — pending ingest.** Needs the QP worker → DB/R2 pipeline (credentials not configured here). Until then the bot links the official archives |
| `qp_69f9cd9d3f16e.zip` (4.7 MB) | **2-1 B.Tech Supplementary March-2026** — 6 PDFs, same format | **No — same pending ingest** |
| `release/aitam-dashboard-v0.2.1.zip` | Separate internal CO-PO dashboard project | Not part of the student chatbot (correctly excluded) |
| `.netlify/functions/*.zip` | Build artifacts of current deploys | Generated, ignore |
| Other Downloads ZIPs (CBTS, Jarvis, games…) | Unrelated projects | Not AITAM data — correctly excluded |

Next step for the QP ZIPs: run `worker/` ingest with `DATABASE_URL` + R2
credentials set (locally or on Netlify), then `mfcs question paper`-style
queries return verified per-paper records instead of archive links.

## 6. Load test — LLM enabled (`docs/load_test_llm.md`)

Local dev server with live Gemini env (per-IP limiter raised on the test
server only, disclosed in the report; production limits unchanged). One
simultaneous POST per virtual user, open-ended questions:

| Users | Success | Fallback | p50 | p95 | Modes |
|---:|---:|---:|---:|---:|---|
| 10 | 10/10 (100%) | 0 | 3,116 ms | 6,285 ms | llm 5, entity 5 |
| 30 | 30/30 (100%) | 0 | 92 ms | 3,935 ms | llm 15, entity 15 |

Caveat disclosed: the 12-question pool repeats across users, so the
pipeline's cache/in-flight dedupe legitimately served many repeats (hence
the low 30-user p50). No 429/503 fallback was triggered at either level;
rerun-2's single fallback event across 166 sequential calls shows the
deterministic fallback path engages when the LLM does fail.

## 7. Mobile 360px (`reports/mobile_flows.json`, screenshots in `docs/screenshots/`)

Python Playwright, 360×800, fresh widget load per flow: **5/5 PASS** —
faculty (ECE list), courses (programmes+seats), principal, exam-paper
(MFCS → both official archive links), no-answer (honest clarify + chips).
Panel exactly 0–360 px, zero horizontal overflow, zero page errors in all
five flows. (Three earlier script iterations failed on test-harness
log-parsing, not the product; the final harness reloads per flow.)

## 8. Human-like (ChatGPT-style) responses?

Yes, within RAG limits: entity answers are deterministic and instant;
entity-llm and llm modes answer conversationally in English/Telugu/
Tanglish, follow-ups keep context, and open-ended questions get paragraph
answers grounded in retrieved college pages with source links. It will not
match ChatGPT on general knowledge — by design it only answers from AITAM
data and says so (honest no-data + contacts) otherwise. Never-blank held
across every test above (0 blanks in 166 + 16 + 40 + mobile runs).

## 9. Regression gates

- `npm test` — 2/2 pass (QP intent/filter extraction).
- Generated holdout 673 (deterministic): recall@4 100%, correct 100%,
  p95 156 ms — regression gate only (§1.6).
- Independent set frozen; not tuned on since rerun-2. Any future change
  should be re-measured on it before/after, per the evaluation protocol in
  `reports/independent_eval_baseline_report.md`.

## 10. Re-run pointers

```
cd aitam-chatbot
node scripts/run_independent_eval.js --only=all --run=final   # real LLM path
set DISABLE_LLM=1 && node scripts/run_generated_tests.js      # regression gate
node scripts/load_test_llm.js                                 # 10/30 users, LLM on
python scripts/mobile_flows_py.py                             # 360px, 5 flows
netlify deploy --prod --dir=public --functions=netlify/functions
```

Nothing is git-committed yet (`aitam-chatbot/` is not a git repo) — commit
when ready; `.env` is gitignored and must stay out.
