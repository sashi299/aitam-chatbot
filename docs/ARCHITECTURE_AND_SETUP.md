# AITAM Chatbot Architecture & Windows Worker Setup

## System Architecture

1. **Netlify (`public/` + `netlify/functions/`) — Frontend & Lightweight API**
   - `public/index.html`, `public/app.js`, `public/widget.js`: Student portal, 9-filter Question Paper Search, Photo Search, Quick Links, and Floating Chat Widget rendering original paper page images + lightbox + PDF downloads directly inside chat bubbles.
   - `public/admin.html`, `public/admin.js`: Separate `ADMIN_SECRET`-protected Document & Archive Management console (unlinked from student UI).
   - `netlify/functions/chat.js`, `qp-search.js`, `admin-docs.js`: Lightweight APIs querying PostgreSQL and generating 15-minute signed Cloudflare R2 URLs. Students search & view already-indexed papers even while your laptop is offline.

2. **Cloudflare R2 (`aitam-chatbot-docs`) — Private Binary Storage**
   - Stores original downloaded ZIP/RAR archives (`archives/{sha256}/{filename}`), extracted/sliced PDFs & images (`documents/{sha256}/{filename}`), full-resolution rendered PNG pages (`pages/{sha256}/p0001.png`), and JPEG thumbnails (`thumbs/{sha256}/p0001.jpg`).
   - Bucket remains private; backend Netlify Functions issue short-lived S3v4 signed GET URLs (`R2_SIGNED_URL_TTL_SEC=900`).

3. **Supabase PostgreSQL (`supabase/migrations/0001_aitam_qp_schema.sql`) — Metadata, Queue & Audit Store**
   - Tables: `sync_runs`, `quick_links`, `archives`, `documents` (with `tsvector` GIN + `pg_trgm`), `document_pages`, `processing_jobs` (`FOR UPDATE SKIP LOCKED`), `document_revisions`, `admin_audit_logs`.

4. **Local Python Document Worker (`worker/`) — Windows HP Victus Execution**
   - Standalone Python CLI (no Docker/Railway required; optional `worker/Dockerfile` and `.github/workflows/worker-batch.yml` included).
   - Supports `.zip` + `.rar` extraction (uses `rarfile` + Windows built-in `tar.exe` / optional `7z`/`UnRAR`), PyMuPDF PDF-to-PNG + JPEG thumbnails, multi-paper PDF splitting, Gemini Vision OCR, and deterministic R2 uploads.
   - Ephemeral scratch files use OS temp dir per job and are cleaned immediately; permanent binaries live in R2.

---

## Windows HP Victus Setup Instructions

1. **Create & activate Python 3.12 virtual environment (from `aitam-chatbot/`):**
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r worker/requirements.txt
   ```
   *(RAR extraction uses Windows built-in `tar.exe` fallback automatically; optionally install `7-Zip` or `UnRAR` on PATH for exotic RAR formats.)*

2. **Configure `.env` (never commit `.env`):**
   Copy `.env.example` to `.env` and fill in `DATABASE_URL`, `R2_ACCOUNT_ID`, `R2_BUCKET=aitam-chatbot-docs`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `GEMINI_API_KEY`, `GEMINI_API_KEY_2`, and `ADMIN_SECRET`.

3. **Run Worker CLI Commands:**
   ```powershell
   # 1. Discover AITAM archives & Quick Links and queue jobs in Supabase
   python -m worker discover

   # 2. Check queue and archive/document counts
   python -m worker status

   # 3. Process ONE real archive end-to-end first to verify R2 + Postgres + Chat UI
   python -m worker process-one

   # 4. Batch-process all remaining archives (resumable if interrupted with Ctrl+C)
   python -m worker process-all

   # 5. Retry any failed jobs or reprocess specific document IDs from R2
   python -m worker retry-failed --include-dead-letter
   python -m worker reprocess --doc-id 12 --doc-id 15
   ```

## Required Environment Variables

| Variable | Netlify | Local Python Worker | Purpose |
|---|---|---|---|
| `DATABASE_URL` | Required | Required | Supabase Postgres session/pooler URI |
| `R2_ACCOUNT_ID` | Required | Required | Cloudflare account ID (`0eab9582d65306cf3cd700cde29061fb`) |
| `R2_BUCKET` | Required | Required | Private R2 bucket (`aitam-chatbot-docs`) |
| `R2_ACCESS_KEY_ID` | Required | Required | Bucket-scoped R2 S3 Access Key ID |
| `R2_SECRET_ACCESS_KEY` | Required | Required | Bucket-scoped R2 S3 Secret Access Key |
| `R2_SIGNED_URL_TTL_SEC` | Optional (`900`) | — | Signed URL expiration in seconds |
| `ADMIN_SECRET` | Required | — | Bearer secret for `/admin.html` & `admin-docs` |
| `GEMINI_API_KEY`, `GEMINI_API_KEY_2`, `GEMINI_MODEL` | Required | Required | Gemini Vision OCR & RAG answers |
