"""Persistent Railway Docker Worker for AITAM document & archive processing.

Uses PostgreSQL FOR UPDATE SKIP LOCKED job claiming, adaptive idle sleep backoff,
private Cloudflare R2 object storage, ephemeral local scratch cleanup,
and graceful SIGTERM/SIGINT shutdown + HTTP /health endpoint.
"""

import json
import logging
import os
import shutil
import signal
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any, Dict, Optional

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


def _install_signal_handlers() -> None:
    def _handle(signum, _frame):
        log.info("Received signal %s; initiating graceful shutdown...", signum)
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


def start_health_server() -> None:
    port = int(os.getenv("WORKER_HEALTH_PORT", os.getenv("PORT", "8080")))
    server = HTTPServer(("0.0.0.0", port), _HealthHandler)
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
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
) -> list[int]:
    ext = local_path.suffix.lower() or ".pdf"
    mime = guess_mime(ext)
    raw_bytes = local_path.read_bytes()
    file_sha = sha256_bytes(raw_bytes)

    # Render page images + thumbnails + extract text / Vision OCR
    if ext == ".pdf":
        media = process_pdf_file(local_path)
        paper_ranges = split_pdf_paper_ranges(media.pages) or [(0, max(0, len(media.pages) - 1), False)]
    else:
        media = process_image_file(local_path)
        paper_ranges = [(0, 0, False)]

    # Always store raw parent file in R2 if multi-paper, otherwise store each individual sliced paper cleanly
    if len(paper_ranges) > 1 and ext == ".pdf":
        r2.put_bytes(original_doc_key(file_sha, original_filename, ext), raw_bytes, mime)

    created_ids: list[int] = []
    for slice_idx, (st_idx, en_idx, _is_eval) in enumerate(paper_ranges):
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
                "select id from public.documents where sha256 = %s and is_deleted = false order by id asc limit 1",
                (slice_sha,),
            )
            dup_row = cur.fetchone()
        is_dup = is_duplicate_in_archive or (dup_row is not None and dup_row["id"] is not None)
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


def handle_discover_site(conn: psycopg.Connection, job: Dict[str, Any]) -> None:
    log.info("Running site & archive discovery (job %s)", job["id"])
    bundle = discover_aitam_sources(probe_links=True, max_pages=80)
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
    log.info("Discovery enqueued %d archives and %d quick links", len(bundle.archives), len(bundle.quick_links))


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
    scratch_root = Path(os.getenv("WORKER_TMP_DIR", tempfile.gettempdir()))
    with tempfile.TemporaryDirectory(dir=str(scratch_root) if scratch_root.exists() else None) as tmpdir:
        tmp_path = Path(tmpdir)
        local_arch = tmp_path / arch["original_filename"]

        # Reuse archive in R2 if already uploaded (avoid re-downloading identical archives unnecessarily)
        if arch.get("r2_key") and r2.exists(arch["r2_key"]):
            local_arch.write_bytes(r2.get_bytes(arch["r2_key"]))
        else:
            _download_file(url, local_arch, max_mb=int(os.getenv("WORKER_MAX_ARCHIVE_MB", "100")))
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
            "Archive %s (%s): status=%s files=%d pdfs=%d imgs=%d dups=%d",
            archive_id, arch["original_filename"], res.status,
            res.files_found, res.pdfs_found, res.images_found, res.duplicates_found,
        )


def handle_reprocess_document(conn: psycopg.Connection, r2: R2Storage, job: Dict[str, Any]) -> None:
    doc_id = job.get("document_id")
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("select * from public.documents where id = %s", (doc_id,))
        doc = cur.fetchone()
    if not doc or not doc.get("r2_original_key"):
        raise ValueError(f"Document {doc_id} missing R2 original key")
    with tempfile.TemporaryDirectory() as tmpdir:
        local = Path(tmpdir) / (doc["original_filename"] or "document.pdf")
        local.write_bytes(r2.get_bytes(doc["r2_original_key"]))
        _store_and_index_member(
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


def run_worker() -> None:
    _install_signal_handlers()
    start_health_server()

    db_url = os.getenv("DATABASE_URL", "").strip()
    if not db_url:
        log.error("DATABASE_URL not set; worker sleeping until shutdown (configure env vars to activate)")
        while not SHUTDOWN.is_set():
            SHUTDOWN.wait(30)
        return

    r2 = R2Storage()
    worker_id = os.getenv("WORKER_ID", f"railway-{os.getpid()}")
    base_sleep = int(os.getenv("WORKER_POLL_INTERVAL_SEC", "10"))
    max_sleep = int(os.getenv("WORKER_IDLE_MAX_SLEEP_SEC", "60"))
    idle_sleep = base_sleep

    log.info("Worker %s ready (R2 configured=%s)", worker_id, r2.is_configured)
    while not SHUTDOWN.is_set():
        try:
            with psycopg.connect(db_url, autocommit=False) as conn:
                job = claim_next_job(conn, worker_id)
                if not job:
                    SHUTDOWN.wait(idle_sleep)
                    idle_sleep = min(max_sleep, idle_sleep * 2)
                    continue

                idle_sleep = base_sleep
                jtype = job["job_type"]
                log.info("Claimed job %s (%s, attempt %s/%s)", job["id"], jtype, job["attempts"], job["max_attempts"])
                try:
                    if jtype == "discover_site":
                        handle_discover_site(conn, job)
                    elif jtype == "process_archive":
                        handle_process_archive(conn, r2, job)
                    elif jtype == "reprocess_document":
                        handle_reprocess_document(conn, r2, job)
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
                    log.exception("Job %s failed: %s", job["id"], err_msg)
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
        except Exception as exc:
            log.exception("Worker loop error: %s", exc)
            SHUTDOWN.wait(min(max_sleep, 15))


if __name__ == "__main__":
    run_worker()
