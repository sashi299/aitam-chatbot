#!/usr/bin/env python3
"""
Targeted complete ingestion for records the main crawler left catalog-only,
failed, or excluded by extension.

Idempotent/resumable: records already indexed with >=80 chars are skipped,
partial state is checkpointed to data/crawl/{pdfs,files,failures}.json every
100 completions, and failures keep exact reasons for coverage reporting.
Secrets are never read or printed.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import hashlib
import json
import os
import re
import sys
import time
from urllib.parse import urljoin

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "scraper"))
import crawl as crawl_mod  # noqa: E402
import file_ingest as file_mod  # noqa: E402

CRAWL_DIR = os.path.join(ROOT, "data", "crawl")


def load_json(name, fallback):
    path = os.path.join(CRAWL_DIR, name)
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return fallback


def write_json(name, obj):
    path = os.path.join(CRAWL_DIR, name)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def text_len(rec):
    return len(str((rec or {}).get("text") or "").strip())


def discover_parents(pages):
    parents = {}

    def add(url, parent):
        cu = crawl_mod.canonical(url or "", parent or "")
        if cu and parent:
            parents.setdefault(cu, parent)

    for page in pages or []:
        purl = page.get("url") or ""
        for key in ("pdfLinks", "fileLinks", "imageLinks"):
            for item in page.get(key) or []:
                add(item.get("url") if isinstance(item, dict) else item, purl)
        for fe in page.get("facultyEntries") or []:
            add(fe.get("profileUrl"), purl)
            add(fe.get("photoUrl"), purl)
        # Older page records captured only pdfLinks; recover the full link
        # graph (Office/archives/images) from the raw HTML cache.
        raw = crawl_mod.read_cache(purl)
        if raw:
            for href in re.findall(r"""\b(?:href|src)\s*=\s*["']([^"']+)["']""", raw, re.I):
                resolved = href if "://" in href else urljoin(purl, href)
                add(resolved, purl)
            for m in re.finditer(r"""location\.href\s*=\s*['"]([^'"]+)['"]""", raw, re.I):
                add(urljoin(purl, m.group(1)), purl)
    return parents


def build_worklists(pages, pdfs, files, failures, excluded, parents, args):
    pdf_indexed = {p.get("url"): p for p in pdfs if p.get("url")}
    file_indexed = {p.get("url"): p for p in files if p.get("url")}
    catalog = []
    cat_path = os.path.join(ROOT, "data", "kb", "pdf_catalog.json")
    try:
        with open(cat_path, encoding="utf-8") as f:
            catalog = json.load(f)
    except Exception:
        catalog = []

    discovered_pdfs = set()
    for item in catalog:
        if item.get("url"):
            discovered_pdfs.add(crawl_mod.canonical(item["url"]) or item["url"])
    for page in pages or []:
        for item in page.get("pdfLinks") or []:
            u = item.get("url") if isinstance(item, dict) else item
            if u:
                discovered_pdfs.add(crawl_mod.canonical(u, page.get("url", "")) or u)
        for fe in page.get("facultyEntries") or []:
            u = fe.get("profileUrl")
            if u and ".pdf" in u.lower():
                discovered_pdfs.add(crawl_mod.canonical(u, page.get("url", "")) or u)
    for f in failures or []:
        if f.get("kind") == "pdf" or crawl_mod.is_pdf(f.get("url") or ""):
            if f.get("url"):
                discovered_pdfs.add(crawl_mod.canonical(f["url"]) or f["url"])
    for u in parents:
        if crawl_mod.is_pdf(u):
            discovered_pdfs.add(u)

    def pdf_needs(u):
        rec = pdf_indexed.get(u)
        if args.force:
            return True
        if not rec:
            return True
        if text_len(rec) < 80:
            return True
        if args.refresh_truncated and int(rec.get("pages") or 0) > len(rec.get("pageTexts") or []) and len(rec.get("pageTexts") or []) <= 60:
            return True
        return False

    pdf_work = [u for u in discovered_pdfs if u and not crawl_mod.is_excluded(u) and pdf_needs(u)]
    pdf_work.sort(key=lambda u: (0 if "faculty/profiles/" in u.lower() else 1, -crawl_mod.pdf_priority(u), u))
    if args.limit_pdf:
        pdf_work = pdf_work[: args.limit_pdf]

    discovered_files = set()
    for item in excluded or []:
        u = item.get("url") or ""
        if u and crawl_mod.is_supported_file(u) and not crawl_mod.is_pdf(u) and "#/" not in u:
            discovered_files.add(crawl_mod.canonical(u) or u)
    for u, parent in parents.items():
        if crawl_mod.is_supported_file(u) and not crawl_mod.is_pdf(u) and "#/" not in u:
            discovered_files.add(u)
    for page in pages or []:
        for item in page.get("fileLinks") or []:
            u = item.get("url") if isinstance(item, dict) else item
            if u:
                discovered_files.add(crawl_mod.canonical(u, page.get("url", "")) or u)
        for item in page.get("imageLinks") or []:
            u = item.get("url") if isinstance(item, dict) else item
            if u:
                discovered_files.add(crawl_mod.canonical(u, page.get("url", "")) or u)

    def file_needs(u):
        if args.force:
            return True
        rec = file_indexed.get(u)
        if not rec:
            return True
        if rec.get("skipped") or rec.get("failed"):
            return False
        return text_len(rec) < 80 and not rec.get("children")

    image_work = []
    file_work = []
    for u in sorted(discovered_files):
        if crawl_mod.is_excluded(u):
            continue
        if not file_needs(u):
            continue
        if crawl_mod.is_image_file(u):
            if args.include_images:
                image_work.append(u)
        else:
            file_work.append(u)
    file_work.sort(key=lambda u: (-crawl_mod.pdf_priority(u), u))
    image_work.sort()
    if args.limit_file:
        file_work = file_work[: args.limit_file]
    if args.limit_image:
        image_work = image_work[: args.limit_image]
    return pdf_work, file_work, image_work, {
        "discoveredPdfs": len(discovered_pdfs),
        "discoveredFiles": len(discovered_files),
        "indexedPdfsBefore": len(pdf_indexed),
        "indexedFilesBefore": len(file_indexed),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--limit-pdf", type=int, default=0)
    ap.add_argument("--limit-file", type=int, default=0)
    ap.add_argument("--limit-image", type=int, default=0)
    ap.add_argument("--include-images", action="store_true", default=True)
    ap.add_argument("--no-images", dest="include_images", action="store_false")
    ap.add_argument("--pdf-only", action="store_true")
    ap.add_argument("--files-only", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--refresh-truncated", action="store_true")
    ap.add_argument("--no-ocr", action="store_true")
    args = ap.parse_args()

    started = time.time()
    pages = load_json("pages.json", [])
    pdfs = {p["url"]: p for p in load_json("pdfs.json", []) if p.get("url")}
    files = {p["url"]: p for p in load_json("files.json", []) if p.get("url")}
    failures_list = load_json("failures.json", [])
    excluded = load_json("excluded.json", [])
    parents = discover_parents(pages)
    pdf_work, file_work, image_work, discovery = build_worklists(pages, list(pdfs.values()), list(files.values()), failures_list, excluded, parents, args)
    if args.pdf_only:
        file_work, image_work = [], []
    if args.files_only:
        pdf_work = []
    failures = {}
    for f in failures_list:
        failures[(f.get("url") or "", f.get("kind") or "")] = f

    summary = {
        **discovery,
        "pdfWork": len(pdf_work),
        "fileWork": len(file_work),
        "imageWork": len(image_work),
        "parentsKnown": len(parents),
        "pdfDone": 0,
        "pdfOk": 0,
        "pdfFailed": 0,
        "fileDone": 0,
        "fileOk": 0,
        "fileSkipped": 0,
        "fileFailed": 0,
        "elapsedSec": 0,
    }
    print(json.dumps(summary, indent=1), flush=True)

    def checkpoint():
        write_json("pdfs.json", sorted(pdfs.values(), key=lambda p: p["url"]))
        write_json("files.json", sorted(files.values(), key=lambda p: p["url"]))
        write_json("failures.json", sorted(failures.values(), key=lambda f: f.get("url") or ""))
        summary["elapsedSec"] = round(time.time() - started, 1)

    def work_pdf(u):
        return crawl_mod.fetch_pdf(u, force=args.force, offline=False, ocr=not args.no_ocr, parent=parents.get(u, ""))

    if pdf_work:
        with cf.ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
            futs = {ex.submit(work_pdf, u): u for u in pdf_work}
            for fut in cf.as_completed(futs):
                u = futs[fut]
                summary["pdfDone"] += 1
                try:
                    rec = fut.result()
                except Exception as e:
                    summary["pdfFailed"] += 1
                    failures[(u, "pdf")] = {"url": u, "kind": "pdf", "error": str(e)[:400]}
                    continue
                if rec.get("failed"):
                    summary["pdfFailed"] += 1
                    failures[(u, "pdf")] = {"url": u, "kind": "pdf", **{k: rec.get(k) for k in ("status", "error") if rec.get(k)}}
                else:
                    pdfs[rec["url"]] = rec
                    summary["pdfOk"] += 1
                    if text_len(rec) >= 80:
                        failures.pop((u, "pdf"), None)
                    else:
                        failures[(u, "pdf")] = {"url": u, "kind": "pdf", "status": rec.get("status", 200), "error": "extracted text <80 chars (OCR-needed/empty)"}
                if summary["pdfDone"] % 25 == 0:
                    print(f"pdf {summary['pdfDone']}/{len(pdf_work)} ok={summary['pdfOk']} failed={summary['pdfFailed']} elapsed={round(time.time()-started)}s", flush=True)
                if summary["pdfDone"] % 100 == 0:
                    checkpoint()

    def work_file(u):
        return file_mod.fetch_file(u, parent=parents.get(u, ""), ocr=not args.no_ocr)

    file_all = file_work + image_work
    if file_all:
        with cf.ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
            futs = {ex.submit(work_file, u): u for u in file_all}
            for fut in cf.as_completed(futs):
                u = futs[fut]
                try:
                    records = fut.result()
                except Exception as e:
                    summary["fileDone"] += 1
                    summary["fileFailed"] += 1
                    failures[(u, "file")] = {"url": u, "kind": "file", "error": str(e)[:400]}
                    continue
                if isinstance(records, dict):
                    records = [records]
                for rec in records or []:
                    summary["fileDone"] += 1
                    rurl = rec.get("url") or u
                    if rec.get("failed"):
                        summary["fileFailed"] += 1
                        failures[(rurl, rec.get("kind") or "file")] = {"url": rurl, "kind": rec.get("kind") or "file", "status": rec.get("status"), "error": rec.get("error") or "file extraction failed"}
                    elif rec.get("skipped"):
                        summary["fileSkipped"] += 1
                        files[rurl] = rec
                        failures.pop((rurl, rec.get("kind") or "file"), None)
                    else:
                        summary["fileOk"] += 1
                        files[rurl] = rec
                        if text_len(rec) >= 80 or rec.get("children") is not None:
                            failures.pop((rurl, rec.get("kind") or "file"), None)
                if summary["fileDone"] % 25 == 0:
                    print(f"files(records) {summary['fileDone']} ok={summary['fileOk']} skipped={summary['fileSkipped']} failed={summary['fileFailed']} elapsed={round(time.time()-started)}s", flush=True)
                if summary["fileDone"] % 100 == 0:
                    checkpoint()

    checkpoint()
    summary["indexedPdfsAfter"] = len(pdfs)
    summary["indexedFilesAfter"] = len(files)
    summary["failuresAfter"] = len(failures)
    summary["elapsedSec"] = round(time.time() - started, 1)
    out_path = os.path.join(ROOT, "reports", "ingest_phase1_summary.json")
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=1)
    print(json.dumps(summary, indent=1), flush=True)


if __name__ == "__main__":
    main()
