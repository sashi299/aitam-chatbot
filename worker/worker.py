"""Standalone resumable, retryable, idempotent Windows/Linux Document Processing Worker.

CLI commands:
  python -m worker discover [--no-probe]
  python -m worker process-one [--archive-id ID | --url URL]
  python -m worker process-all [--limit N] [--max-minutes M]
  python -m worker retry-failed [--include-dead-letter] [--limit N]
  python -m worker reprocess --doc-id ID [--doc-id ID2 ...]
  python -m worker status
  python -m worker serve
"""

import argparse
import json
import logging
import os
import signal
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional

import psycopg
import requests
from psycopg.rows import dict_row

from .archive_utils import extract_archive_safely, guess_mime, sha256_bytes, sha256_file
from .classifier import classify_document
from .discovery import discover_aitam_sources
from .pdf_ocr import process_image_file, process_pdf_file, slice_pdf_bytes, split_pdf_paper_ranges
from .r2_storage import R2Storage, archive_key, original_doc_key, page_image_key, page_thumb_key

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
log = logging.getLogger("aitam.worker")

SHUTDOWN = threading.Event()


def _load_dotenv() -> None:
    """Load repo .env if present (never overwriting already-set env vars)."""
    env_path = Path(__file__).resolve().parent.parent / ".env"
    if not env_path.exists():
        return
    for raw in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip())


def _install_signal_handlers() -> None:
    def _handle(signum, _frame):
        log.info("Received signal %s; finishing current step cleanly...", signum)
        SHUTDOWN.set()

    signal.signal(signal.SIGTERM, _handle)
    signal.signal(signal.SIGINT, _handle)


class _HealthHandler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        if self.path in ("/health", "/"):
            body = json.dumps({"status": "ok", "shutting_down": SHUTDOWN.is_set()}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, _fmt, *_args):
        return


def _start_optional_health_server() -> None:
    port_raw = os.getenv("WORKER_HEALTH_PORT", "").strip()
    if not port_raw:
        return
    port = int(port_raw)
    server = HTTPServer(("0.0.0.0", port), _HealthHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    log.info("Health endpoint listening on :%d/health", port)


def _download_file(url: str, dest: Path, max_mb: int) -> None:
    max_bytes = max_mb * 1024 * 1024
    with requests.get(url, timeout=(15, 90), stream=True, headers={"User-Agent": "AITAM-Worker/2.0"}) as r:
        r.raise_for_status()
        cl = int(r.headers.get("content-length") or 0)
        if cl > max_bytes:
            raise ValueError(f"Download exceeds limit ({cl} > {max_bytes} bytes)")
        written = 0
        with open(dest, "wb") as out:
            for chunk in r.iter_content(chunk_size=65536):
                if SHUTDOWN.is_set():
                    raise InterruptedError("Worker shutting down mid-download")
                if not chunk:
                    continue
                written += len(chunk)
                if written > max_bytes:
                    raise ValueError(f"Streamed download exceeded limit ({max_bytes} bytes)")
                out.write(chunk)


def _store_and_index_member(
    conn: psycopg.Connection,
    r2: R2Storage,
    local_path: Path,
    source_url: str,
    source_page_url: Optional[str],
    original_filename: str,
    archive_id: Optional[int],
    archive_member_path: Optional[str],
    source_hint: str,
    is_duplicate_in_archive: bool = False,
) -> List[int]:
    ext = local_path.suffix.lower() or ".pdf"
    mime = guess_mime(ext)
    raw_bytes = local_path.read_bytes()
    file_sha = sha256_bytes(raw_bytes)

    if ext == ".pdf":
        media = process_pdf_file(local_path)
        paper_ranges = split_pdf_paper_ranges(media.pages) or [(0, max(0, len(media.pages) - 1), False)]
    else:
        media = process_image_file(local_path)
        paper_ranges = [(0, 0, False)]

    if len(paper_ranges) > 1 and ext == ".pdf":
        r2.put_bytes(original_doc_key(file_sha, original_filename, ext), raw_bytes, mime)

    created_ids: List[int] = []
    for st_idx, en_idx, _is_eval in paper_ranges:
        slice_pages = media.pages[st_idx : en_idx + 1]
        if not slice_pages:
            continue
        if len(paper_ranges) > 1 and ext == ".pdf":
            slice_bytes = slice_pdf_bytes(local_path, st_idx, en_idx)
            slice_sha = sha256_bytes(slice_bytes)
            slice_fname = f"{Path(original_filename).stem}_p{st_idx + 1}-{en_idx + 1}.pdf"
            member_key = f"{archive_member_path or original_filename}#p{st_idx + 1}-{en_idx + 1}"
        else:
            slice_bytes = raw_bytes
            slice_sha = file_sha
            slice_fname = original_filename
            member_key = archive_member_path

        orig_key = original_doc_key(slice_sha, slice_fname, ext)
        r2.put_bytes(orig_key, slice_bytes, mime)

        slice_text = "\n\n".join(p.ocr_text for p in slice_pages if p.ocr_text).strip()
        slice_conf = round(sum(p.ocr_confidence for p in slice_pages) / len(slice_pages), 3)
        cls = classify_document(
            ocr_text=slice_text,
            original_filename=slice_fname,
            source_url=source_url,
            archive_member_path=member_key or "",
            source_hint=source_hint,
            ocr_confidence=slice_conf,
        )

        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                select id from public.documents
                where sha256 = %s and is_deleted = false
                  and not (source_url = %s and coalesce(archive_member_path, '') = coalesce(%s, ''))
                order by id asc limit 1
                """,
                (slice_sha, source_url, member_key or ""),
            )
            dup_row = cur.fetchone()
        is_dup = is_duplicate_in_archive or (dup_row is not None)
        dup_of_id = dup_row["id"] if dup_row else None

        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                insert into public.documents (
                  archive_id, doc_kind, original_filename, archive_member_path, source_page_url, source_url,
                  r2_original_key, mime_type, sha256, byte_size,
                  programme, branch, academic_year, regulation, student_year, semester, exam_type,
                  subject_name, subject_code, exam_date, title, page_count,
                  ocr_text, ocr_confidence, classification_confidence, classification_status, conflict_notes,
                  is_duplicate, duplicate_of_id, metadata_source
                ) values (
                  %s, %s, %s, %s, %s, %s,
                  %s, %s, %s, %s,
                  %s, %s, %s, %s, %s, %s, %s,
                  %s, %s, %s, %s, %s,
                  %s, %s, %s, %s, %s,
                  %s, %s, 'auto'
                )
                on conflict (source_url, coalesce(archive_member_path, ''))
                do update set
                  archive_id = coalesce(excluded.archive_id, public.documents.archive_id),
                  r2_original_key = excluded.r2_original_key,
                  sha256 = excluded.sha256,
                  byte_size = excluded.byte_size,
                  page_count = excluded.page_count,
                  ocr_text = excluded.ocr_text,
                  ocr_confidence = excluded.ocr_confidence,
                  classification_confidence = case when public.documents.metadata_source = 'admin' then public.documents.classification_confidence else excluded.classification_confidence end,
                  classification_status = case when public.documents.metadata_source = 'admin' then public.documents.classification_status else excluded.classification_status end,
                  programme = case when public.documents.metadata_source = 'admin' then public.documents.programme else excluded.programme end,
                  branch = case when public.documents.metadata_source = 'admin' then public.documents.branch else excluded.branch end,
                  academic_year = case when public.documents.metadata_source = 'admin' then public.documents.academic_year else excluded.academic_year end,
                  regulation = case when public.documents.metadata_source = 'admin' then public.documents.regulation else excluded.regulation end,
                  student_year = case when public.documents.metadata_source = 'admin' then public.documents.student_year else excluded.student_year end,
                  semester = case when public.documents.metadata_source = 'admin' then public.documents.semester else excluded.semester end,
                  exam_type = case when public.documents.metadata_source = 'admin' then public.documents.exam_type else excluded.exam_type end,
                  subject_name = case when public.documents.metadata_source = 'admin' then public.documents.subject_name else excluded.subject_name end,
                  subject_code = case when public.documents.metadata_source = 'admin' then public.documents.subject_code else excluded.subject_code end,
                  exam_date = case when public.documents.metadata_source = 'admin' then public.documents.exam_date else excluded.exam_date end,
                  title = case when public.documents.metadata_source = 'admin' then public.documents.title else excluded.title end,
                  conflict_notes = excluded.conflict_notes,
                  updated_at = now()
                returning id
                """,
                (
                    archive_id, cls.doc_kind, slice_fname, member_key, source_page_url, source_url,
                    orig_key, mime, slice_sha, len(slice_bytes),
                    cls.programme, cls.branch, cls.academic_year, cls.regulation, cls.student_year, cls.semester, cls.exam_type,
                    cls.subject_name, cls.subject_code, cls.exam_date, cls.title, len(slice_pages),
                    slice_text, slice_conf, cls.confidence, cls.status, cls.conflict_notes,
                    is_dup if dup_of_id else False, dup_of_id if dup_of_id else None,
                ),
            )
            doc_id = cur.fetchone()["id"]
            created_ids.append(doc_id)

            for local_pnum, page in enumerate(slice_pages, start=1):
                p_key = page_image_key(slice_sha, local_pnum, "png")
                t_key = page_thumb_key(slice_sha, local_pnum, "jpg")
                r2.put_bytes(p_key, page.png_bytes, "image/png")
                r2.put_bytes(t_key, page.thumb_bytes, "image/jpeg")
                cur.execute(
                    """
                    insert into public.document_pages (
                      document_id, page_number, r2_image_key, r2_thumb_key,
                      width, height, mime_type, byte_size, ocr_text, ocr_confidence
                    ) values (%s, %s, %s, %s, %s, %s, 'image/png', %s, %s, %s)
                    on conflict (document_id, page_number)
                    do update set
                      r2_image_key = excluded.r2_image_key,
                      r2_thumb_key = excluded.r2_thumb_key,
                      width = excluded.width,
                      height = excluded.height,
                      byte_size = excluded.byte_size,
                      ocr_text = excluded.ocr_text,
                      ocr_confidence = excluded.ocr_confidence
                    """,
                    (
                        doc_id, local_pnum, p_key, t_key,
                        page.width, page.height, len(page.png_bytes), page.ocr_text, page.ocr_confidence,
                    ),
                )
    conn.commit()
    return created_ids


def handle_discover_site(conn: psycopg.Connection, probe_links: bool = True) -> Dict[str, int]:
    bundle = discover_aitam_sources(probe_links=probe_links, max_pages=80)
    with conn.cursor() as cur:
        for ql in bundle.quick_links:
            cur.execute(
                """
                insert into public.quick_links (
                  label, category, source_page_url, destination_url, final_url, http_status,
                  redirect_count, link_kind, requires_auth, verification_blocked, is_outdated,
                  outdated_reason, notes, last_checked_at
                ) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                on conflict (source_page_url, destination_url)
                do update set
                  label = excluded.label, final_url = excluded.final_url, http_status = excluded.http_status,
                  redirect_count = excluded.redirect_count, requires_auth = excluded.requires_auth,
                  verification_blocked = excluded.verification_blocked, is_outdated = excluded.is_outdated,
                  outdated_reason = excluded.outdated_reason, notes = excluded.notes, last_checked_at = now()
                """,
                (
                    ql.label, ql.category, ql.source_page_url, ql.destination_url, ql.final_url,
                    ql.http_status, ql.redirect_count, ql.link_kind, ql.requires_auth,
                    ql.verification_blocked, ql.is_outdated, ql.outdated_reason, ql.notes,
                ),
            )

        for arch in bundle.archives:
            cur.execute(
                """
                insert into public.archives (
                  source_url, original_filename, source_page_url, programme, branch,
                  academic_year, regulation, semester, exam_type, exam_label, file_type, last_checked_at
                ) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                on conflict (source_url)
                do update set
                  exam_label = coalesce(excluded.exam_label, public.archives.exam_label),
                  last_checked_at = now()
                returning id
                """,
                (
                    arch.source_url, arch.original_filename, arch.source_page_url, arch.programme,
                    arch.branch, arch.academic_year, arch.regulation, arch.semester, arch.exam_type,
                    arch.exam_label, arch.file_type,
                ),
            )
            arch_id = cur.fetchone()[0]
            cur.execute(
                """
                insert into public.processing_jobs (job_type, dedup_key, archive_id, target_url, priority)
                values ('process_archive', %s, %s, %s, 20)
                on conflict (dedup_key) do nothing
                """,
                (f"archive:{arch.source_url}", arch_id, arch.source_url),
            )
    conn.commit()
    stats = {
        "pages_crawled": bundle.pages_crawled,
        "archives_discovered": len(bundle.archives),
        "direct_docs": len(bundle.direct_doc_urls),
        "quick_links": len(bundle.quick_links),
    }
    log.info("Discovery complete: %s", stats)
    return stats


def handle_process_archive(conn: psycopg.Connection, r2: R2Storage, job: Dict[str, Any]) -> None:
    archive_id = job.get("archive_id")
    target_url = job.get("target_url")
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("select * from public.archives where id = %s", (archive_id,))
        arch = cur.fetchone()
    if not arch:
        raise ValueError(f"Archive id {archive_id} not found")

    url = target_url or arch["source_url"]
    hint = " ".join(
        str(arch.get(k) or "") for k in ("regulation", "programme", "branch", "academic_year", "exam_type", "exam_label")
        if arch.get(k) and arch.get(k) != "unknown"
    )
    scratch_base = os.getenv("WORKER_TMP_DIR", "").strip()
    scratch_root = Path(scratch_base) if scratch_base else None
    if scratch_root:
        scratch_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=str(scratch_root) if scratch_root else None) as tmpdir:
        tmp_path = Path(tmpdir)
        local_arch = tmp_path / arch["original_filename"]

        if arch.get("r2_key") and r2.exists(arch["r2_key"]):
            local_arch.write_bytes(r2.get_bytes(arch["r2_key"]))
        else:
            try:
                _download_file(url, local_arch, max_mb=int(os.getenv("WORKER_MAX_ARCHIVE_MB", "100")))
            except Exception as exc:
                with conn.cursor() as cur:
                    cur.execute(
                        "update public.archives set download_status = 'failed', error_message = %s, last_checked_at = now() where id = %s",
                        (str(exc)[:500], archive_id),
                    )
                conn.commit()
                raise
            arch_sha = sha256_file(local_arch)
            a_key = archive_key(arch_sha, arch["original_filename"])
            r2.put_bytes(a_key, local_arch.read_bytes(), "application/octet-stream")
            with conn.cursor() as cur:
                cur.execute(
                    """
                    update public.archives
                    set sha256 = %s, byte_size = %s, r2_key = %s, download_status = 'downloaded'
                    where id = %s
                    """,
                    (arch_sha, local_arch.stat().st_size, a_key, archive_id),
                )
            conn.commit()

        extract_dir = tmp_path / "extracted"
        res = extract_archive_safely(local_arch, extract_dir)
        unclassified = 0
        for m in res.members:
            if SHUTDOWN.is_set():
                raise InterruptedError("Shutdown requested during member ingestion")
            doc_ids = _store_and_index_member(
                conn=conn,
                r2=r2,
                local_path=m.local_path,
                source_url=url,
                source_page_url=arch.get("source_page_url"),
                original_filename=m.original_filename,
                archive_id=archive_id,
                archive_member_path=m.member_path,
                source_hint=hint,
                is_duplicate_in_archive=m.is_duplicate,
            )
            if doc_ids:
                with conn.cursor(row_factory=dict_row) as cur:
                    cur.execute(
                        "select count(*) as cnt from public.documents where id = any(%s) and classification_status in ('unclassified', 'needs_review', 'conflicting')",
                        (doc_ids,),
                    )
                    unclassified += int(cur.fetchone()["cnt"] or 0)

        with conn.cursor() as cur:
            cur.execute(
                """
                update public.archives
                set extraction_status = %s, files_found = %s, pdfs_found = %s, images_found = %s,
                    duplicates_found = %s, unclassified_count = %s,
                    error_message = %s, last_checked_at = now()
                where id = %s
                """,
                (
                    res.status, res.files_found, res.pdfs_found, res.images_found,
                    res.duplicates_found, unclassified,
                    "; ".join(res.errors[:10]) if res.errors else None,
                    archive_id,
                ),
            )
        conn.commit()
        log.info(
            "Archive %s (%s): status=%s files=%d pdfs=%d imgs=%d dups=%d review=%d",
            archive_id, arch["original_filename"], res.status,
            res.files_found, res.pdfs_found, res.images_found, res.duplicates_found, unclassified,
        )


def handle_reprocess_document(conn: psycopg.Connection, r2: R2Storage, doc_id: int) -> List[int]:
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("select * from public.documents where id = %s", (doc_id,))
        doc = cur.fetchone()
    if not doc or not doc.get("r2_original_key"):
        raise ValueError(f"Document {doc_id} missing R2 original key")
    with tempfile.TemporaryDirectory() as tmpdir:
        local = Path(tmpdir) / (doc["original_filename"] or "document.pdf")
        local.write_bytes(r2.get_bytes(doc["r2_original_key"]))
        return _store_and_index_member(
            conn=conn,
            r2=r2,
            local_path=local,
            source_url=doc["source_url"],
            source_page_url=doc.get("source_page_url"),
            original_filename=doc["original_filename"],
            archive_id=doc.get("archive_id"),
            archive_member_path=doc.get("archive_member_path"),
            source_hint=doc.get("title") or "",
        )


def handle_process_upload(conn: psycopg.Connection, r2: R2Storage, job: Dict[str, Any]) -> None:
    payload = job.get("payload") or {}
    r2_key = payload.get("r2Key")
    filename = payload.get("filename") or Path(r2_key or "upload.pdf").name
    if not r2_key:
        raise ValueError("process_upload job missing payload.r2Key")
    ext = Path(filename).suffix.lower()
    raw = r2.get_bytes(r2_key)
    file_sha = sha256_bytes(raw)

    with tempfile.TemporaryDirectory() as tmpdir:
        local = Path(tmpdir) / filename
        local.write_bytes(raw)
        if ext in (".zip", ".rar"):
            with conn.cursor(row_factory=dict_row) as cur:
                cur.execute(
                    """
                    insert into public.archives (
                      source_url, original_filename, file_type, sha256, byte_size, r2_key, download_status
                    ) values (%s, %s, %s, %s, %s, %s, 'downloaded')
                    on conflict (source_url) do update set sha256 = excluded.sha256, r2_key = excluded.r2_key
                    returning id
                    """,
                    (f"r2://{r2_key}", filename, ext.lstrip("."), file_sha, len(raw), r2_key),
                )
                arch_id = cur.fetchone()["id"]
            conn.commit()
            handle_process_archive(conn, r2, {"archive_id": arch_id, "target_url": f"r2://{r2_key}"})
        else:
            _store_and_index_member(
                conn=conn,
                r2=r2,
                local_path=local,
                source_url=f"r2://{r2_key}",
                source_page_url="admin-upload",
                original_filename=filename,
                archive_id=None,
                archive_member_path=None,
                source_hint=payload.get("hint", ""),
            )


def claim_next_job(conn: psycopg.Connection, worker_id: str) -> Optional[Dict[str, Any]]:
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            update public.processing_jobs
            set status = 'running', locked_by = %s, locked_at = now(), attempts = attempts + 1
            where id = (
              select id from public.processing_jobs
              where status = 'pending' and run_after <= now()
              order by priority asc, created_at asc
              limit 1
              for update skip locked
            )
            returning *
            """,
            (worker_id,),
        )
        row = cur.fetchone()
    conn.commit()
    return row


def execute_job(conn: psycopg.Connection, r2: R2Storage, job: Dict[str, Any]) -> None:
    jtype = job["job_type"]
    try:
        if jtype == "discover_site":
            handle_discover_site(conn, probe_links=True)
        elif jtype == "process_archive":
            handle_process_archive(conn, r2, job)
        elif jtype == "reprocess_document":
            handle_reprocess_document(conn, r2, int(job["document_id"]))
        elif jtype == "process_upload":
            handle_process_upload(conn, r2, job)
        else:
            raise ValueError(f"Unsupported job_type: {jtype}")

        with conn.cursor() as cur:
            cur.execute(
                "update public.processing_jobs set status = 'completed', completed_at = now(), last_error = null where id = %s",
                (job["id"],),
            )
        conn.commit()
    except Exception as exc:
        conn.rollback()
        err_msg = str(exc)[:1000]
        log.exception("Job %s (%s) failed: %s", job["id"], jtype, err_msg)
        next_status = "pending" if job["attempts"] < job["max_attempts"] else "dead_letter"
        backoff_sec = 60 * (2 ** max(0, job["attempts"] - 1))
        with conn.cursor() as cur:
            cur.execute(
                """
                update public.processing_jobs
                set status = %s, last_error = %s,
                    run_after = now() + (%s || ' seconds')::interval
                where id = %s
                """,
                (next_status, err_msg, str(backoff_sec), job["id"]),
            )
        conn.commit()


def _require_db_and_r2() -> tuple[str, R2Storage]:
    db_url = os.getenv("DATABASE_URL", "").strip()
    if not db_url:
        raise RuntimeError("DATABASE_URL is not configured in .env or environment")
    r2 = R2Storage()
    if not r2.is_configured:
        raise RuntimeError("Cloudflare R2 credentials missing (R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY)")
    return db_url, r2


def cmd_status() -> int:
    db_url = os.getenv("DATABASE_URL", "").strip()
    if not db_url:
        print("DATABASE_URL not set.", file=sys.stderr)
        return 1
    with psycopg.connect(db_url, row_factory=dict_row) as conn, conn.cursor() as cur:
        cur.execute("""
            select
              count(*) as total_archives,
              count(*) filter (where download_status = 'downloaded') as downloaded,
              count(*) filter (where extraction_status in ('successful','partial')) as extracted,
              coalesce(sum(pdfs_found), 0) as pdfs_found,
              coalesce(sum(images_found), 0) as images_found,
              coalesce(sum(duplicates_found), 0) as archive_dups
            from public.archives
        """)
        a = cur.fetchone()
        cur.execute("""
            select
              count(*) filter (where is_deleted = false) as docs_total,
              count(*) filter (where is_deleted = false and doc_kind = 'question_paper') as qps_total,
              count(*) filter (where is_deleted = false and classification_status = 'classified') as classified,
              count(*) filter (where is_deleted = false and classification_status in ('unclassified','needs_review','conflicting')) as needs_review,
              count(*) filter (where is_deleted = false and is_duplicate = true) as duplicates
            from public.documents
        """)
        d = cur.fetchone()
        cur.execute("select status, count(*) as c from public.processing_jobs group by status order by status")
        jobs = {r["status"]: r["c"] for r in cur.fetchall()}
        cur.execute("select count(*) as c from public.quick_links")
        ql = cur.fetchone()["c"]
        print(json.dumps({"archives": a, "documents": d, "jobs": jobs, "quick_links": ql}, indent=2, default=str))
    return 0


def cmd_discover(probe_links: bool) -> int:
    db_url = os.getenv("DATABASE_URL", "").strip()
    if not db_url:
        print("DATABASE_URL not set.", file=sys.stderr)
        return 1
    with psycopg.connect(db_url, autocommit=False) as conn:
        stats = handle_discover_site(conn, probe_links=probe_links)
        print(json.dumps(stats, indent=2))
    return 0


def cmd_process_one(archive_id: Optional[int], url: Optional[str]) -> int:
    db_url, r2 = _require_db_and_r2()
    with psycopg.connect(db_url, autocommit=False, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            if archive_id:
                cur.execute("select * from public.archives where id = %s", (archive_id,))
            elif url:
                cur.execute("select * from public.archives where source_url = %s", (url,))
            else:
                cur.execute(
                    "select * from public.archives where extraction_status in ('pending','failed','partial') order by id asc limit 1"
                )
            arch = cur.fetchone()
        if not arch:
            print("No matching archive found (run `python -m worker discover` first).", file=sys.stderr)
            return 1
        job = {"id": 0, "job_type": "process_archive", "archive_id": arch["id"], "target_url": arch["source_url"], "attempts": 1, "max_attempts": 1}
        handle_process_archive(conn, r2, job)
        with conn.cursor() as cur:
            cur.execute(
                "update public.processing_jobs set status = 'completed', completed_at = now(), last_error = null where archive_id = %s and job_type = 'process_archive' and status = 'pending'",
                (arch["id"],),
            )
        conn.commit()
    return 0


def cmd_process_all(limit: int, max_minutes: int) -> int:
    db_url, r2 = _require_db_and_r2()
    worker_id = os.getenv("WORKER_ID", f"local-{os.getpid()}")
    deadline = time.monotonic() + (max_minutes * 60) if max_minutes > 0 else None
    processed = 0

    with psycopg.connect(db_url, autocommit=False) as conn:
        # Recover stale 'running' jobs older than 15 minutes from prior interrupted laptop runs
        with conn.cursor() as cur:
            cur.execute(
                """
                update public.processing_jobs
                set status = 'pending', locked_by = null, locked_at = null
                where status = 'running' and locked_at < now() - interval '15 minutes'
                """
            )
        conn.commit()

        while not SHUTDOWN.is_set():
            if limit > 0 and processed >= limit:
                break
            if deadline is not None and time.monotonic() >= deadline:
                log.info("Reached max-minutes (%d); stopping cleanly for resume.", max_minutes)
                break
            job = claim_next_job(conn, worker_id)
            if not job:
                break
            execute_job(conn, r2, job)
            processed += 1
    log.info("Batch finished (%d jobs processed).", processed)
    return 0


def cmd_retry_failed(include_dead_letter: bool, limit: int) -> int:
    db_url = os.getenv("DATABASE_URL", "").strip()
    if not db_url:
        print("DATABASE_URL not set.", file=sys.stderr)
        return 1
    statuses = ("failed", "dead_letter") if include_dead_letter else ("failed",)
    with psycopg.connect(db_url, autocommit=False) as conn, conn.cursor() as cur:
        cur.execute(
            """
            update public.processing_jobs
            set status = 'pending', attempts = 0, run_after = now(), last_error = null
            where status = any(%s)
            """,
            (list(statuses),),
        )
        reset_count = cur.rowcount
        conn.commit()
    log.info("Reset %d failed job(s) back to pending.", reset_count)
    return cmd_process_all(limit=limit, max_minutes=0)


def cmd_reprocess(doc_ids: List[int]) -> int:
    db_url, r2 = _require_db_and_r2()
    with psycopg.connect(db_url, autocommit=False) as conn:
        for did in doc_ids:
            ids = handle_reprocess_document(conn, r2, did)
            log.info("Reprocessed document #%d -> indexed IDs %s", did, ids)
    return 0


def cmd_serve() -> int:
    _start_optional_health_server()
    db_url = os.getenv("DATABASE_URL", "").strip()
    if not db_url:
        log.error("DATABASE_URL not set; waiting until shutdown.")
        while not SHUTDOWN.is_set():
            SHUTDOWN.wait(30)
        return 1

    r2 = R2Storage()
    worker_id = os.getenv("WORKER_ID", f"local-{os.getpid()}")
    base_sleep = int(os.getenv("WORKER_POLL_INTERVAL_SEC", "10"))
    max_sleep = int(os.getenv("WORKER_IDLE_MAX_SLEEP_SEC", "60"))
    idle_sleep = base_sleep

    log.info("Worker %s serving queue (R2 configured=%s)", worker_id, r2.is_configured)
    while not SHUTDOWN.is_set():
        try:
            with psycopg.connect(db_url, autocommit=False) as conn:
                job = claim_next_job(conn, worker_id)
                if not job:
                    SHUTDOWN.wait(idle_sleep)
                    idle_sleep = min(max_sleep, idle_sleep * 2)
                    continue
                idle_sleep = base_sleep
                execute_job(conn, r2, job)
        except Exception as exc:
            log.exception("Worker loop error: %s", exc)
            SHUTDOWN.wait(min(max_sleep, 15))
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="python -m worker", description="AITAM Document & Question Paper Worker CLI")
    sub = p.add_subparsers(dest="command", required=True)

    d = sub.add_parser("discover", help="Crawl AITAM site & Quick Links and enqueue ZIP/RAR archives")
    d.add_argument("--no-probe", action="store_true", help="Skip HTTP HEAD/GET link verification")

    one = sub.add_parser("process-one", help="Process one archive end-to-end into R2 and Supabase")
    one.add_argument("--archive-id", type=int, help="Specific archives.id to process")
    one.add_argument("--url", type=str, help="Specific archive URL to process")

    all_p = sub.add_parser("process-all", help="Batch-process pending queued jobs resumably")
    all_p.add_argument("--limit", type=int, default=0, help="Max jobs in this run (0 = all)")
    all_p.add_argument("--max-minutes", type=int, default=0, help="Soft time budget in minutes before clean stop")

    rf = sub.add_parser("retry-failed", help="Reset failed/dead-letter jobs and process them")
    rf.add_argument("--include-dead-letter", action="store_true", help="Also retry dead_letter jobs")
    rf.add_argument("--limit", type=int, default=0, help="Max jobs in this run (0 = all)")

    rep = sub.add_parser("reprocess", help="Reprocess selected document IDs directly from R2")
    rep.add_argument("--doc-id", type=int, action="append", required=True, help="Document ID(s) to reprocess")

    sub.add_parser("status", help="Show archive, paper, queue, and quick-link counts from PostgreSQL")
    sub.add_parser("serve", help="Run continuous polling loop with exponential backoff")
    return p


def main(argv: Optional[List[str]] = None) -> int:
    _load_dotenv()
    _install_signal_handlers()
    args = build_parser().parse_args(argv)

    if args.command == "discover":
        return cmd_discover(probe_links=not args.no_probe)
    if args.command == "process-one":
        return cmd_process_one(archive_id=args.archive_id, url=args.url)
    if args.command == "process-all":
        return cmd_process_all(limit=args.limit, max_minutes=args.max_minutes)
    if args.command == "retry-failed":
        return cmd_retry_failed(include_dead_letter=args.include_dead_letter, limit=args.limit)
    if args.command == "reprocess":
        return cmd_reprocess(doc_ids=args.doc_id)
    if args.command == "status":
        return cmd_status()
    if args.command == "serve":
        return cmd_serve()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
