# AITAM Chatbot Architecture & Cloud Setup

## System Architecture

1. **Netlify (`public/` + `netlify/functions/`) — Frontend & Lightweight API**
   - `public/index.html`, `public/app.js`, `public/widget.js`: Student portal, 9-filter Question Paper Search, Photo Search, Quick Links, and Floating Chat Widget rendering original paper page images + lightbox + PDF downloads directly inside chat bubbles.
   - `public/admin.html`, `public/admin.js`: Separate `ADMIN_SECRET`-protected Document & Archive Management console (unlinked from student UI).
   - `netlify/functions/chat.js`: Conversational RAG (`data/college_data.json` + live website sync + PostgreSQL question-paper exact-match retrieval + Vision photo search + dual Gemini API key failover).
   - `netlify/functions/qp-search.js`: Question Paper search API (`GET` 9-filter + NL query, `POST` photo OCR search, `mode=quicklinks`).
   - `netlify/functions/admin-docs.js`: Bearer-token-protected Admin API (overview, failed/review/duplicate queues, metadata edits with `document_revisions` + `admin_audit_logs`, soft deletes, reprocess jobs, R2 presigned upload PUT).

2. **Cloudflare R2 (`aitam-chatbot-docs`) — Private Binary Storage**
   - Stores original downloaded ZIP/RAR archives (`archives/{sha256}/{filename}`), extracted PDFs/images (`documents/{sha256}/{filename}`), full-resolution rendered PNG pages (`pages/{sha256}/p0001.png`), and JPEG thumbnails (`thumbs/{sha256}/p0001.jpg`).
   - All objects remain private; backend Netlify Functions issue short-lived S3v4 signed URLs (`R2_SIGNED_URL_TTL_SEC`, default `900s`).

3. **Supabase PostgreSQL (`supabase/migrations/0001_aitam_qp_schema.sql`) — Metadata, Queue & Audit Store**
   - Tables: `sync_runs`, `quick_links`, `archives`, `documents` (with `tsvector` GIN + `pg_trgm` indexes), `document_pages`, `processing_jobs` (`FOR UPDATE SKIP LOCKED`), `document_revisions`, `admin_audit_logs`.
   - Note on `cbts` (`zedhgtxkgknijejjmaad`): Read-only inspection showed 0 Edge Functions and 0 app traffic in `edge_logs`, while `list_tables`/`execute_sql` via MCP failed with `28P01` while hibernated/password-desynced. Verify `cbts` tables in Supabase Dashboard (or reset DB password / provision a dedicated `aitam-chatbot` Mumbai `ap-south-1` project) before applying `0001_aitam_qp_schema.sql`.

4. **Railway Docker Worker (`worker/`) — Heavy Ingestion & OCR**
   - `worker/Dockerfile` (`python:3.12-slim` + `unar` + `p7zip-full` + `PyMuPDF` + `Pillow` + `rarfile` + `boto3` + `psycopg`).
   - Polls `public.processing_jobs` with exponential idle backoff (`WORKER_POLL_INTERVAL_SEC`..`WORKER_IDLE_MAX_SLEEP_SEC`), graceful `SIGTERM`/`SIGINT` shutdown, `/health` HTTP endpoint, and ephemeral `/tmp/aitam_worker` cleanup per job.

## Required Environment Variables

| Variable | Netlify | Railway Worker | Purpose |
|---|---|---|---|
| `DATABASE_URL` | Required | Required | Supabase Postgres session/pooler URI |
| `R2_ACCOUNT_ID` | Required | Required | Cloudflare account ID (`0eab9582d65306cf3cd700cde29061fb`) |
| `R2_BUCKET` | Required | Required | Private R2 bucket (`aitam-chatbot-docs`) |
| `R2_ACCESS_KEY_ID` | Required | Required | Bucket-scoped R2 S3 Access Key ID |
| `R2_SECRET_ACCESS_KEY` | Required | Required | Bucket-scoped R2 S3 Secret Access Key |
| `R2_SIGNED_URL_TTL_SEC` | Optional (`900`) | — | Signed URL expiration in seconds |
| `ADMIN_SECRET` | Required | — | Bearer secret for `/admin.html` & `admin-docs` |
| `GEMINI_API_KEY`, `GEMINI_API_KEY_2`, `GEMINI_MODEL` | Required | Required | Gemini Vision OCR & RAG answers |
| `WORKER_HEALTH_PORT` | — | Optional (`8080`) | Railway healthcheck endpoint `/health` |
