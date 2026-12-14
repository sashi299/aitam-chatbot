# Catalog-only PDF Analysis

Generated: 2026-12-14T15:28:46.029Z by `scripts/analyze_catalog_pdfs.js`

- PDF catalog entries (data/kb/pdf_catalog.json): **1865**
- Downloaded & body-extracted: **393**
- Catalog-only (URL + link label known, body NOT downloaded): **1472**

## Catalog-only PDFs by type

| Category | Count |
|---|---:|
| examcell-circulars-timetables | 345 |
| other | 335 |
| naac-aqar-governance | 322 |
| circulars | 186 |
| governance-committees | 112 |
| research-publications | 76 |
| faculty-profiles | 53 |
| fees | 25 |
| results-timetables | 13 |
| governance-policies | 4 |
| admissions | 1 |

## Downloaded PDFs by type (for comparison)

| Category | Count |
|---|---:|
| circulars | 214 |
| other | 65 |
| governance-committees | 34 |
| examcell-circulars-timetables | 22 |
| syllabus-regulations | 20 |
| naac-aqar-governance | 12 |
| fees | 9 |
| admissions | 7 |
| governance-policies | 4 |
| research-publications | 4 |
| results-timetables | 2 |

## Question papers + syllabi stuck in catalog-only (0 PDFs)

These are the ones students ask about most. The paper finder now returns them from catalog metadata (title/subject/regulation/semester/branch guesses parsed from filename + link label) even though bodies are not downloaded. Body indexing specific high-demand syllabi can be raised by increasing `--max-pdfs` in the crawl priority order.


## Notes

- Classification is by URL path + link label keywords (heuristic); counts are therefore approximate for ambiguous titles.
- Faculty-profile PDFs are intentionally excluded from body download (entities carry the faculty facts).
- The earlier coverage report counts 1,458 catalog-only of 2,011 discovered; this analysis covers the 1,865-entry KB PDF catalog (downloaded + catalog-only kept by the builder). Difference = failed/excluded/profile URLs not carried into the KB catalog.

