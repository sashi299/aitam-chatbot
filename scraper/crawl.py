"""
AITAM complete site crawler.

Discovers pages from both sitemaps, navigation, page links and (when needed)
the JavaScript-rendered DOM. Extracts HTML text, headings, tables, images and
linked PDFs, downloads PDFs, extracts text, and OCRs image-only PDFs.

Run:
    python scraper/crawl.py             # full crawl
    python scraper/crawl.py --fast      # skip PDF binaries, reuse cached text
    python scraper/crawl.py --offline   # rebuild crawl files from raw cache

Outputs (all under data/crawl/):
    pages.json      one record per HTML page
    pdfs.json       one record per PDF (text + page metadata)
    failures.json   fetch failures with status/reason
    excluded.json   URLs intentionally excluded from the knowledge index
    manifest.json   counts and timings used by docs/coverage_report.md
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import hashlib
import io
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
from collections import deque
from datetime import datetime, timezone
from urllib.parse import urljoin, urlparse, urlunparse, unquote

import requests
from bs4 import BeautifulSoup

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUTDIR = os.path.join(ROOT, "data", "crawl")
RAWDIR = os.path.join(OUTDIR, "raw")
CACHE_JSON = os.path.join(OUTDIR, "cache.json")
ROOT_HOSTS = {"adityatekkali.edu.in", "www.adityatekkali.edu.in", "exams.adityatekkali.edu.in"}
# Cloudflare / anti-bot verification shells ("One moment, please...",
# "Please wait while your request is being verified...") must never be cached
# or indexed as college content, regardless of HTTP status (many are served
# with HTTP 200).
CHALLENGE_RE = re.compile(
    r"one moment,?\s*please|just a moment|checking your browser|"
    r"please wait while your request is being verified|verify you are human|"
    r"cf-browser-verification|challenge-platform|attention required!?\s*\|\s*cloudflare|"
    r"ray id:\s*[a-f0-9]{8,}",
    re.I,
)


def is_challenge_html(html: str) -> bool:
    return bool(CHALLENGE_RE.search(str(html or "")[:200000]))


def challenge_page(url: str, status=None) -> dict:
    out = {
        "url": url,
        "error": "Cloudflare verification page detected — blocked from indexing",
        "failed": True,
    }
    if status is not None:
        out["status"] = status
    return out
ALLOWED_HOSTS = {"adityatekkali.edu.in", "exams.adityatekkali.edu.in"}
SITEMAP_URLS = [
    "https://adityatekkali.edu.in/sitemap.xml",
    "https://www.adityatekkali.edu.in/sitemap.xml",
]
START_URLS = [
    "https://adityatekkali.edu.in/",
    "https://exams.adityatekkali.edu.in/",
    "https://exams.adityatekkali.edu.in/circulars.php",
    "https://exams.adityatekkali.edu.in/results.php",
    "https://exams.adityatekkali.edu.in/qpdownloads.php",
]
SKIP_EXT = (
    ".mp4", ".mp3", ".avi", ".mov", ".svg",
    ".css", ".js", ".ico", ".woff", ".woff2", ".ttf", ".eot", ".xml", ".json",
)
PDF_EXTS = (".pdf",)
OFFICE_EXTS = (".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx")
TEXT_EXTS = (".csv", ".txt")
ARCHIVE_EXTS = (".zip", ".rar", ".7z")
IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".gif", ".bmp", ".tif", ".tiff", ".webp")
SUPPORTED_FILE_EXTS = PDF_EXTS + OFFICE_EXTS + TEXT_EXTS + ARCHIVE_EXTS + IMAGE_EXTS
EXCLUDE_PATTERNS = (
    "login", "signin", "signup", "logout", "forgot", "reset", "wp-admin",
    "feedbacksystem.php", "gallery.php", "lessonplans.php", "midquestionpapers.php",
    "academicaudit.php", "internalreport.php", "internalreports.php", "magazine.php",
    "order=", "dir=", "amp/",
)
PRIORITY = (
    "admission", "fee", "hostel", "transport", "placement", "contact", "faculty",
    "department", "program", "btech", "mtech", "mba", "mca", "diploma", "about",
    "principal", "director", "chairman", "circular", "exam", "result", "syllabus",
    "regulation", "curriculum", "library", "facility", "vision", "nirf", "naac",
)
MAX_HTML_DEFAULT = int(os.environ.get("MAX_HTML", "700"))
MAX_PDF_DEFAULT = int(os.environ.get("MAX_PDFS", "500"))
MAX_FACULTY_PROFILE_PDFS = int(os.environ.get("MAX_FACULTY_PROFILE_PDFS", "400"))
MAX_HTML_BYTES = int(os.environ.get("MAX_HTML_BYTES", str(6 * 1024 * 1024)))
MAX_PDF_BYTES = int(os.environ.get("MAX_PDF_BYTES", str(250 * 1024 * 1024)))
MAX_PDF_CHARS = int(os.environ.get("MAX_PDF_CHARS", "2000000"))
# Syllabus books run 80-230 pages; keeping only the first 60 page texts
# silently dropped every later year/semester's detailed pages from the KB.
MAX_PAGE_TEXTS = int(os.environ.get("MAX_PAGE_TEXTS", "1000"))
OCR_MAX_PAGES = int(os.environ.get("OCR_MAX_PAGES", "240"))
USER_AGENT = "Mozilla/5.0 (compatible; AITAM-Chatbot-Crawler/2.0; +https://adityatekkali.edu.in)"

_local = threading.local()
_write_lock = threading.Lock()
_ocr_engine = None
_ocr_lock = threading.Lock()


def session() -> requests.Session:
    s = getattr(_local, "session", None)
    if s is None:
        s = requests.Session()
        s.headers.update({"User-Agent": USER_AGENT, "Accept-Language": "en,te;q=0.8"})
        adapter = requests.adapters.HTTPAdapter(pool_connections=16, pool_maxsize=32, max_retries=1)
        s.mount("https://", adapter)
        s.mount("http://", adapter)
        _local.session = s
    return s


def canonical(url: str, base: str = "") -> str:
    try:
        if base:
            url = urljoin(base, url)
        p = urlparse(url.strip())
    except Exception:
        return ""
    if p.scheme not in ("http", "https"):
        return ""
    host = p.netloc.lower()
    if host.startswith("www."):
        host = host[4:]
    if host not in ALLOWED_HOSTS:
        return ""
    path = p.path or "/"
    if path in ("/index.php", "/index.html"):
        path = "/"
    if len(path) > 1 and path.endswith("/"):
        path = path.rstrip("/")
    query = p.query
    return urlunparse(("https", host, path, "", query, ""))


def path_ext(url: str) -> str:
    path = urlparse(url).path.lower().split("?")[0]
    for ext in SUPPORTED_FILE_EXTS + SKIP_EXT:
        if path.endswith(ext):
            return ext
    m = re.search(r"\.([a-z0-9]{1,8})$", path)
    return "." + m.group(1) if m else ""


def is_pdf(url: str) -> bool:
    return path_ext(url) == ".pdf"


def is_supported_file(url: str) -> bool:
    return path_ext(url) in SUPPORTED_FILE_EXTS


def is_image_file(url: str) -> bool:
    return path_ext(url) in IMAGE_EXTS


def infer_metadata(url: str, title: str = "", text: str = "") -> dict:
    """Best-effort structural metadata from URL/title (never from guesses).

    Values are empty when the source does not state them; the knowledge
    builder preserves these fields and coverage reporting shows them.
    """
    raw = f"{url or ''} {title or ''}"
    low = raw.lower()
    meta = {"department": "", "regulation": "", "programme": "", "semester": "", "year": "", "date": ""}
    m = re.search(r"/faculty/profiles/([^/]+)/", low)
    if m:
        meta["department"] = m.group(1)
    else:
        for dept in ("cse", "ece", "eee", "mech", "civil", "csm", "csd", "csc", "it", "bsh", "mba", "mca", "bba", "bca", "diploma"):
            if re.search(rf"(^|[/._-]){dept}([/._-]|faculty|$)", low):
                meta["department"] = dept
                break
    rm = re.search(r"\bAR[-_\s]?(\d{2})\b", raw, re.I)
    if rm:
        meta["regulation"] = "AR" + rm.group(1)
    for prog, pat in [
        ("B.Tech", r"\bB\.?\s*Tech\b|\bBTech\b"),
        ("M.Tech", r"\bM\.?\s*Tech\b|\bMTech\b"),
        ("MBA", r"\bMBA\b"),
        ("MCA", r"\bMCA\b"),
        ("BBA", r"\bBBA\b"),
        ("BCA", r"\bBCA\b"),
        ("Diploma", r"\bDiploma\b|\bPolytechnic\b"),
    ]:
        if re.search(pat, raw, re.I):
            meta["programme"] = prog
            break
    sm = re.search(r"\b([1-4])\s*[-_ ]\s*([12])\b", raw)
    if sm:
        meta["semester"] = f"{sm.group(1)}-{sm.group(2)}"
    else:
        sm = re.search(r"\b(1st|2nd|3rd|4th|I|II|III|IV)\s*(?:year|yr)?\s*[-_ ]?\s*(1st|2nd|I|II)?\s*(?:sem|semester)\b", raw, re.I)
        if sm:
            meta["semester"] = re.sub(r"\s+", " ", sm.group(0)).strip()
    ym = re.search(r"/(20\d{2})(?:[-_](\d{2}))?/", raw) or re.search(r"\b(20\d{2})(?:[-_ ](\d{2}))?\b", raw)
    if ym:
        meta["year"] = ym.group(2) and not re.search(r"/20\d{2}-\d{2}/", raw) is None and f"{ym.group(1)}-{ym.group(2)}" or ym.group(1)
        # Normalise 2026_27 / 2026-27 style academic-year tokens when present.
        am = re.search(r"\b(20\d{2})[-_ ](\d{2})\b", raw)
        if am:
            meta["year"] = f"{am.group(1)}-{am.group(2)}"
    dm = re.search(r"\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b", raw) or re.search(r"\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})\b", raw)
    if dm:
        if len(dm.group(1)) == 4:
            meta["date"] = f"{dm.group(1)}-{int(dm.group(2)):02d}-{int(dm.group(3)):02d}"
        else:
            meta["date"] = f"{dm.group(3)}-{int(dm.group(2)):02d}-{int(dm.group(1)):02d}"
    return meta


def is_excluded(url: str) -> bool:
    low = url.lower()
    ext = path_ext(url)
    if ext in SUPPORTED_FILE_EXTS:
        # Supported documents/images are ingestion targets, not exclusions.
        # Exam-portal upload endpoints remain owned by the QP worker/catalogue.
        if "qpdownloads.php" in low or "qp_uploads" in low:
            return True
        if any(part in low for part in ("login", "signin", "signup", "logout", "forgot", "reset", "wp-admin")):
            return True
        return False
    if any(low.endswith(ext2) for ext2 in SKIP_EXT):
        return True
    if any(part in low for part in EXCLUDE_PATTERNS):
        return True
    if "qpdownloads.php" in low or "qp_uploads" in low:
        return True
    return False


def cache_key(url: str) -> str:
    return hashlib.sha1(url.encode("utf-8")).hexdigest()


def cache_path(url: str, binary: bool = False) -> str:
    return os.path.join(RAWDIR, cache_key(url) + (".bin" if binary else ".txt"))


def hash_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def download_stream(url: str, max_bytes: int, suffix: str = ".bin"):
    """Stream a URL to a temp file with a hard byte cap.

    Returns dict(path, bytes, hash, finalUrl, contentType, status) or a
    failed dict. The caller owns/unlinks path on success paths.
    """
    os.makedirs(RAWDIR, exist_ok=True)
    tmpdir = os.path.join(OUTDIR, "tmp")
    os.makedirs(tmpdir, exist_ok=True)
    fd, path = tempfile.mkstemp(prefix="dl-", suffix=suffix or ".bin", dir=tmpdir)
    h = hashlib.sha256()
    total = 0
    try:
        with os.fdopen(fd, "wb") as out:
            with session().get(url, timeout=(10, 60), allow_redirects=True, stream=True) as r:
                status = r.status_code
                ctype = (r.headers.get("content-type") or "").lower()
                if status >= 400:
                    out.close()
                    try:
                        os.unlink(path)
                    except OSError:
                        pass
                    return {"failed": True, "status": status, "error": f"HTTP {status}", "url": url}
                declared = r.headers.get("content-length") or ""
                if declared.isdigit() and int(declared) > max_bytes:
                    out.close()
                    try:
                        os.unlink(path)
                    except OSError:
                        pass
                    return {"failed": True, "status": status, "error": f"file too large ({declared} bytes > {max_bytes} cap)", "url": url}
                for chunk in r.iter_content(chunk_size=256 * 1024):
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > max_bytes:
                        out.close()
                        try:
                            os.unlink(path)
                        except OSError:
                            pass
                        return {"failed": True, "status": status, "error": f"file too large (> {max_bytes} bytes cap)", "url": url}
                    h.update(chunk)
                    out.write(chunk)
        return {
            "path": path,
            "bytes": total,
            "hash": h.hexdigest(),
            "finalUrl": canonical(r.url) or url,
            "contentType": ctype,
            "status": status,
        }
    except Exception as e:
        try:
            os.unlink(path)
        except OSError:
            pass
        return {"failed": True, "error": str(e)[:500], "url": url}


def read_cache(url: str, binary: bool = False):
    p = os.path.join(RAWDIR, cache_key(url) + (".bin" if binary else ".txt"))
    if not os.path.exists(p):
        return None
    try:
        mode = "rb" if binary else "r"
        kwargs = {} if binary else {"encoding": "utf-8", "errors": "replace"}
        with open(p, mode, **kwargs) as f:
            return f.read()
    except Exception:
        return None


def write_cache(url: str, content, binary: bool = False):
    os.makedirs(RAWDIR, exist_ok=True)
    p = os.path.join(RAWDIR, cache_key(url) + (".bin" if binary else ".txt"))
    try:
        mode = "wb" if binary else "w"
        kwargs = {} if binary else {"encoding": "utf-8"}
        with open(p, mode, **kwargs) as f:
            f.write(content)
    except Exception:
        pass


def decode_html(content: bytes, resp: requests.Response) -> str:
    ctype = (resp.headers.get("content-type") or "").lower()
    m = re.search(r"charset=([a-z0-9_\-]+)", ctype)
    enc = m.group(1) if m else ""
    if not enc:
        m = re.search(rb"charset=[\"']?([a-z0-9_\-]+)", content[:4000], re.I)
        enc = m.group(1).decode("ascii", "ignore") if m else "utf-8"
    if enc.lower() in ("iso-8859-1", "latin-1", "cp1252"):
        enc = "utf-8"
    try:
        return content.decode(enc, errors="replace")
    except LookupError:
        return content.decode("utf-8", errors="replace")


def clean_lines(text: str) -> str:
    text = text.replace("\u00a0", " ").replace("\r", "\n")
    lines = []
    for line in text.split("\n"):
        line = re.sub(r"[ \t\f\v]+", " ", line).strip()
        if line:
            lines.append(line)
    out = []
    blanks = 0
    for line in lines:
        if not line:
            blanks += 1
            continue
        if blanks and out:
            out.append("")
        blanks = 0
        out.append(line)
    return "\n".join(out)


def extract_faculty(soup: BeautifulSoup, url: str) -> list[dict]:
    """Parse AITAM's repeated faculty card markup (div.main > div.sub spans)."""
    out = []
    if "faculty" not in url.lower():
        return out
    dept_slug = re.sub(r"faculty.*$", "", urlparse(url).path.rsplit("/", 1)[-1], flags=re.I).strip("_") or "general"
    for main in soup.select("div.main"):
        spans = [" ".join(s.get_text(" ").split()) for s in main.select("div.sub span")]
        spans = [s for s in spans if s]
        if not spans:
            continue
        name = spans[0]
        if len(name) < 4 or len(name) > 90:
            continue
        rec = {
            "name": name,
            "designation": "",
            "joiningDate": "",
            "qualification": "",
            "employeeId": "",
            "profileUrl": "",
            "departmentSlug": dept_slug,
            "sourceUrl": url,
        }
        for s in spans[1:]:
            low = s.lower()
            if low.startswith("date of joining"):
                rec["joiningDate"] = re.sub(r"^date of joining\s*:?\s*", "", s, flags=re.I).strip()
            elif low.startswith("qualification"):
                rec["qualification"] = re.sub(r"^qualification\s*:?\s*", "", s, flags=re.I).strip()
            elif low.startswith("employee id"):
                rec["employeeId"] = re.sub(r"^employee id\s*:?\s*", "", s, flags=re.I).strip()
            elif not rec["designation"]:
                rec["designation"] = s
        btn = main.find(attrs={"onclick": re.compile(r"location\.href", re.I)})
        if btn:
            m = re.search(r"location\.href\s*=\s*['\"]([^'\"]+)['\"]", btn.get("onclick", ""), re.I)
            if m:
                rec["profileUrl"] = canonical(m.group(1), url)
        if not rec["profileUrl"]:
            a = main.find("a", href=re.compile(r"faculty/profiles/", re.I))
            if a:
                rec["profileUrl"] = canonical(a["href"], url)
        img = main.find("img")
        if img and img.get("src"):
            rec["photoUrl"] = canonical(img["src"], url)
        out.append(rec)
    return out


def extract_page(html: str, url: str) -> dict:
    soup = BeautifulSoup(html, "html.parser")
    title = ""
    if soup.title and soup.title.string:
        title = " ".join(soup.title.string.split())
    meta_desc = ""
    md = soup.find("meta", attrs={"name": re.compile("^description$", re.I)})
    if md and md.get("content"):
        meta_desc = " ".join(md["content"].split())

    headings = []
    for h in soup.find_all(re.compile("^h[1-3]$")):
        t = " ".join(h.get_text(" ").split())
        if t and len(t) < 240 and t.lower() not in [x.lower() for x in headings]:
            headings.append(t)
    headings = headings[:60]

    tables = []
    for ti, table in enumerate(soup.find_all("table")[:30]):
        rows = []
        for tr in table.find_all("tr")[:200]:
            cells = []
            for td in tr.find_all(["td", "th"]):
                t = " ".join(td.get_text(" ").split())
                if t:
                    cells.append(t)
            if cells:
                rows.append(cells)
        if rows:
            tables.append({"index": ti, "rows": rows[:120]})

    images = []
    for img in soup.find_all("img")[:80]:
        alt = " ".join((img.get("alt") or "").split())
        src = canonical(img.get("src") or img.get("data-src") or "", url)
        if alt or src:
            images.append({"alt": alt, "src": src})
            if len(images) >= 40:
                break

    pdf_links = []
    seen_pdf = set()
    file_links = []
    seen_file = set()
    for a in soup.find_all("a", href=True):
        href = canonical(a["href"], url)
        if not href:
            continue
        label = " ".join(a.get_text(" ").split())
        if is_pdf(href):
            if href not in seen_pdf:
                seen_pdf.add(href)
                pdf_links.append({"url": href, "label": label[:220]})
        elif is_supported_file(href) and href not in seen_file:
            seen_file.add(href)
            file_links.append({"url": href, "label": label[:220], "kind": path_ext(href)[1:]})
    image_links = []
    seen_images = set()
    for im in images:
        src = im.get("src") or ""
        if src and src not in seen_images:
            seen_images.add(src)
            image_links.append({"url": src, "alt": im.get("alt", "")})

    faculty_entries = extract_faculty(soup, url)

    # Keep main content. Remove chrome but preserve tables/headings text.
    for tag in soup(["script", "style", "noscript", "form", "svg"]):
        tag.decompose()
    footer = soup.find("footer")
    footer_text = clean_lines(footer.get_text("\n")) if footer else ""
    for tag in soup(["nav", "header", "footer"]):
        tag.decompose()
    body = soup.find("main") or soup.find("article") or soup.body or soup
    body_text = clean_lines(body.get_text("\n"))
    # Drop obvious boilerplate blocks repeated from the theme.
    junk = (
        "Cras justo odio", "How to Change my Plan", "Quick Loading", "Cancel Preloader",
        "©", "All Rights Reserved", "Designed by",
    )
    lines = [ln for ln in body_text.split("\n") if not any(j.lower() in ln.lower() for j in junk)]
    body_text = clean_lines("\n".join(lines))

    text = body_text
    if footer_text and footer_text not in text:
        text = (text + "\n\n" + footer_text).strip()

    scripts = len(soup.find_all("script"))
    return {
        "url": url,
        "title": title or url,
        "metaDescription": meta_desc,
        "headings": headings,
        "text": text,
        "tables": tables,
        "images": images,
        "pdfLinks": pdf_links,
        "fileLinks": file_links,
        "imageLinks": image_links,
        "facultyEntries": faculty_entries,
        "footerText": footer_text,
        "scriptCount": scripts,
        "htmlBytes": len(html.encode("utf-8", "ignore")),
    }


def playwright_render(url: str, timeout_ms: int = 20000) -> str:
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        page.goto(url, wait_until="networkidle", timeout=timeout_ms)
        page.wait_for_timeout(700)
        html = page.content()
        browser.close()
        return html


def fetch_html(url: str, force: bool = False, js: bool = False, offline: bool = False) -> dict:
    cached = read_cache(url)
    if cached is not None and is_challenge_html(cached):
        cached = None
    if offline and cached is not None:
        page = extract_page(cached, url)
        page["source"] = "cache"
        return page
    if offline and cached is None:
        return challenge_page(url) if read_cache(url) is not None else {"url": url, "error": "no cached copy (offline)", "failed": True}
    if not force and cached is not None:
        page = extract_page(cached, url)
        page["source"] = "cache"
        return page
    try:
        r = session().get(url, timeout=(10, 30), allow_redirects=True)
        if r.status_code in (404, 410):
            return {"url": url, "status": r.status_code, "error": f"HTTP {r.status_code}", "failed": True}
        if r.status_code >= 400:
            # Detect Cloudflare/verification challenge pages ("One moment, please...").
            content = decode_html(r.content, r)
            if is_challenge_html(content):
                return challenge_page(url, r.status_code)
            return {"url": url, "status": r.status_code, "error": f"HTTP {r.status_code}", "failed": True}
        final = canonical(r.url) or url
        ctype = (r.headers.get("content-type") or "").lower()
        if "html" not in ctype and not (ctype.startswith("text/") or "xml" in ctype):
            return {"url": url, "status": r.status_code, "error": f"non-html content-type {ctype}", "failed": True}
        if len(r.content) > MAX_HTML_BYTES:
            return {"url": url, "status": r.status_code, "error": "html too large", "failed": True}
        html = decode_html(r.content, r)
        # HTTP 200 challenge/interstitial pages are common with Cloudflare;
        # never cache or index them as college content.
        if is_challenge_html(html):
            return challenge_page(url, r.status_code)
        write_cache(final, html)
        page = extract_page(html, final)
        page["status"] = r.status_code
        page["fetchedAt"] = datetime.now(timezone.utc).isoformat()
        page["source"] = "live"
        # JavaScript shell fallback
        if js and (len(page["text"]) < 350 or (page["scriptCount"] > 8 and len(page["text"]) < 900)):
            try:
                html2 = playwright_render(final)
                page2 = extract_page(html2, final)
                if len(page2["text"]) > len(page["text"]) + 120:
                    page2["status"] = r.status_code
                    page2["fetchedAt"] = page["fetchedAt"]
                    page2["source"] = "playwright"
                    page2["jsRendered"] = True
                    write_cache(final, html2)
                    return page2
            except Exception as e:
                page["jsError"] = str(e)[:300]
        return page
    except Exception as e:
        if cached is not None:
            page = extract_page(cached, url)
            page["source"] = "cache-after-error"
            page["fetchError"] = str(e)[:300]
            return page
        return {"url": url, "error": str(e)[:500], "failed": True}


def _pdf_tables_from_page(page, max_tables: int = 3) -> list[dict]:
    tables = []
    try:
        finder = page.find_tables()
        found = list(getattr(finder, "tables", []) or [])[:max_tables]
        for ti, table in enumerate(found):
            rows = []
            for row in table.extract() or []:
                cells = [clean_lines(str(c or "")).replace("\n", " ")[:500] for c in (row or [])]
                if any(cells):
                    rows.append(cells)
                if len(rows) >= 200:
                    break
            if rows:
                tables.append({"index": ti, "rows": rows})
    except Exception:
        return []
    return tables


def pdf_text_from_path(path: str) -> dict:
    """Extract a PDF from disk page-by-page (safe for 25 MB+ files)."""
    out = {"pages": 0, "pageTexts": [], "text": "", "extractor": "pymupdf", "tables": []}
    try:
        import pymupdf

        doc = pymupdf.open(path)
        out["pages"] = doc.page_count
        out["metaTitle"] = str((doc.metadata or {}).get("title", "") or "").strip()
        texts = []
        all_tables = []
        for page in doc:
            try:
                texts.append(page.get_text("text") or "")
            except Exception:
                texts.append("")
            if len(all_tables) < 10:
                all_tables.extend(_pdf_tables_from_page(page))
        doc.close()
        out["pageTexts"] = texts
        out["tables"] = all_tables[:10]
        out["text"] = clean_lines("\n".join(texts))
    except Exception as e:
        out["extractError"] = str(e)[:300]
    if len(out["text"]) < 60:
        try:
            import pypdf

            with open(path, "rb") as fh:
                reader = pypdf.PdfReader(fh)
                out["pages"] = len(reader.pages)
                texts = []
                for page in reader.pages:
                    try:
                        texts.append(page.extract_text() or "")
                    except Exception:
                        texts.append("")
                out["pageTexts"] = texts
                out["text"] = clean_lines("\n".join(texts))
                out["extractor"] = "pypdf"
                out["metaTitle"] = str((reader.metadata or {}).get("/Title", "") or "").strip()
        except Exception as e:
            out["extractError2"] = str(e)[:300]
    return out


def pdf_text(path_bytes: bytes) -> dict:
    """Backward-compatible bytes wrapper (new code uses pdf_text_from_path)."""
    fd, path = tempfile.mkstemp(prefix="pdf-", suffix=".pdf", dir=os.path.join(OUTDIR, "tmp") if os.path.isdir(os.path.join(OUTDIR, "tmp")) else None)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(path_bytes)
        return pdf_text_from_path(path)
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


def _ocr_engine_get():
    global _ocr_engine
    with _ocr_lock:
        if _ocr_engine is None:
            from rapidocr_onnxruntime import RapidOCR

            _ocr_engine = RapidOCR()
        return _ocr_engine


def ocr_array(img) -> tuple[str, str]:
    """OCR an HxWx3 uint8 array. Prefer Tesseract (tel+eng) when installed."""
    # Tesseract path: pytesseract + binary may exist on operator machines.
    try:
        import pytesseract

        if shutil.which("tesseract"):
            from PIL import Image as PILImage
            import numpy as np

            lang = "tel+eng"
            try:
                text = pytesseract.image_to_string(PILImage.fromarray(img), lang=lang)
            except Exception:
                text = pytesseract.image_to_string(PILImage.fromarray(img), lang="eng")
            if text and text.strip():
                return clean_lines(text), "tesseract"
    except Exception:
        pass
    try:
        import numpy as np

        engine = _ocr_engine_get()
        result, _ = engine(np.asarray(img, dtype=np.uint8))
        if result:
            return clean_lines("\n".join(str(x[1]) for x in result)), "rapidocr"
    except Exception:
        return "", ""
    return "", ""


def ocr_pdf_pages(path: str, page_texts: list[str]) -> tuple[list[str], bool, str]:
    """OCR only text-poor pages (up to OCR_MAX_PAGES), preserving page order."""
    texts = list(page_texts or [])
    used = False
    extractor = ""
    try:
        import pymupdf
        import numpy as np
    except Exception:
        return texts, False, ""
    while len(texts) < 1:
        texts.append("")
    try:
        doc = pymupdf.open(path)
    except Exception:
        return texts, False, ""
    ocr_done = 0
    for i in range(doc.page_count):
        if ocr_done >= OCR_MAX_PAGES:
            break
        current = texts[i] if i < len(texts) else ""
        if len(str(current or "").strip()) >= 80:
            continue
        try:
            pix = doc[i].get_pixmap(dpi=200, alpha=False)
            img = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
            if pix.n >= 3:
                img = img[:, :, :3]
            text, engine_name = ocr_array(img)
            ocr_done += 1
            if text and len(text.strip()) >= 20:
                if i < len(texts):
                    texts[i] = text
                else:
                    texts.append(text)
                used = True
                extractor = engine_name or extractor
        except Exception:
            continue
    doc.close()
    return texts, used, extractor


def ocr_pdf(path_bytes: bytes, page_count: int) -> str:
    """Backward-compatible OCR for in-memory PDFs (first OCR_MAX_PAGES)."""
    fd, path = tempfile.mkstemp(prefix="ocr-", suffix=".pdf")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(path_bytes)
        parsed = pdf_text_from_path(path)
        texts, _used, _ext = ocr_pdf_pages(path, parsed.get("pageTexts") or [""] * max(1, page_count or 1))
        return clean_lines("\n".join(texts))
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


def extract_pdf_path(path: str, url: str = "", parent: str = "", ocr: bool = True, title_hint: str = "") -> dict:
    """Extract one on-disk PDF (streamed download or archive child)."""
    parsed = pdf_text_from_path(path)
    page_texts = parsed.get("pageTexts") or []
    ocr_used = False
    ocr_extractor = ""
    thin_pages = sum(1 for t in page_texts if len(str(t or "").strip()) < 80)
    if ocr and parsed.get("pages", 0) > 0 and thin_pages:
        page_texts, ocr_used, ocr_extractor = ocr_pdf_pages(path, page_texts)
        parsed["pageTexts"] = page_texts
        parsed["text"] = clean_lines("\n".join(page_texts))
        if ocr_used and ocr_extractor:
            parsed["extractor"] = ocr_extractor
    title = parsed.get("metaTitle") or title_hint or ""
    if len(title) < 4 and url:
        name = unquote(os.path.basename(urlparse(url).path)).replace("_", " ").replace("-", " ")
        title = re.sub(r"\s+", " ", re.sub(r"\.pdf$", "", name, flags=re.I)).strip()
    text = clean_lines(parsed.get("text", ""))[:MAX_PDF_CHARS]
    if parsed.get("tables"):
        table_text = "\n\n".join(
            "\n".join(" | ".join(row) for row in (t.get("rows") or []))
            for t in parsed.get("tables") or []
        )
        if table_text and table_text[:2000] not in text:
            text = (text + "\n\nTABLES:\n" + table_text)[:MAX_PDF_CHARS]
    total_pages = int(parsed.get("pages", 0) or 0)
    kept_texts = [str(t)[:20000] for t in page_texts][:MAX_PAGE_TEXTS]
    return {
        "url": url,
        "title": clean_lines(title),
        "text": text,
        "pages": total_pages,
        "pageTexts": kept_texts,
        "pageTextsTruncated": max(0, total_pages - len(kept_texts)),
        "tables": parsed.get("tables", [])[:10],
        "bytes": os.path.getsize(path) if path and os.path.exists(path) else 0,
        "hash": hash_file(path) if path and os.path.exists(path) else "",
        "extractor": parsed.get("extractor", ""),
        "ocr": ocr_used,
        "needsOcr": len(text.strip()) < 80,
        "extractError": parsed.get("extractError", ""),
        "status": 200,
        "sourceParent": parent or "",
        "parentUrl": parent or "",
        "metadata": infer_metadata(url, title, text[:4000]),
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
    }


def fetch_pdf(url: str, force: bool = False, offline: bool = False, ocr: bool = True, parent: str = "") -> dict:
    """Stream a PDF to disk (25 MB+ safe), extract per page, OCR thin pages."""
    cached_path = cache_path(url, binary=True)
    has_cache = os.path.exists(cached_path)
    if offline and not has_cache:
        return {"url": url, "error": "no cached PDF", "failed": True}
    temp_path = None
    owns_temp = False
    source = "cache"
    file_hash = ""
    downloaded = None
    try:
        if not force and has_cache:
            path = cached_path
            source = "cache"
        else:
            downloaded = download_stream(url, MAX_PDF_BYTES, suffix=".pdf")
            if downloaded.get("failed"):
                downloaded["url"] = url
                return downloaded
            path = downloaded["path"]
            temp_path = path
            owns_temp = True
            source = "live"
            file_hash = downloaded.get("hash", "")
            ctype = downloaded.get("contentType", "")
            if "pdf" not in ctype and "application/octet-stream" not in ctype and not url.lower().endswith(".pdf"):
                return {"url": url, "status": downloaded.get("status", 200), "error": f"non-pdf {ctype}", "failed": True}
            # Cache the exact streamed bytes for offline rebuilds/resume.
            try:
                os.makedirs(RAWDIR, exist_ok=True)
                shutil.copyfile(path, cached_path)
            except Exception:
                pass
        rec = extract_pdf_path(path, url=url, parent=parent, ocr=ocr)
        rec["source"] = source
        if file_hash:
            rec["hash"] = file_hash
        return rec
    except Exception as e:
        return {"url": url, "error": str(e)[:500], "failed": True}
    finally:
        if owns_temp and temp_path:
            try:
                os.unlink(temp_path)
            except OSError:
                pass


def sitemap_urls() -> list[str]:
    urls = []
    for sm in SITEMAP_URLS:
        try:
            r = session().get(sm, timeout=(10, 30))
            if r.status_code != 200:
                continue
            locs = re.findall(r"<loc>\s*(.*?)\s*</loc>", r.text, re.I | re.S)
            for loc in locs:
                loc = loc.replace("&amp;", "&").strip()
                cu = canonical(loc)
                if cu:
                    urls.append(cu)
        except Exception:
            continue
    return list(dict.fromkeys(urls))


def nav_links_from_home() -> list[str]:
    out = []
    try:
        r = session().get("https://adityatekkali.edu.in/", timeout=(10, 30))
        soup = BeautifulSoup(r.text, "html.parser")
        for a in soup.find_all("a", href=True):
            cu = canonical(a["href"], r.url)
            if cu:
                out.append(cu)
    except Exception:
        pass
    return out


def pdf_priority(url: str) -> int:
    low = url.lower()
    score = 0
    # Faculty profile PDFs are first-class knowledge documents (they carry
    # qualifications, experience, responsibilities and publications), so they
    # outrank generic circulars/downloads when the general PDF cap applies.
    if "faculty/profiles/" in low:
        score += 120
    for i, key in enumerate(PRIORITY):
        if key in low:
            score += max(1, 30 - i)
    if re.search(r"ar[-_]?\d\d", low):
        score += 35
    if "syllabus" in low or "course" in low or "regulation" in low:
        score += 30
    if "fee" in low or "hostel" in low or "transport" in low:
        score += 25
    if "admission" in low or "cat-b" in low or "brochure" in low:
        score += 20
    if re.search(r"circulars?/20(2[4-9])", low):
        score += 15
    if "question" in low or "qp_" in low or "mid" in low:
        score -= 20
    return score


def crawl(args) -> None:
    os.makedirs(OUTDIR, exist_ok=True)
    os.makedirs(RAWDIR, exist_ok=True)
    started = time.time()
    failures = []
    excluded = []
    pages = {}
    pdfs = {}
    files = {}
    queued_html = deque()
    queued_pdf = deque()
    queued_files = deque()
    queued_images = deque()
    seen_html = set()
    seen_pdf = set()
    seen_files = set()
    seen_images = set()
    parents = {}

    def enqueue(u: str, parent: str = ""):
        cu = canonical(u)
        if not cu:
            return
        if parent:
            parents.setdefault(cu, canonical(parent) or parent)
        if is_pdf(cu):
            if cu in seen_pdf:
                return
            if is_excluded(cu):
                excluded.append({"url": cu, "reason": "excluded-path"})
                return
            seen_pdf.add(cu)
            if "faculty/profiles/" in cu.lower() and not args.faculty_profiles:
                excluded.append({"url": cu, "reason": "faculty-profile-pdf excluded by --no-faculty-profiles"})
                return
            queued_pdf.append(cu)
        elif is_image_file(cu):
            if cu in seen_images or cu in seen_files:
                return
            if is_excluded(cu):
                excluded.append({"url": cu, "reason": "excluded-path"})
                return
            seen_images.add(cu)
            queued_images.append(cu)
        elif is_supported_file(cu):
            if cu in seen_files:
                return
            if is_excluded(cu):
                excluded.append({"url": cu, "reason": "excluded-path"})
                return
            seen_files.add(cu)
            queued_files.append(cu)
        else:
            if cu in seen_html:
                return
            if is_excluded(cu):
                excluded.append({"url": cu, "reason": "excluded-path"})
                return
            seen_html.add(cu)
            queued_html.append(cu)

    for u in START_URLS:
        enqueue(u)
    for u in sitemap_urls():
        enqueue(u)
    for u in nav_links_from_home():
        enqueue(u)

    print(f"seed: html={len(queued_html)} pdf={len(queued_pdf)} files={len(queued_files)} images={len(queued_images)}", flush=True)

    # ---- HTML BFS ----
    html_done = 0
    while queued_html and html_done < args.max_html:
        batch = []
        while queued_html and len(batch) < args.workers:
            batch.append(queued_html.popleft())
        with cf.ThreadPoolExecutor(max_workers=args.workers) as ex:
            futures = {ex.submit(fetch_html, u, args.force, args.js, args.offline): u for u in batch}
            for fut in cf.as_completed(futures):
                u = futures[fut]
                try:
                    page = fut.result()
                except Exception as e:
                    failures.append({"url": u, "error": str(e)[:400], "kind": "html"})
                    continue
                html_done += 1
                if page.get("failed"):
                    failures.append({"url": u, "kind": "html", **{k: page.get(k) for k in ("status", "error") if page.get(k)}})
                    continue
                pages[page["url"]] = page
                for pl in page.get("pdfLinks", []):
                    enqueue(pl["url"], page["url"])
                for fl in page.get("fileLinks", []) or []:
                    enqueue(fl["url"], page["url"])
                for il in page.get("imageLinks", []) or []:
                    enqueue(il["url"], page["url"])
                # Faculty cards link to profile PDFs via onclick buttons, which
                # never appear in pdfLinks. Queue those URLs explicitly or most
                # profile PDFs are never even discovered.
                for fe in page.get("facultyEntries", []) or []:
                    if fe.get("profileUrl"):
                        enqueue(fe["profileUrl"], page["url"])
                # Discover additional HTML links from raw HTML cache / live body.
                raw = read_cache(page["url"])
                if raw:
                    soup = BeautifulSoup(raw, "html.parser")
                    for a in soup.find_all("a", href=True):
                        enqueue(a["href"] if "://" in a["href"] else urljoin(page["url"], a["href"]), page["url"])
                    for img in soup.find_all("img"):
                        src = img.get("src") or img.get("data-src") or ""
                        if src:
                            enqueue(src if "://" in src else urljoin(page["url"], src), page["url"])
                if html_done % 20 == 0:
                    print(f"html {html_done}: pages={len(pages)} queued={len(queued_html)} pdfq={len(queued_pdf)}", flush=True)

    # Sitemap non-PDF documents sometimes have no links; try the URL list directly.
    for u in sitemap_urls():
        if u not in pages and not is_pdf(u) and u not in seen_html:
            enqueue(u)
    # small second pass (only if under cap)
    while queued_html and html_done < args.max_html:
        u = queued_html.popleft()
        page = fetch_html(u, args.force, args.js, args.offline)
        html_done += 1
        if page.get("failed"):
            failures.append({"url": u, "kind": "html", **{k: page.get(k) for k in ("status", "error") if page.get(k)}})
        else:
            pages[page["url"]] = page
            for pl in page.get("pdfLinks", []):
                enqueue(pl["url"], page["url"])
            for fl in page.get("fileLinks", []) or []:
                enqueue(fl["url"], page["url"])
            for il in page.get("imageLinks", []) or []:
                enqueue(il["url"], page["url"])
            for fe in page.get("facultyEntries", []) or []:
                if fe.get("profileUrl"):
                    enqueue(fe["profileUrl"], page["url"])

    # ---- PDFs ----
    # Separate budgets: faculty profiles (up to --max-faculty-profiles) are
    # always attempted, and the general --max-pdfs cap applies to the rest.
    # This prevents 300+ profile PDFs from either starving the syllabus/fee
    # documents or being starved by them.
    queued = list(queued_pdf)
    profile_pdfs = sorted([u for u in queued if "faculty/profiles/" in u.lower()], key=lambda u: -pdf_priority(u))
    other_pdfs = sorted([u for u in queued if "faculty/profiles/" not in u.lower()], key=lambda u: -pdf_priority(u))
    pdf_list = profile_pdfs[: args.max_faculty_profiles] + other_pdfs[: args.max_pdfs]
    print(f"pdf: downloading/extracting {len(pdf_list)}", flush=True)
    pdf_done = 0

    def work_pdf(u):
        return fetch_pdf(u, force=args.force, offline=args.offline, ocr=not args.no_ocr, parent=parents.get(u, ""))

    with cf.ThreadPoolExecutor(max_workers=max(2, min(args.workers, 8))) as ex:
        futures = {ex.submit(work_pdf, u): u for u in pdf_list}
        for fut in cf.as_completed(futures):
            u = futures[fut]
            try:
                rec = fut.result()
            except Exception as e:
                failures.append({"url": u, "kind": "pdf", "error": str(e)[:400]})
                continue
            pdf_done += 1
            if rec.get("failed"):
                failures.append({"url": u, "kind": "pdf", **{k: rec.get(k) for k in ("status", "error") if rec.get(k)}})
                continue
            pdfs[rec["url"]] = rec
            if pdf_done % 20 == 0:
                print(f"pdf {pdf_done}/{len(pdf_list)}: ok={len(pdfs)}", flush=True)

    # ---- Non-PDF files + images (Office/text/archives/images) ----
    if not getattr(args, "no_files", False):
        try:
            import file_ingest as file_mod
        except Exception:
            try:
                from scraper import file_ingest as file_mod
            except Exception:
                file_mod = None
        if file_mod is not None:
            file_list = sorted(queued_files, key=lambda u: -pdf_priority(u))[: getattr(args, "max_files", 2000)]
            image_list = sorted(queued_images, key=lambda u: -pdf_priority(u))[: getattr(args, "max_images", 500)]
            all_files = file_list + image_list
            print(f"files: downloading/extracting {len(all_files)} (docs={len(file_list)} images={len(image_list)})", flush=True)
            file_done = 0

            def work_file(u):
                return file_mod.fetch_file(u, parent=parents.get(u, ""), ocr=not args.no_ocr)

            with cf.ThreadPoolExecutor(max_workers=max(2, min(args.workers, 8))) as ex:
                futures = {ex.submit(work_file, u): u for u in all_files}
                for fut in cf.as_completed(futures):
                    u = futures[fut]
                    try:
                        records = fut.result()
                    except Exception as e:
                        failures.append({"url": u, "kind": "file", "error": str(e)[:400]})
                        continue
                    if isinstance(records, dict):
                        records = [records]
                    for rec in records or []:
                        file_done += 1
                        if rec.get("failed"):
                            failures.append({"url": rec.get("url") or u, "kind": rec.get("kind") or "file", "status": rec.get("status"), "error": rec.get("error") or "file extraction failed"})
                            continue
                        if rec.get("url"):
                            files[rec["url"]] = rec
                    if file_done % 20 == 0:
                        print(f"files {file_done}: ok={len(files)}", flush=True)
        else:
            print("files: file_ingest unavailable; supported files recorded as skipped in coverage", flush=True)
            for u in list(queued_files) + list(queued_images):
                excluded.append({"url": u, "reason": "file_ingest unavailable in this environment"})

    # On partial runs preserve cache-backed old records so we never silently drop coverage.
    old_pages = []
    old_pdfs = []
    old_files = []
    try:
        if os.path.exists(os.path.join(OUTDIR, "pages.json")):
            old_pages = json.load(open(os.path.join(OUTDIR, "pages.json"), encoding="utf-8"))
        if os.path.exists(os.path.join(OUTDIR, "pdfs.json")):
            old_pdfs = json.load(open(os.path.join(OUTDIR, "pdfs.json"), encoding="utf-8"))
        if os.path.exists(os.path.join(OUTDIR, "files.json")):
            old_files = json.load(open(os.path.join(OUTDIR, "files.json"), encoding="utf-8"))
    except Exception:
        pass
    # Multiple passes accumulate coverage: a later pass with a higher
    # --max-pdfs must not drop records fetched by an earlier pass.
    for p in old_pages:
        pages.setdefault(p["url"], p)
    for p in old_pdfs:
        pdfs.setdefault(p["url"], p)
    for p in old_files:
        if p.get("url"):
            files.setdefault(p["url"], p)

    page_list = sorted(pages.values(), key=lambda p: p["url"])
    pdf_list_out = sorted(pdfs.values(), key=lambda p: p["url"])
    file_list_out = sorted(files.values(), key=lambda p: p["url"])
    failures = sorted(failures, key=lambda f: f.get("url", ""))
    excluded = sorted(excluded, key=lambda f: f.get("url", ""))

    with _write_lock:
        json.dump(page_list, open(os.path.join(OUTDIR, "pages.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        json.dump(pdf_list_out, open(os.path.join(OUTDIR, "pdfs.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        json.dump(file_list_out, open(os.path.join(OUTDIR, "files.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        json.dump(failures, open(os.path.join(OUTDIR, "failures.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        json.dump(excluded, open(os.path.join(OUTDIR, "excluded.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    thin = [p for p in page_list if len(p.get("text", "")) < 150]
    no_text_pdfs = [p for p in pdf_list_out if len(p.get("text", "").strip()) < 50]
    manifest = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "elapsedSec": round(time.time() - started, 1),
        "htmlIndexed": len(page_list),
        "htmlThin": len(thin),
        "htmlFailed": len([f for f in failures if f.get("kind") == "html"]),
        "pdfIndexed": len(pdf_list_out),
        "pdfNeedsOcr": sum(1 for p in pdf_list_out if p.get("needsOcr")),
        "pdfOcred": sum(1 for p in pdf_list_out if p.get("ocr")),
        "pdfFailed": len([f for f in failures if f.get("kind") == "pdf"]),
        "filesIndexed": len(file_list_out),
        "filesFailed": len([f for f in failures if f.get("kind") not in ("pdf", "html")]),
        "fileChars": sum(len(p.get("text", "")) for p in file_list_out),
        "facultyProfilePdfs": len([p for p in pdf_list_out if "faculty/profiles/" in p["url"].lower()]),
        "pdfBytes": sum(int(p.get("bytes", 0)) for p in pdf_list_out),
        "htmlChars": sum(len(p.get("text", "")) for p in page_list),
        "pdfChars": sum(len(p.get("text", "")) for p in pdf_list_out),
        "tables": sum(len(p.get("tables", [])) for p in page_list) + sum(len(p.get("tables", [])) for p in pdf_list_out) + sum(len(p.get("tables", [])) for p in file_list_out),
        "images": sum(len(p.get("images", [])) for p in page_list),
        "excluded": len(excluded),
        "sitemapUrls": len(sitemap_urls()),
    }
    json.dump(manifest, open(os.path.join(OUTDIR, "manifest.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(json.dumps(manifest, indent=2), flush=True)
    print(f"wrote {OUTDIR}", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fast", action="store_true", help="use cached pages/PDFs where available")
    ap.add_argument("--force", action="store_true", help="ignore cache for page/PDF bodies")
    ap.add_argument("--offline", action="store_true", help="rebuild from raw cache only")
    ap.add_argument("--js", action="store_true", default=True, help="Playwright fallback for JS shells")
    ap.add_argument("--no-js", dest="js", action="store_false")
    ap.add_argument("--faculty-profiles", action="store_true", default=True, help="download faculty profile PDFs (default on)")
    ap.add_argument("--no-faculty-profiles", dest="faculty_profiles", action="store_false", help="exclude faculty profile PDFs")
    ap.add_argument("--max-faculty-profiles", type=int, default=MAX_FACULTY_PROFILE_PDFS, help="cap for faculty profile PDFs (separate from --max-pdfs)")
    ap.add_argument("--no-ocr", action="store_true")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--max-html", type=int, default=MAX_HTML_DEFAULT)
    ap.add_argument("--max-pdfs", type=int, default=MAX_PDF_DEFAULT)
    ap.add_argument("--max-files", type=int, default=int(os.environ.get("MAX_FILES", "2000")), help="cap for Office/text/archive files (separate from PDFs/images)")
    ap.add_argument("--max-images", type=int, default=int(os.environ.get("MAX_IMAGES", "500")), help="cap for standalone OCR image files")
    ap.add_argument("--no-files", action="store_true", help="skip non-PDF Office/text/archive/image files")
    args = ap.parse_args()
    if args.fast:
        args.force = False
    crawl(args)


if __name__ == "__main__":
    main()
