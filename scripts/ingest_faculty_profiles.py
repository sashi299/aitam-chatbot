"""Targeted ingestion of every faculty-profile PDF linked by the site.

The full crawler historically never queued most profile PDFs: faculty cards
link to them through onclick buttons (not <a href> pdfLinks), and the few
that were discovered were explicitly excluded. This script closes that gap
without a full re-crawl:

1. Collect profile URLs from data/kb/entities.json and data/crawl/pages.json
   facultyEntries (union, deduplicated).
2. Fetch + extract each PDF with scraper.crawl.fetch_pdf (raw-cache reuse,
   pypdf -> pymupdf -> RapidOCR fallback chain, same as the full crawl).
3. Merge successful records into data/crawl/pdfs.json by URL and merge
   failures into data/crawl/failures.json by URL (idempotent).
4. Write a status summary to reports/faculty_profile_ingest.json.

Usage:
    python scripts/ingest_faculty_profiles.py [--limit N] [--workers N]
           [--force] [--dry-run]
"""

import argparse
import concurrent.futures as cf
import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "scraper"))

import crawl as crawl_mod  # noqa: E402

CRAWL_DIR = os.path.join(ROOT, "data", "crawl")
KB_DIR = os.path.join(ROOT, "data", "kb")
REPORT = os.path.join(ROOT, "reports", "faculty_profile_ingest.json")


def load_json(path, fallback):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return fallback


def is_pdf_url(u):
    return bool(u) and u.split("?")[0].lower().endswith(".pdf")


def collect_profile_urls():
    urls = {}
    entities = load_json(os.path.join(KB_DIR, "entities.json"), {})
    for f in entities.get("faculty", []) or []:
        u = f.get("profileUrl") or ""
        if is_pdf_url(u):
            urls[u] = {"employeeId": f.get("employeeId", ""), "name": f.get("name", ""), "department": f.get("department", "")}
    pages = load_json(os.path.join(CRAWL_DIR, "pages.json"), [])
    for p in pages if isinstance(pages, list) else []:
        for fe in p.get("facultyEntries", []) or []:
            u = fe.get("profileUrl") or ""
            if is_pdf_url(u) and u not in urls:
                urls[u] = {
                    "employeeId": fe.get("employeeId", ""),
                    "name": fe.get("name", ""),
                    "department": fe.get("departmentSlug", ""),
                }
    return urls


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="only process the first N URLs (0 = all)")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--force", action="store_true", help="ignore the raw PDF cache")
    ap.add_argument("--no-ocr", action="store_true")
    ap.add_argument("--dry-run", action="store_true", help="list URLs only; download/write nothing")
    args = ap.parse_args()

    urlmap = collect_profile_urls()
    urls = sorted(urlmap)
    if args.limit:
        urls = urls[: args.limit]
    print(f"faculty profile URLs discovered: {len(urls)}")
    if args.dry_run:
        for u in urls[:20]:
            print(" ", u)
        if len(urls) > 20:
            print(f"  ... and {len(urls) - 20} more")
        return

    pdfs_path = os.path.join(CRAWL_DIR, "pdfs.json")
    failures_path = os.path.join(CRAWL_DIR, "failures.json")
    pdfs = load_json(pdfs_path, [])
    if not isinstance(pdfs, list):
        pdfs = []
    failures = load_json(failures_path, [])
    if not isinstance(failures, list):
        failures = []
    by_url = {p.get("url"): p for p in pdfs if p.get("url")}
    fail_by_url = {f.get("url"): f for f in failures if f.get("url")}

    # Already-indexed profile PDFs are kept as-is unless --force.
    todo = [u for u in urls if args.force or u not in by_url]
    print(f"already indexed: {len(urls) - len(todo)}; to fetch: {len(todo)}")

    def work(u):
        return crawl_mod.fetch_pdf(u, force=args.force, offline=False, ocr=not args.no_ocr)

    ok = 0
    with_text = 0
    new_failures = []
    with cf.ThreadPoolExecutor(max_workers=max(2, min(args.workers, 8))) as ex:
        futures = {ex.submit(work, u): u for u in todo}
        done = 0
        for fut in cf.as_completed(futures):
            u = futures[fut]
            done += 1
            try:
                rec = fut.result()
            except Exception as e:
                rec = {"url": u, "error": str(e)[:400], "failed": True}
            if rec.get("failed"):
                entry = {"url": u, "kind": "pdf", "error": str(rec.get("error", "fetch failed"))[:400]}
                if rec.get("status"):
                    entry["status"] = rec["status"]
                new_failures.append(entry)
                fail_by_url[u] = entry
            else:
                by_url[rec["url"]] = rec
                ok += 1
                if len((rec.get("text") or "").strip()) >= 80:
                    with_text += 1
                fail_by_url.pop(u, None)
            if done % 25 == 0:
                print(f"  {done}/{len(todo)} fetched (ok={ok}, with_text={with_text})", flush=True)

    merged_pdfs = sorted(by_url.values(), key=lambda p: p["url"])
    merged_failures = sorted(fail_by_url.values(), key=lambda f: f.get("url", ""))
    with open(pdfs_path, "w", encoding="utf-8") as f:
        json.dump(merged_pdfs, f, ensure_ascii=False, indent=1)
    with open(failures_path, "w", encoding="utf-8") as f:
        json.dump(merged_failures, f, ensure_ascii=False, indent=1)

    profile_total = sum(1 for p in merged_pdfs if "/profiles/" in (p.get("url") or "").lower() and is_pdf_url(p.get("url") or ""))
    profile_text = sum(
        1 for p in merged_pdfs
        if "/profiles/" in (p.get("url") or "").lower() and is_pdf_url(p.get("url") or "") and len((p.get("text") or "").strip()) >= 80
    )
    summary = {
        "discovered": len(urls),
        "fetchedNow": len(todo),
        "okNow": ok,
        "withTextNow": with_text,
        "failedNow": len(new_failures),
        "profilePdfsInCrawl": profile_total,
        "profilePdfsWithText": profile_text,
        "totalPdfsInCrawl": len(merged_pdfs),
        "totalFailures": len(merged_failures),
        "failures": new_failures[:50],
    }
    os.makedirs(os.path.dirname(REPORT), exist_ok=True)
    with open(REPORT, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2, ensure_ascii=False)
    print(json.dumps({k: v for k, v in summary.items() if k != "failures"}, indent=2))
    if new_failures:
        print("failed profile PDFs:")
        for fl in new_failures[:20]:
            print(" ", fl["url"], "->", fl["error"][:120])


if __name__ == "__main__":
    main()
