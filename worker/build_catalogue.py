"""Build the static AITAM question-paper catalogue from the extracted corpus.

For every question paper this tool:

1. splits the source bundle PDF conservatively (worker.paper_split),
2. classifies the metadata (worker.classifier) without inventing anything,
3. de-duplicates by SHA-256 of the paper text,
4. renders every *original* PDF page to an optimised WebP image + thumbnail,
5. writes a real per-paper PDF,
6. emits ``catalogue.json`` + ``status.json`` for the static search path.

No OCR or AI is used: every page image and PDF is rendered directly from the
real AITAM archive PDF. Pages are never synthesised.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

import pymupdf
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker.classifier import classify_document  # noqa: E402
from worker.paper_split import flat, split_paper_spans  # noqa: E402

CATALOGUE_VERSION = 1
PRINT_LOCK = threading.Lock()


def log(msg: str) -> None:
    with PRINT_LOCK:
        print(msg, flush=True)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def norm_rel(path: str) -> str:
    return path.replace("\\", "/")


@dataclass
class PaperJob:
    paper_id: str
    pdf_path: Path
    pdf_rel: str
    archive_index: Dict[str, Any]
    start: int  # 0-based
    end: int  # 0-based inclusive
    meta: Dict[str, Any]


def load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, path)


def render_page_webp(page: pymupdf.Page, width_px: int, quality: int, dest: Path) -> tuple[int, int, int]:
    zoom = min(3.0, max(0.4, width_px / float(page.rect.width)))
    pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
    img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    dest.parent.mkdir(parents=True, exist_ok=True)
    img.save(dest, "WEBP", quality=quality, method=4)
    return pix.width, pix.height, dest.stat().st_size


def existing_assets_ok(out_dir: Path, paper_id: str, page_count: int) -> bool:
    base = out_dir / "papers" / paper_id
    if not (base / "paper.pdf").exists():
        return False
    for n in range(1, page_count + 1):
        if not (base / f"{n}.webp").exists() or not (base / f"t{n}.webp").exists():
            return False
    return True


def paper_assets_exist(out_dir: Path, paper_id: str) -> bool:
    base = out_dir / "papers" / paper_id
    return (base / "paper.pdf").exists() and any(base.glob("*.webp"))


def process_one(job: PaperJob, out_dir: Path, asset_base: str, page_width: int, thumb_width: int,
                quality: int, thumb_quality: int, reuse: bool) -> Dict[str, Any]:
    """Render one paper (or reuse existing assets) and return its catalogue entry."""
    base = out_dir / "papers" / job.paper_id
    page_count = job.end - job.start + 1
    reused = reuse and existing_assets_ok(out_dir, job.paper_id, page_count)

    if not reused:
        base.mkdir(parents=True, exist_ok=True)
        doc = pymupdf.open(job.pdf_path)
        try:
            sub = pymupdf.open()
            sub.insert_pdf(doc, from_page=job.start, to_page=job.end)
            pdf_tmp = base / "paper.pdf"
            try:
                sub.subset_fonts()
            except Exception:  # noqa: BLE001 - font subsetting is a size optimisation only
                pass
            sub.save(pdf_tmp, garbage=4, deflate=True, clean=True)
            sub.close()

            pages_out = []
            for i in range(page_count):
                page = doc.load_page(job.start + i)
                n = i + 1
                full = base / f"{n}.webp"
                thumb = base / f"t{n}.webp"
                w, h, _ = render_page_webp(page, page_width, quality, full)
                render_page_webp(page, thumb_width, thumb_quality, thumb)
                pages_out.append((n, w, h))
        finally:
            doc.close()
    else:
        pages_out = []
        for n in range(1, page_count + 1):
            full = base / f"{n}.webp"
            try:
                with Image.open(full) as im:
                    pages_out.append((n, im.width, im.height))
            except Exception:  # noqa: BLE001 - dimensions are cosmetic only
                pages_out.append((n, 0, 0))

    entry = dict(job.meta)
    entry["id"] = job.paper_id
    entry["pageCount"] = page_count
    entry["assetDir"] = f"papers/{job.paper_id}"
    entry["downloadUrl"] = f"{asset_base}/{entry['assetDir']}/paper.pdf"
    entry["sourcePageNumberStart"] = job.start + 1
    entry["sourcePageNumberEnd"] = job.end + 1
    entry["sourcePdf"] = job.pdf_rel
    entry["pages"] = [
        {
            "pageNumber": n,
            "sourcePageNumber": job.start + n,
            "width": w,
            "height": h,
            "imageUrl": f"{asset_base}/{entry['assetDir']}/{n}.webp",
            "thumbUrl": f"{asset_base}/{entry['assetDir']}/t{n}.webp",
            "downloadUrl": f"{asset_base}/{entry['assetDir']}/{n}.webp",
        }
        for (n, w, h) in pages_out
    ]
    entry["_reused"] = reused
    return entry


def iter_manifest_docs(corpus: Path, manifest: Dict[str, Any]) -> Iterable[Dict[str, Any]]:
    for a in manifest.get("archives", []):
        stem = Path(a.get("filename", "")).stem
        extract_dir = corpus / f"x_{stem}"
        for d in a.get("docs", []):
            member = d.get("member") or d.get("filename") or ""
            pdf_path = extract_dir / Path(member.replace("/", os.sep))
            yield {
                "archive": a,
                "doc": d,
                "pdf_path": pdf_path,
                "pdf_rel": norm_rel(str(pdf_path.relative_to(corpus))) if pdf_path.exists() else norm_rel(member),
                "archive_stem": stem,
            }


def build(args: argparse.Namespace) -> int:
    corpus = Path(args.corpus).resolve()
    out_dir = Path(args.out).resolve()
    manifest_path = Path(args.manifest).resolve()
    asset_base = args.asset_base.rstrip("/")

    manifest = load_json(manifest_path)
    archives = manifest.get("archives", [])
    log(f"corpus={corpus}")
    log(f"manifest={manifest_path} archives={len(archives)}")
    log(f"out={out_dir} asset_base={asset_base}")

    # Reuse existing catalogue entries (assets already published) when valid.
    old_entries: Dict[str, Dict[str, Any]] = {}
    old_catalogue_path = out_dir / "catalogue.json"
    if old_catalogue_path.exists():
        try:
            old = load_json(old_catalogue_path)
            for p in old.get("papers", []):
                old_entries[p.get("id")] = p
            log(f"loaded existing catalogue with {len(old_entries)} papers")
        except Exception as e:  # noqa: BLE001
            log(f"warning: could not read existing catalogue: {e}")

    archive_meta: List[Dict[str, Any]] = []
    for a in archives:
        archive_meta.append({
            "filename": a.get("filename"),
            "url": a.get("url"),
            "type": a.get("type"),
            "regulation": a.get("reg"),
            "exam": a.get("exam"),
            "branch": a.get("branch"),
            "sourcePageUrl": a.get("page"),
            "bytes": a.get("bytes"),
            "sha256": a.get("sha256"),
            "extractStatus": a.get("extract_status"),
            "pdfs": a.get("pdfs"),
            "images": a.get("images"),
            "nested": a.get("nested"),
            "dups": a.get("dups"),
            "errors": a.get("errors") or [],
        })

    stats_archives = Counter(a.get("extract_status") or "unknown" for a in archives)

    jobs: List[PaperJob] = []
    skips: List[Dict[str, Any]] = []
    failures: List[Dict[str, Any]] = []
    duplicates: List[Dict[str, Any]] = []
    seen_text_hash: Dict[str, str] = {}
    seen_doc_sha: Dict[str, str] = {}

    pdf_total = 0
    pdf_processed = 0
    pdf_deduped = 0
    # pages_scanned counts only unique (non-duplicate) documents that were
    # actually opened. Pages in SHA-duplicate documents are tracked separately
    # so pagesScannedAllPdfMembers reconciles with the raw corpus page total.
    pages_scanned = 0
    pages_in_duplicate_documents = 0
    started = time.time()

    docs = list(iter_manifest_docs(corpus, manifest))
    if args.limit:
        docs = docs[: args.limit]
        log(f"limit active: processing only {len(docs)} PDF docs")

    def duplicate_doc_pages(doc_meta: Dict[str, Any], path: Path) -> int:
        hinted = doc_meta.get("pages")
        if isinstance(hinted, int) and hinted > 0:
            return hinted
        try:
            with pymupdf.open(path) as reopened:
                return int(reopened.page_count)
        except Exception:  # noqa: BLE001 - page count is stats-only
            return 0

    for item_idx, item in enumerate(docs, 1):
        a = item["archive"]
        d = item["doc"]
        pdf_path: Path = item["pdf_path"]
        pdf_rel = item["pdf_rel"]
        sha = d.get("sha256") or ""
        fname = d.get("filename") or pdf_path.name

        if not pdf_path.exists():
            failures.append({"pdf": pdf_rel, "archive": a.get("filename"), "reason": "missing_extracted_file"})
            continue

        pdf_total += 1

        if d.get("dup"):
            pdf_deduped += 1
            pages_in_duplicate_documents += duplicate_doc_pages(d, pdf_path)
            duplicates.append({
                "kind": "document",
                "pdf": pdf_rel,
                "archive": a.get("filename"),
                "sha256": sha,
                "reason": "duplicate_member_content",
            })
            continue

        if sha and sha in seen_doc_sha:
            pdf_deduped += 1
            pages_in_duplicate_documents += duplicate_doc_pages(d, pdf_path)
            duplicates.append({
                "kind": "document",
                "pdf": pdf_rel,
                "archive": a.get("filename"),
                "sha256": sha,
                "duplicateOf": seen_doc_sha[sha],
                "reason": "duplicate_sha256_across_archives",
            })
            continue
        if sha:
            seen_doc_sha[sha] = pdf_rel

        try:
            doc = pymupdf.open(pdf_path)
            try:
                pages_text = [doc.load_page(i).get_text("text") or "" for i in range(doc.page_count)]
            finally:
                doc.close()
        except Exception as e:  # noqa: BLE001
            failures.append({"pdf": pdf_rel, "archive": a.get("filename"), "reason": f"pdf_open_failed: {e}"})
            continue

        pages_scanned += len(pages_text)
        hint = " ".join(
            str(x) for x in (a.get("reg"), a.get("exam"), a.get("branch")) if x
        )
        source_url = a.get("url") or ""
        source_page_url = a.get("page") or ""

        try:
            spans = split_paper_spans(pages_text)
        except Exception as e:  # noqa: BLE001
            failures.append({"pdf": pdf_rel, "archive": a.get("filename"), "reason": f"split_failed: {e}"})
            continue

        doc_papers = 0
        doc_dups = 0
        for span in spans:
            if span.duplicate:
                doc_dups += 1
                duplicates.append({
                    "kind": "paper",
                    "pdf": pdf_rel,
                    "archive": a.get("filename"),
                    "start": span.start + 1,
                    "end": span.end + 1,
                    "code": span.code,
                    "reason": "duplicate_span_in_pdf",
                    "notes": span.notes,
                })
                continue

            span_text = "\n".join(pages_text[span.start: span.end + 1])
            if not flat(span_text):
                skips.append({
                    "pdf": pdf_rel,
                    "archive": a.get("filename"),
                    "pages": [span.start + 1, span.end + 1],
                    "reason": "no_text_layer",
                    "code": span.code,
                    "subject": None,
                })
                continue

            meta = classify_document(
                span_text,
                fname,
                source_url,
                pdf_rel,
                hint,
                0.95,
            )
            if meta.doc_kind != "question_paper":
                skips.append({
                    "pdf": pdf_rel,
                    "archive": a.get("filename"),
                    "pages": [span.start + 1, span.end + 1],
                    "reason": f"doc_kind={meta.doc_kind}",
                    "code": meta.subject_code or span.code,
                    "subject": meta.subject_name,
                })
                continue

            text_hash = sha256_bytes(
                (
                    f"{span.code or ''}|{span.set_label or ''}|"
                    + re.sub(r"\s+", " ", span_text).strip().lower()
                ).encode("utf-8")
            )
            if text_hash in seen_text_hash:
                doc_dups += 1
                duplicates.append({
                    "kind": "paper",
                    "pdf": pdf_rel,
                    "archive": a.get("filename"),
                    "start": span.start + 1,
                    "end": span.end + 1,
                    "code": span.code,
                    "duplicateOf": seen_text_hash[text_hash],
                    "reason": "duplicate_paper_text_sha256",
                })
                continue
            seen_text_hash[text_hash] = pdf_rel

            paper_id = f"qp_{text_hash[:16]}"
            branch_display = meta.branch or "unknown"
            branches = [b for b in (branch_display.split("/") if branch_display not in ("", "unknown", "ALL") else [])]
            entry_meta = {
                "title": meta.title,
                "subjectName": meta.subject_name,
                "subjectCode": meta.subject_code,
                "programme": meta.programme,
                "branch": branch_display,
                "branches": branches,
                "studentYear": meta.student_year,
                "semester": meta.semester,
                "academicYear": meta.academic_year,
                "regulation": meta.regulation,
                "examType": meta.exam_type,
                "examDate": meta.exam_date,
                "set": span.set_label,
                "classificationStatus": meta.status,
                "classificationConfidence": meta.confidence,
                "reviewNotes": meta.conflict_notes,
                "spanNotes": span.notes,
                "originalFilename": fname,
                "archiveFilename": a.get("filename"),
                "sourceUrl": source_url,
                "sourcePageUrl": source_page_url,
            }
            jobs.append(PaperJob(
                paper_id=paper_id,
                pdf_path=pdf_path,
                pdf_rel=pdf_rel,
                archive_index={},
                start=span.start,
                end=span.end,
                meta=entry_meta,
            ))
            doc_papers += 1

        if doc_papers == 0 and not any(s.get("pdf") == pdf_rel for s in skips):
            skips.append({
                "pdf": pdf_rel,
                "archive": a.get("filename"),
                "pages": [1, len(pages_text)],
                "reason": "all_papers_duplicate" if doc_dups else "no_question_paper_spans",
                "code": None,
                "subject": None,
            })

        pdf_processed += 1
        if item_idx % 25 == 0:
            log(
                f"[split {item_idx}/{len(docs)}] papers={len(jobs)} skips={len(skips)} "
                f"dups={len(duplicates)} failures={len(failures)}"
            )

    log(f"split complete in {time.time() - started:.1f}s: papers={len(jobs)} skips={len(skips)}")

    # ---- render assets (parallel) -------------------------------------------------
    rendered: Dict[str, Dict[str, Any]] = {}
    rendered_count = 0
    reuse_count = 0
    asset_bytes = 0
    render_failures = 0
    render_started = time.time()

    def work(job: PaperJob) -> Dict[str, Any]:
        old = old_entries.get(job.paper_id)
        page_count = job.end - job.start + 1
        reuse = existing_assets_ok(out_dir, job.paper_id, page_count)
        entry = process_one(
            job, out_dir, asset_base, args.page_width, args.thumb_width,
            args.quality, args.thumb_quality, reuse,
        )
        # Restore page dimensions from the previous catalogue entry when present.
        if reuse and old:
            old_pages = {p.get("pageNumber"): p for p in old.get("pages", [])}
            for p in entry["pages"]:
                op = old_pages.get(p["pageNumber"])
                if op:
                    p["width"] = op.get("width") or p.get("width") or 0
                    p["height"] = op.get("height") or p.get("height") or 0
        return entry

    max_workers = max(1, args.workers)
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futures = {pool.submit(work, job): job for job in jobs}
        done = 0
        for fut in as_completed(futures):
            job = futures[fut]
            done += 1
            try:
                entry = fut.result()
                reused_flag = entry.pop("_reused", False)
                rendered[entry["id"]] = entry
                if reused_flag:
                    reuse_count += 1
                else:
                    rendered_count += 1
            except Exception as e:  # noqa: BLE001
                render_failures += 1
                failures.append({
                    "pdf": job.pdf_rel,
                    "archive": job.meta.get("archiveFilename"),
                    "start": job.start + 1,
                    "end": job.end + 1,
                    "reason": f"render_failed: {e}",
                })
            if done % 100 == 0:
                log(f"[render {done}/{len(jobs)}] rendered={rendered_count} reused={reuse_count} failed={render_failures}")

    log(f"render complete in {time.time() - render_started:.1f}s: rendered={rendered_count} reused={reuse_count} failed={render_failures}")

    papers = sorted(
        rendered.values(),
        key=lambda p: (
            str(p.get("programme") or ""),
            str(p.get("branch") or ""),
            str(p.get("academicYear") or ""),
            str(p.get("subjectName") or ""),
            str(p.get("id") or ""),
        ),
    )

    # Final session/set de-duplication. The text-hash gate above removes
    # byte-identical papers, but the same paper also reaches the catalogue as
    # a compact question paper AND as a longer solution-annotated rendering
    # (different page counts, sometimes different source PDFs/dates in the
    # filename). Identity is therefore the exam session itself — programme,
    # subject, branch set, academic year, regulation, student-year/semester
    # slot, exam type, exam date and paper SET — never page count or filename.
    # Different sessions, slots or sets are never collapsed. The keeper is the
    # classified, most compact rendering (the actual question paper).
    def _up(value: Any) -> str:
        return str(value or "").strip().upper()

    def _set_key(p: Dict[str, Any]) -> str:
        raw = _up(p.get("set"))
        if not raw or raw == "UNKNOWN":
            return ""
        raw = raw.replace("SET", "").strip(" -_")
        return {"I": "1", "II": "2", "III": "3", "IV": "4", "V": "5"}.get(raw, raw)

    def _identity(p: Dict[str, Any]) -> tuple:
        branch_list = p.get("branches") if isinstance(p.get("branches"), list) else []
        branch_key = "/".join(sorted(_up(b) for b in branch_list if _up(b)))
        if not branch_key:
            branch_key = _up(p.get("branch"))
        return (
            _up(p.get("programme")),
            _up(p.get("subjectCode")) or _up(p.get("subjectName")),
            branch_key,
            _up(p.get("academicYear")),
            _up(p.get("regulation")),
            _up(p.get("studentYear")),
            _up(p.get("semester")),
            _up(p.get("examType")),
            _up(p.get("examDate")),
            _set_key(p),
        )

    def _keeper_rank(p: Dict[str, Any]) -> tuple:
        status_rank = {"classified": 0, "needs_review": 1, "conflicting": 2, "unclassified": 3}.get(
            str(p.get("classificationStatus") or "").lower(), 4
        )
        pages = int(p.get("pageCount") or 0)
        return (
            status_rank,
            pages if pages > 0 else 10 ** 9,
            -float(p.get("classificationConfidence") or 0),
            str(p.get("id") or ""),
        )

    groups: Dict[tuple, List[Dict[str, Any]]] = {}
    for p in papers:
        groups.setdefault(_identity(p), []).append(p)

    deduped_papers: List[Dict[str, Any]] = []
    for group in groups.values():
        if len(group) == 1:
            deduped_papers.append(group[0])
            continue
        keeper = min(group, key=_keeper_rank)
        deduped_papers.append(keeper)
        for p in group:
            if p is keeper:
                continue
            duplicates.append({
                "kind": "paper",
                "pdf": keeper.get("sourcePdf"),
                "archive": keeper.get("archiveFilename"),
                "start": p.get("sourcePageNumberStart"),
                "end": p.get("sourcePageNumberEnd"),
                "code": p.get("subjectCode"),
                "duplicateOf": keeper.get("id"),
                "reason": "duplicate_session_set_identity",
            })
    deduped_papers.sort(
        key=lambda p: (
            str(p.get("programme") or ""),
            str(p.get("branch") or ""),
            str(p.get("academicYear") or ""),
            str(p.get("subjectName") or ""),
            str(p.get("id") or ""),
        )
    )
    if len(deduped_papers) != len(papers):
        log(f"session/set dedupe: {len(papers)} -> {len(deduped_papers)} papers")
    papers = deduped_papers

    # ---- stats -------------------------------------------------------------------
    programme_counts = Counter(p.get("programme") or "unknown" for p in papers)
    regulation_counts = Counter(p.get("regulation") or "unknown" for p in papers)
    branch_counts = Counter(p.get("branch") or "unknown" for p in papers)
    exam_counts = Counter(p.get("examType") or "unknown" for p in papers)
    status_counts = Counter(p.get("classificationStatus") or "unknown" for p in papers)
    year_counts = Counter(p.get("academicYear") or "unknown" for p in papers)
    page_count_total = sum(int(p.get("pageCount") or 0) for p in papers)

    for p in papers:
        asset_dir = out_dir / "papers" / p["id"]
        for f in asset_dir.glob("*"):
            try:
                asset_bytes += f.stat().st_size
            except OSError:
                pass

    stats = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "catalogueVersion": CATALOGUE_VERSION,
        "assetBase": asset_base,
        "archives": {
            "total": len(archives),
            "byStatus": dict(stats_archives),
            "pdfMembers": sum(int(a.get("pdfs") or 0) for a in archives),
            "imageMembers": sum(int(a.get("images") or 0) for a in archives),
            "nestedArchives": sum(int(a.get("nested") or 0) for a in archives),
        },
        "ingestion": {
            "pdfsScanned": pdf_total,
            "pdfsProcessed": pdf_processed,
            "pdfsDeduplicated": pdf_deduped,
            "pagesScanned": pages_scanned,
            "pagesInDuplicateDocuments": pages_in_duplicate_documents,
            "pagesScannedAllPdfMembers": pages_scanned + pages_in_duplicate_documents,
            "papersIndexed": len(papers),
            "pagesIndexed": page_count_total,
            "skippedDocuments": len(skips),
            "duplicatePapers": sum(1 for d in duplicates if d.get("kind") == "paper"),
            "duplicateDocuments": sum(1 for d in duplicates if d.get("kind") == "document"),
            "failures": len(failures),
            "renderFailures": render_failures,
            "assetsReused": reuse_count,
            "assetsRendered": rendered_count,
        },
        "classification": {
            "byStatus": dict(status_counts),
            "byProgramme": dict(programme_counts),
            "byRegulation": dict(regulation_counts),
            "byBranch": dict(branch_counts),
            "byExamType": dict(exam_counts),
            "byAcademicYear": dict(year_counts),
        },
        "assets": {
            "papers": len(papers),
            "pageImages": page_count_total,
            "thumbnails": page_count_total,
            "pdfs": len(papers),
            "totalBytes": asset_bytes,
        },
    }

    catalogue = {
        "version": CATALOGUE_VERSION,
        "generatedAt": stats["generatedAt"],
        "assetBase": asset_base,
        "stats": stats,
        "archives": archive_meta,
        "papers": papers,
        "skips": skips,
        "duplicates": duplicates,
        "failures": failures,
    }

    atomic_write_json(out_dir / "catalogue.json", catalogue)
    atomic_write_json(out_dir / "status.json", {
        "generatedAt": stats["generatedAt"],
        "assetBase": asset_base,
        "stats": stats,
        "skips": skips,
        "duplicates": duplicates,
        "failures": failures,
    })
    (out_dir / ".nojekyll").write_text("", encoding="utf-8")

    if args.data_copy:
        data_copy = Path(args.data_copy).resolve()
        data_copy.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_json(data_copy, catalogue)
        log(f"copied catalogue to {data_copy}")

    if args.summary:
        summary_path = Path(args.summary).resolve()
        atomic_write_json(summary_path, stats)

    log(
        f"DONE papers={len(papers)} pages={page_count_total} assets={asset_bytes / (1024*1024):.1f}MB "
        f"skips={len(skips)} dups={len(duplicates)} failures={len(failures)}"
    )
    log(f"status: {json.dumps(stats['classification']['byStatus'], ensure_ascii=False)}")
    log(f"programme: {json.dumps(stats['classification']['byProgramme'], ensure_ascii=False)}")
    return 0


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Build the static AITAM question paper catalogue")
    parser.add_argument("--corpus", required=True, help="Extracted corpus root (contains x_<archive> folders)")
    parser.add_argument("--manifest", required=True, help="corpus_manifest.json from the archive ingester")
    parser.add_argument("--out", required=True, help="Output root for catalogue.json + papers/ assets")
    parser.add_argument("--asset-base", default="https://sashi299.github.io/aitam-qp-data")
    parser.add_argument("--page-width", type=int, default=1000)
    parser.add_argument("--thumb-width", type=int, default=260)
    parser.add_argument("--quality", type=int, default=70)
    parser.add_argument("--thumb-quality", type=int, default=60)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--limit", type=int, default=0, help="Process only the first N PDF docs (testing)")
    parser.add_argument("--data-copy", default="", help="Also write the catalogue JSON to this repo path")
    parser.add_argument("--summary", default="", help="Write a compact stats JSON here")
    return parser.parse_args(argv)


if __name__ == "__main__":
    raise SystemExit(build(parse_args()))
