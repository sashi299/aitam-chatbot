-- 0001_aitam_qp_schema.sql
-- AITAM Chatbot: Persistent Question Paper, Archive, Page Image, Quick Link & Admin Queue Schema
-- Designed for PostgreSQL 15+ / Supabase

create extension if not exists pg_trgm;

-- 1. Sync runs (tracks full crawls, last successful sync, and summary counters)
create table if not exists public.sync_runs (
  id bigint generated always as identity primary key,
  trigger_source text not null default 'worker',
  status text not null default 'running' check (status in ('running', 'completed', 'failed', 'partial')),
  archives_discovered integer not null default 0,
  archives_downloaded integer not null default 0,
  archives_extracted integer not null default 0,
  pdfs_extracted integer not null default 0,
  images_extracted integer not null default 0,
  papers_indexed integer not null default 0,
  quick_links_checked integer not null default 0,
  error_summary text,
  started_at timestamptz not null default now(),
  completed_at timestamptz
);

-- 2. Discovered Quick Links & Footer Links inventory
create table if not exists public.quick_links (
  id bigint generated always as identity primary key,
  label text not null,
  category text not null default 'general',
  source_page_url text not null,
  destination_url text not null,
  final_url text,
  http_status integer,
  redirect_count integer not null default 0,
  link_kind text not null default 'page', -- page | pdf | archive | portal | form
  requires_auth boolean not null default false,
  verification_blocked boolean not null default false, -- true when bot-check/captcha blocked crawler
  is_outdated boolean not null default false,
  outdated_reason text,
  extracted_doc_count integer not null default 0,
  notes text,
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint quick_links_dest_uniq unique (source_page_url, destination_url)
);

create index if not exists quick_links_category_idx on public.quick_links (category);
create index if not exists quick_links_status_idx on public.quick_links (http_status, requires_auth, is_outdated);

-- 3. ZIP / RAR Archive Inventory
create table if not exists public.archives (
  id bigint generated always as identity primary key,
  source_url text not null unique,
  original_filename text not null,
  source_page_url text,
  programme text not null default 'unknown',
  branch text not null default 'unknown',
  academic_year text not null default 'unknown',
  regulation text not null default 'unknown',
  semester text not null default 'unknown',
  exam_type text not null default 'unknown',
  exam_label text,
  file_type text not null check (file_type in ('zip', 'rar', '7z', 'other')),
  sha256 text,
  byte_size bigint,
  r2_key text,
  download_status text not null default 'pending' check (download_status in ('pending', 'downloaded', 'failed')),
  extraction_status text not null default 'pending' check (extraction_status in ('pending', 'successful', 'partial', 'failed', 'password_protected', 'corrupt', 'empty')),
  files_found integer not null default 0,
  pdfs_found integer not null default 0,
  images_found integer not null default 0,
  duplicates_found integer not null default 0,
  unclassified_count integer not null default 0,
  error_message text,
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists archives_sha256_idx on public.archives (sha256) where sha256 is not null;
create index if not exists archives_status_idx on public.archives (download_status, extraction_status);

-- 4. Unified Documents & Individually Indexed Question Papers
create table if not exists public.documents (
  id bigint generated always as identity primary key,
  archive_id bigint references public.archives(id) on delete set null,
  parent_document_id bigint references public.documents(id) on delete set null,
  doc_kind text not null default 'question_paper' check (
    doc_kind in (
      'question_paper', 'syllabus', 'regulation', 'timetable', 'academic_calendar',
      'lab_manual', 'assignment', 'form', 'fee_circular', 'scholarship_notice',
      'exam_notification', 'department_info', 'faculty_info', 'placement_report',
      'hostel_transport', 'announcement', 'other'
    )
  ),
  original_filename text not null,
  archive_member_path text,
  source_page_url text,
  source_url text not null,
  r2_original_key text,
  mime_type text not null default 'application/pdf',
  sha256 text,
  byte_size bigint,
  -- Classification metadata (never guessed; defaults to 'unknown' when unclear)
  programme text not null default 'unknown',     -- B.Tech | M.Tech | MBA | MCA | BBA | BCA | Polytechnic | unknown
  branch text not null default 'unknown',        -- CSE | CSD | CSC | CSM | IT | ECE | EEE | CIVIL | MECH | AIML | ALL | unknown
  academic_year text not null default 'unknown', -- e.g. 2024-25 | unknown
  regulation text not null default 'unknown',    -- AR25 | AR24 | AR23 | AR22 | AR20 | AR18 | unknown
  student_year text not null default 'unknown',  -- I | II | III | IV | unknown
  semester text not null default 'unknown',      -- I | II | unknown
  exam_type text not null default 'unknown',     -- Mid-I | Mid-II | Regular | Supplementary | Semester | unknown
  subject_name text,
  subject_code text,
  exam_date text,
  paper_set text,
  source_page_start integer,
  source_page_end integer,
  title text,
  page_count integer not null default 0,
  ocr_text text not null default '',
  ocr_confidence numeric(4,3) not null default 0.000,
  classification_confidence numeric(4,3) not null default 0.000,
  classification_status text not null default 'unclassified' check (
    classification_status in ('classified', 'needs_review', 'conflicting', 'unclassified')
  ),
  conflict_notes text,
  is_duplicate boolean not null default false,
  duplicate_of_id bigint references public.documents(id) on delete set null,
  is_outdated boolean not null default false,
  is_deleted boolean not null default false,
  deleted_at timestamptz,
  deleted_by text,
  metadata_source text not null default 'auto' check (metadata_source in ('auto', 'admin', 'source_table')),
  version integer not null default 1,
  search_vector tsvector generated always as (
    setweight(to_tsvector('english', coalesce(subject_code, '') || ' ' || coalesce(subject_name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(programme, '') || ' ' || coalesce(branch, '') || ' ' || coalesce(regulation, '') || ' ' || coalesce(academic_year, '') || ' ' || coalesce(exam_type, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(title, '') || ' ' || coalesce(original_filename, '') || ' ' || left(coalesce(ocr_text, ''), 12000)), 'C')
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Foreign key indexes (explicit per Postgres best practices)
create index if not exists documents_archive_id_idx on public.documents (archive_id);
create index if not exists documents_parent_doc_id_idx on public.documents (parent_document_id);
create index if not exists documents_duplicate_of_idx on public.documents (duplicate_of_id);

-- Filter & search indexes
create index if not exists documents_qp_filter_idx on public.documents (doc_kind, programme, branch, student_year, semester, regulation, academic_year)
  where is_deleted = false and is_duplicate = false;
create index if not exists documents_subject_code_idx on public.documents (upper(subject_code)) where subject_code is not null;
create index if not exists documents_sha256_idx on public.documents (sha256) where sha256 is not null;
create index if not exists documents_status_idx on public.documents (classification_status, is_duplicate, is_deleted);
create index if not exists documents_search_gin_idx on public.documents using gin (search_vector);
create index if not exists documents_subject_trgm_idx on public.documents using gin (coalesce(subject_name, '') gin_trgm_ops);

-- Deterministic deduplication key when a document comes from an archive member vs direct URL
create unique index if not exists documents_source_member_uniq
  on public.documents (source_url, coalesce(archive_member_path, ''));

-- 5. Rendered Question Paper / Document Pages stored in R2
create table if not exists public.document_pages (
  id bigint generated always as identity primary key,
  document_id bigint not null references public.documents(id) on delete cascade,
  page_number integer not null check (page_number >= 1),
  r2_image_key text not null,
  r2_thumb_key text not null,
  width integer,
  height integer,
  mime_type text not null default 'image/png',
  byte_size bigint,
  ocr_text text not null default '',
  ocr_confidence numeric(4,3) not null default 0.000,
  created_at timestamptz not null default now(),
  constraint document_pages_doc_page_uniq unique (document_id, page_number)
);

create index if not exists document_pages_doc_idx on public.document_pages (document_id, page_number);

-- 6. Persistent Worker Job Queue (claimed atomically via FOR UPDATE SKIP LOCKED)
create table if not exists public.processing_jobs (
  id bigint generated always as identity primary key,
  job_type text not null check (
    job_type in ('discover_site', 'process_archive', 'process_document', 'reprocess_document', 'process_upload')
  ),
  dedup_key text unique,
  archive_id bigint references public.archives(id) on delete cascade,
  document_id bigint references public.documents(id) on delete cascade,
  target_url text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'running', 'completed', 'failed', 'dead_letter')),
  priority integer not null default 100, -- lower runs sooner
  attempts integer not null default 0,
  max_attempts integer not null default 3,
  locked_by text,
  locked_at timestamptz,
  run_after timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists processing_jobs_claim_idx on public.processing_jobs (status, priority, run_after)
  where status = 'pending';
create index if not exists processing_jobs_archive_idx on public.processing_jobs (archive_id);
create index if not exists processing_jobs_document_idx on public.processing_jobs (document_id);

-- 7. Document Version History (preserves prior metadata & R2 object keys)
create table if not exists public.document_revisions (
  id bigint generated always as identity primary key,
  document_id bigint not null references public.documents(id) on delete cascade,
  version integer not null,
  changed_by text not null,
  change_reason text,
  snapshot jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists document_revisions_doc_idx on public.document_revisions (document_id, version desc);

-- 8. Admin Audit Logs
create table if not exists public.admin_audit_logs (
  id bigint generated always as identity primary key,
  actor text not null default 'admin',
  action text not null, -- edit_metadata | delete_document | restore_document | reprocess | upload | trigger_sync
  entity_type text not null,
  entity_id bigint,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists admin_audit_logs_entity_idx on public.admin_audit_logs (entity_type, entity_id, created_at desc);

-- 9. Updated_at trigger helper
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_quick_links_updated_at on public.quick_links;
create trigger trg_quick_links_updated_at before update on public.quick_links
  for each row execute function public.set_updated_at();

drop trigger if exists trg_archives_updated_at on public.archives;
create trigger trg_archives_updated_at before update on public.archives
  for each row execute function public.set_updated_at();

drop trigger if exists trg_documents_updated_at on public.documents;
create trigger trg_documents_updated_at before update on public.documents
  for each row execute function public.set_updated_at();

drop trigger if exists trg_processing_jobs_updated_at on public.processing_jobs;
create trigger trg_processing_jobs_updated_at before update on public.processing_jobs
  for each row execute function public.set_updated_at();

-- 10. Row Level Security: enable RLS on every public table; backend uses privileged server DB connection / service role
alter table public.sync_runs enable row level security;
alter table public.quick_links enable row level security;
alter table public.archives enable row level security;
alter table public.documents enable row level security;
alter table public.document_pages enable row level security;
alter table public.processing_jobs enable row level security;
alter table public.document_revisions enable row level security;
alter table public.admin_audit_logs enable row level security;
