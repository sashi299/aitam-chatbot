# All-groups random paper comparison — live production `8b263be` (2026-12-16)

Method: 25 realistic prompts sent to `https://aitam-chatbot.vercel.app/api/chat`
(`reports/all_groups_verify_8b263be.json`, **25/25 OK**: HTTP 200, papers returned,
0 duplicates in every listing, 0 papers with a GitHub official-source URL),
plus browser screenshots in the student widget (`all-groups-screenshots/` for
CSE/CSM/CSC/ECE/EEE/IT/MECH/CIVIL; CSD/MBA/MCA/BBA/BCA/M.Tech screenshots were
shown in the working session).

## Bug found by this comparison (fixed and deployed in `8b263be`)
Every non-B.Tech broad ask — `MBA 1-2 papers`, `MCA 2-1 papers`, `BBA papers`,
`BCA 2-2 papers`, `M.Tech 1-1 papers`, `MBA papers` — stopped at
"Which branch are you studying?" although MBA/MCA/BBA/BCA/M.Tech papers carry
`branch=<programme>` in the archive. Fix: a named non-B.Tech programme now
fills the branch filter (explicit B.Tech branches still win; B.Tech and bare
slot asks still clarify). Syllabus grounding was aligned in the same release:
4-digit programme codes (`25MBA1009`), glued/reversed semester headings,
notification/timetable chunks excluded from syllabus grounding, and an honest
regulations-document fallback for MCA (detailed tables not indexed yet).

## Results (claimed total = papers returned in every case)

| Query | Papers | Scope split | Note |
|---|---|---|---|
| CSE 3-1 papers | 43 | 14 exact / 7 multi / 22 common | |
| CSD 2-1 papers | 3 | 0 exact / 3 common | honest: no CSD-exclusive II-I paper indexed |
| CSM 4-1 papers | 46 | 10 exact / 36 common | |
| CSC 3-2 papers | 16 | 1 exact / 15 common | |
| ECE 2-2 papers | 52 | 31 exact / 3 multi / 18 common | |
| EEE 3-2 papers | 44 | 28 exact / 1 multi / 15 common | |
| IT 1-2 papers | 38 | 0 exact / 15 multi / 23 common | no IT-exclusive I-II paper indexed |
| MECH 3-1 papers | 45 | 21 exact / 2 multi / 22 common | |
| MECH 4-2 papers | 1 | 1 exact | only one IV-II MECH paper indexed |
| CIVIL 2-1 papers | 33 | 23 exact / 7 multi / 3 common | |
| MBA 1-2 papers | 11 | 11 exact | previously dead-ended at branch clarification |
| MBA papers | 56 | 56 exact | |
| MCA 1-2 papers | 10 | 10 exact | |
| MCA 2-1 papers | 23 | labelled **alternative** | no MCA II-I slot indexed; alternatives are labelled, never exact |
| MCA papers | 23 | 23 exact | |
| BBA 1-1 papers | 4 | 4 exact | |
| BBA 3-1 papers | 9 | labelled **alternative** | no BBA III-I slot indexed |
| BCA 1-2 papers | 6 | 6 exact | |
| BCA 2-2 papers | 11 | labelled **alternative** | no BCA II-II slot indexed |
| M.Tech 1-1 papers | 10 | 9 exact / 1 common | |
| ECE signals papers | 12 | 12 exact | subject ask |
| MECH thermodynamics papers | 5 | 5 exact | subject ask |
| MBA marketing papers | 6 | 6 exact | subject ask |
| MBA 1-2 AR25 syllabus | — | syllabus-direct | real list from AR-25 MBA document (25MBA1009…) |
| MCA 1-1 AR24 syllabus | — | syllabus-direct (honest) | points to official AR26 MCA regulations; detailed table not indexed yet |

Latency: non-LLM paper listings 150–1600 ms. Local suites on `8b263be`:
unit 52/52, universal 78/78, acceptance 61/61, messy 190/190.
