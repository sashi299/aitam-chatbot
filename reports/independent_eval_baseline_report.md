# Independent Evaluation — Baseline Report (before any fixes)

Date: 2026-12-14 · Run: `baseline` · Set: `tests/independent/queries.json`
Set SHA256: `5e898c796b2352c364a1303dfcff49b05d16d5f5254beb3eb2b9e49e0ae72b7a` (frozen before any run; 16 reviewer core queries + 150 independently authored student-style queries: 85 short, 41 Tanglish, 9 plain, 9 vague, 8 typo, 8 Telugu-script, 6 multi-turn follow-ups; 150/166 queries are ≤4 words)

Method: real production pipeline path with the live Gemini key loaded from the local `.env` (values never printed/logged/committed; only the count "3 vars loaded" is recorded), `DISABLE_LLM` unset, sequential + throttled (~4s spacing after LLM-touching answers, ≈15 RPM ceiling). Raw per-query records: `reports/independent_eval_baseline.jsonl`; machine summary: `reports/independent_eval_baseline_summary.json`; auto table (core16 + seeded random 50): `reports/independent_eval_baseline.md`.

**Disclosed runner limitation:** this baseline called `pipeline.answer()` directly. Production traffic enters via `chat.js`, which additionally intercepts question-paper/photo intents. Locally the QP database is not configured, so chat-level QP handling currently falls back to the same pipeline — but the rerun (after fixes) will go through the chat handler for full fidelity and any delta on QP items will be noted.

## Headline results (automated, frozen rules)

| Metric | Result |
|---|---:|
| Overall automated-correct | **119/166 (71.7%)** |
| Core16 (reviewer's plain queries) | 9/16 (56.3%) |
| Independent150 | 110/150 (73.3%) |
| Answer modes | entity 74 · entity-llm 24 · llm 67 · clarify 1 |
| Blank replies | 0 |
| Low-confidence | 1 |
| Fallback events (LLM errors seen) | 0 (throttled pace never hit 429/503; burst fallback is tested separately in the load test) |
| Latency (LLM on, sequential) | p50 1,595ms · p95 9,433ms · max 16,690ms |

Per-category automated: programmes 15/15, contact 8/8, library 3/3, campus 5/5, leadership 1/1, syllabus 3/4, admissions 10/12, departments 8/10, placements 8/11, exams 8/12, questionpaper 6/9, hostel 8/11, scholarships 5/8, fees 8/15, faculty 13/26, noanswer 3/6.

### Human review of every automated failure (47)

Automated rules are frozen (facts/source-URL match as authored). A human pass over each failing reply gives:

- **Spec-miss — answer is actually correct (14):** core-05, core-06, core-08, core-09, core-10, core-11, ind-037, ind-038, ind-039, ind-042, ind-048, ind-049 — all return correct faculty lists/counts/HODs from the correct `*faculty.php` pages; my expected URLs only listed the department page, not the faculty page. Plus ind-084 ("TPO evaru" — correctly names the Assistant TPO; my keyword "Placement" simply doesn't appear in the Tanglish reply) and ind-150 (nonsense input → appropriate clarifying question).
- **Partial (10):** ind-032 (asks which programme's 1st-year fee instead of defaulting), ind-073 (bus timings → routes+contacts, no timings), ind-091 (exam timetable → clarification, though the right page is a source), ind-095 (mid-exam → clarification, mixed-language glitch), ind-099 (exam-cell contact → office/principal numbers), ind-110 (syllabus PDF → says unavailable + clarify, though syllabus PDFs exist), ind-133 (eligibility % → graceful contact deflection), ind-134 (Telugu free-seat → graceful Telugu reply but wrong sources/clarify), ind-145 (cafeteria menu today → general cafeteria items, not today's menu), ind-045 (database professors → "not available" + clarify).
- **Real failures (23):** see systematic causes below.

**Human-adjusted baseline: 133/166 fully correct (80.1%), 10 partial, 23 wrong.** The earlier generated-set headline (recall@4 100%) is superseded by this independent measurement; the generated set remains only as a tuning regression suite.

## Core16 human-readable verdicts

| Query | Answer (short) | Human verdict |
|---|---|---|
| btech branches | Full B.Tech intake list from programs.php | ✅ |
| what courses are offered | Programme/intake list | ✅ |
| mee college lo em courses unnayi | Tanglish programme list | ✅ |
| who is the principal | A.S.Srinivasa Rao + phone/email | ✅ |
| ece faculty names | 46 ECE faculty + HOD, ecefaculty.php | ✅ (automated ✗ spec-miss) |
| mech faculty | 23 mech faculty + HOD | ✅ (spec-miss) |
| mca faculty | 9 MCA faculty + HOD | ✅ |
| civil dept faculty | 21 civil faculty + HOD | ✅ (spec-miss) |
| IT department lo staff evaru | 24 IT staff + HOD (Tanglish) | ✅ (spec-miss) |
| professors in mechanical | mech faculty list | ✅ (spec-miss) |
| list all faculty in ece | ECE faculty list | ✅ (spec-miss) |
| cse hod evaru | Dr. Yegireddi Ramesh + contact | ✅ |
| who is the head of cse department | Same, with email/phone | ✅ |
| faculty names | Asks which department (clarify) | ✅ acceptable (partial depth) |
| hostel fee | **Tuition table only — no hostel fee** | ❌ real failure |
| mfcs question paper | Clarifies branch/semester, points to papers page, **no MFCS paper/link** | ❌ real failure (automated ✓ on keyword only) |

## Systematic causes (fix next — general mechanisms only, no per-query tuning)

1. **Fees entity shortcut hijack (7–9 queries):** any "fee" trigger returns the generic tuition table, ignoring sub-intents — hostel fee (core-15, ind-140), transport fee (ind-034, ind-075), management quota (ind-023), category-B-only ask gets A-category row (ind-030), tuition waiver/refund/supplementary-exam fee (ind-035/036/096). CAT-B seats (ind-016) similarly hijacked by the programmes shortcut.
2. **Hostel entity boilerplate (ind-064/065/068/138/148):** rooms/mess-food/wardens/scholarship/lodge-rent all return the same generic hostel paragraph.
3. **Programme shortcut misroutes (ind-055 BS&H department, ind-078 transport contact):** non-programme department/contact queries answered with the intake list.
4. **Placements specifics missing (ind-082/087):** highest/average package → generic placements paragraph without package figures.
5. **Question-paper/syllabus handling (ind-104/107/108/110, core-16):** generic clarification loops, no paper links or subject metadata. (Catalog analysis: see below.)
6. **Accreditation extraction (ind-058 NAAC rating):** correct page retrieved (`naac.php`) but LLM answers "not available" instead of the grade.
7. **Generic timetable/results queries (ind-091/095):** clarifies instead of listing latest timetables.

## Catalog-only PDFs (full detail: `docs/catalog_pdf_report.md`)

Of 1,865 KB-catalog PDFs, 1,472 are catalog-only (body not downloaded). Breakdown: exam-cell circulars/timetables 345, other/misc 335, NAAC/AQAR governance 322, circulars 186, governance/committees 112, research 76, faculty profiles 53 (intentionally excluded; entities cover them), fees 25, results/timetables 13, policies 4, admissions 1. **Question papers: 0 PDFs in the web catalog are actual exam question papers** (exact-label count 0) — papers live in the separate QP database/R2 system, not in crawlable site PDFs. **Syllabi: all 20 catalogued syllabus PDFs were already downloaded** and are body-indexed. So for papers, the fix is metadata + the Previous Question Papers page (and DB when configured), not body-indexing 1,458 files.

## What happens next

Apply general fixes for causes 1–7 (plus chat-handler fidelity in the runner), then rerun the identical frozen set as `rerun` and publish the delta. No query strings from this set will be hardcoded into the product.
