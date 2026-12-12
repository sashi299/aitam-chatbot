"""Incremental portal ingestion: discover -> download new -> extract -> manifest.

Designed for GitHub Actions (fresh runner each run):
- The corpus directory (downloaded archives + extracted trees) is restored
  from actions/cache by the workflow, so unchanged archives are identified by
  URL + SHA-256 from the persistent manifest and are NOT re-downloaded or
  re-extracted.
- Only archives that are new, whose cached file hash differs from the
  manifest, whose extraction is missing, or that previously failed are
  downloaded/extracted.
- ``--force-full`` (or env ``FORCE_FULL``) reprocesses everything; the
  workflow passes it through an environment variable, never inline
  expressions, so scheduled runs (no inputs) parse safely to False.

Manifest schema matches worker.build_catalogue expectations:
``{"generated_at": ..., "archives": [{url, filename, type, reg, exam, branch,
page, bytes, sha256, extract_status, files, pdfs, images, nested, dups,
errors, docs: [{filename, member, bytes, sha256, dup, pages, text_chars}]}]}``
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import requests

try:
    import pymupdf
except Exception:  # noqa: BLE001 - page counts are best-effort stats
    pymupdf = None  # type: ignore[assignment]

from worker.archive_utils import extract_archive_safely, sha256_file
from worker.discovery import EXAMS_QP_URL, discover_aitam_sources

HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; AITAM-Chatbot-Indexer/2.0)"}
TRUE_VALUES = {"1", "true", "yes", "y", "on"}
FALSE_VALUES = {"0", "false", "no", "n", "off", ""}


def parse_bool(value: Optional[str], default: bool = False) -> bool:
    """Parse a workflow/env boolean string. Empty (scheduled run) -> default."""
    if value is None:
        return default
    text = str(value).strip().lower()
    if text in TRUE_VALUES:
        return True
    if text in FALSE_VALUES:
        return default
    return default


def log(message: str) -> None:
    print(message, flush=True)


def load_manifest(path: Path) -> Dict[str, Any]:
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("archives"), list):
                return data
        except Exception as exc:  # noqa: BLE001
            log(f"warning: could not read existing manifest ({exc}); starting fresh")
    return {"generated_at": "", "archives": []}


def save_manifest(path: Path, manifest: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    tmp.replace(path)


def extracted_ok(extract_dir: Path, entry: Dict[str, Any]) -> bool:
    """True when every manifested PDF member exists in the extracted tree."""
    docs = [d for d in entry.get("docs", []) if isinstance(d, dict)]
    if not extract_dir.is_dir():
        return False
    if docs:
        for d in docs:
            member = d.get("member") or d.get("filename") or ""
            if member and not (extract_dir / Path(member.replace("/", os.sep))).exists():
                return False
        return True
    # No manifested docs: fall back to "any PDF present" for partial trees.
    return any(p.suffix.lower() == ".pdf" for p in extract_dir.rglob("*.pdf"))


def pdf_stats(path: Path) -> Dict[str, int]:
    pages = 0
    text_chars = 0
    if pymupdf is None or not path.exists():
        return {"pages": pages, "text_chars": text_chars}
    try:
        with pymupdf.open(path) as doc:
            pages = int(doc.page_count)
            for i in range(doc.page_count):
                text_chars += len(doc.load_page(i).get_text("text") or "")
    except Exception:  # noqa: BLE001 - stats only; builder re-reads properly
        pass
    return {"pages": pages, "text_chars": text_chars}


def download_with_retries(session: requests.Session, url: str, dest: Path, retries: int = 3) -> bool:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    for attempt in range(1, retries + 1):
        try:
            resp = session.get(url, timeout=180, stream=True)
            resp.raise_for_status()
            with open(tmp, "wb") as fh:
                for chunk in resp.iter_content(1024 * 64):
                    if chunk:
                        fh.write(chunk)
            tmp.replace(dest)
            return True
        except Exception as exc:  # noqa: BLE001
            log(f"  download attempt {attempt}/{retries} failed for {url}: {exc}")
            try:
                tmp.unlink(missing_ok=True)
            except Exception:  # noqa: BLE001
                pass
            if attempt < retries:
                time.sleep(5 * attempt)
    return False


def safe_extract_dir(corpus: Path, stem: str) -> Path:
    corpus_resolved = corpus.resolve()
    target = (corpus_resolved / f"x_{stem}").resolve()
    if target.parent != corpus_resolved:
        raise ValueError(f"unsafe extraction dir for stem {stem!r}")
    return target


def ingest(corpus: Path, manifest_path: Path, force_full: bool) -> Dict[str, Any]:
    corpus.mkdir(parents=True, exist_ok=True)
    manifest = load_manifest(manifest_path)
    known_by_url: Dict[str, Dict[str, Any]] = {
        str(a.get("url")): a for a in manifest.get("archives", []) if a.get("url")
    }

    log("Discovering archives from the official AITAM QP portal...")
    bundle = discover_aitam_sources(probe_links=False, max_pages=80, crawl_seeds=False)
    # Portal-only guard: even if discovery changes, seed-page archives
    # (lesson plans etc.) must never enter the question-paper corpus.
    portal_archives = [a for a in bundle.archives if a.source_page_url.startswith(EXAMS_QP_URL)]
    ignored = len(bundle.archives) - len(portal_archives)
    if ignored:
        log(f"Ignoring {ignored} non-portal archives (seed-page lesson plans etc.)")
    bundle.archives = portal_archives
    log(f"Discovered {len(bundle.archives)} portal archives across {bundle.pages_crawled} pages "
        f"(direct docs ignored: {len(bundle.direct_doc_urls)})")

    session = requests.Session()
    session.headers.update(HEADERS)

    stats: Dict[str, Any] = {
        "discovered": len(bundle.archives),
        "pagesCrawled": bundle.pages_crawled,
        "skippedUnchanged": 0,
        "downloaded": 0,
        "extracted": 0,
        "extractOnly": 0,
        "failures": [],
        "forceFull": force_full,
    }
    changed_entries: Dict[str, Dict[str, Any]] = {}

    for arch in bundle.archives:
        url = arch.source_url
        filename = arch.original_filename
        stem = Path(filename).stem
        extract_dir = safe_extract_dir(corpus, stem)
        archive_path = corpus / filename
        existing = known_by_url.get(url)

        # --- Unchanged check: URL known + SHA-256 identity + extraction present.
        if existing and not force_full:
            status_ok = existing.get("extract_status") in ("successful", "partial")
            known_sha = str(existing.get("sha256") or "")
            if status_ok and extracted_ok(extract_dir, existing):
                if archive_path.exists() and known_sha:
                    try:
                        if sha256_file(archive_path) == known_sha:
                            stats["skippedUnchanged"] += 1
                            continue
                    except Exception:  # noqa: BLE001
                        pass
                else:
                    # Archive zip not in cache, but manifested extraction was
                    # restored and the URL+SHA identity is recorded: skip.
                    stats["skippedUnchanged"] += 1
                    continue

        # --- Need (re)download or (re)extraction.
        need_download = True
        if existing and not force_full and archive_path.exists():
            known_sha = str(existing.get("sha256") or "")
            if known_sha and sha256_file(archive_path) == known_sha:
                need_download = False
                stats["extractOnly"] += 1
                log(f"{filename}: cached archive sha256 matches manifest; extract only")

        archive_sha = ""
        archive_bytes = 0
        if need_download:
            log(f"{filename}: downloading {url}")
            if not download_with_retries(session, url, archive_path):
                stats["failures"].append({"archive": filename, "url": url, "reason": "download_failed"})
                log(f"  FAILED to download {filename}")
                continue
            stats["downloaded"] += 1
        archive_sha = sha256_file(archive_path)
        archive_bytes = archive_path.stat().st_size
        log(f"{filename}: {archive_bytes} bytes sha256={archive_sha[:16]}...")

        if existing and known_sha_is(existing, archive_sha) and extracted_ok(extract_dir, existing) and not force_full:
            stats["skippedUnchanged"] += 1
            continue

        # Fresh extraction tree (avoid _unique_dest suffix duplicates on re-run).
        if extract_dir.exists():
            shutil.rmtree(extract_dir)
        extract_dir.mkdir(parents=True, exist_ok=True)
        result = extract_archive_safely(archive_path, extract_dir)
        stats["extracted"] += 1
        log(f"  extracted: files={result.files_found} pdfs={result.pdfs_found} "
            f"images={result.images_found} nested={result.nested_archives_found} status={result.status}")

        docs: List[Dict[str, Any]] = []
        for member in result.members:
            if member.local_path.suffix.lower() != ".pdf":
                continue
            entry_stats = pdf_stats(member.local_path)
            docs.append({
                "filename": member.original_filename,
                "member": member.member_path,
                "bytes": member.byte_size,
                "sha256": member.sha256,
                "dup": bool(member.is_duplicate),
                "pages": entry_stats["pages"],
                "text_chars": entry_stats["text_chars"],
            })

        changed_entries[url] = {
            "url": url,
            "filename": filename,
            "type": arch.file_type,
            "reg": arch.regulation,
            "exam": arch.exam_label,
            "branch": arch.branch,
            "page": arch.source_page_url,
            "bytes": archive_bytes,
            "local_bytes": archive_bytes,
            "sha256": archive_sha,
            "extract_status": result.status,
            "files": result.files_found,
            "pdfs": result.pdfs_found,
            "images": result.images_found,
            "nested": result.nested_archives_found,
            "dups": result.duplicates_found,
            "errors": list(result.errors),
            "docs": docs,
        }
        if result.status in ("failed", "corrupt", "password_protected"):
            stats["failures"].append({"archive": filename, "url": url, "reason": f"extract_{result.status}"})

    discovered_urls = {a.source_url for a in bundle.archives}
    stats["noLongerListed"] = sum(1 for u in known_by_url if u not in discovered_urls)

    if changed_entries or not manifest_path.exists():
        merged = dict(known_by_url)
        merged.update(changed_entries)
        new_manifest = {
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "archives": list(merged.values()),
        }
        save_manifest(manifest_path, new_manifest)
        log(f"Manifest updated: {len(new_manifest['archives'])} archives "
            f"({len(changed_entries)} changed/new)")
    else:
        log("Manifest unchanged: no new or changed archives")

    log(f"SUMMARY discovered={stats['discovered']} skipped_unchanged={stats['skippedUnchanged']} "
        f"downloaded={stats['downloaded']} extracted={stats['extracted']} "
        f"extract_only={stats['extractOnly']} failures={len(stats['failures'])} "
        f"no_longer_listed={stats['noLongerListed']}")
    return stats


def known_sha_is(entry: Dict[str, Any], sha: str) -> bool:
    return bool(entry.get("sha256")) and str(entry.get("sha256")) == sha


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Discover and ingest AITAM portal archives incrementally")
    parser.add_argument("--corpus", required=True, help="Corpus dir (archives + x_<stem> extraction trees)")
    parser.add_argument("--manifest", required=True, help="Persistent corpus_manifest.json path")
    parser.add_argument("--force-full", dest="force_full", default=None,
                        help="Reprocess every archive (default: env FORCE_FULL, else false)")
    parser.add_argument("--summary-out", default="", help="Optional JSON summary output path")
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)
    force_full = parse_bool(args.force_full, default=parse_bool(os.getenv("FORCE_FULL"), False))
    stats = ingest(Path(args.corpus), Path(args.manifest), force_full)
    if args.summary_out:
        out = Path(args.summary_out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(stats, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
