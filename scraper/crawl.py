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
import sys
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
    ".jpg", ".jpeg", ".png", ".gif", ".zip", ".rar", ".7z", ".doc", ".docx",
    ".xls", ".xlsx", ".ppt", ".pptx", ".mp4", ".mp3", ".avi", ".svg", ".webp",
    ".css", ".js", ".ico", ".woff", ".woff2", ".ttf", ".eot", ".xml", ".json",
)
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
MAX_PDF_BYTES = int(os.environ.get("MAX_PDF_BYTES", str(25 * 1024 * 1024)))
MAX_PDF_CHARS = int(os.environ.get("MAX_PDF_CHARS", "800000"))
# Syllabus books run 80-230 pages; keeping only the first 60 page texts
# silently dropped every later year/semester's detailed pages from the KB.
MAX_PAGE_TEXTS = int(os.environ.get("MAX_PAGE_TEXTS", "240"))
OCR_MAX_PAGES = int(os.environ.get("OCR_MAX_PAGES", "12"))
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


def is_pdf(url: str) -> bool:
    return urlparse(url).path.lower().endswith(".pdf")


def is_excluded(url: str) -> bool:
    low = url.lower()
    if any(low.endswith(ext) for ext in SKIP_EXT):
        return True
    if any(part in low for part in EXCLUDE_PATTERNS):
        return True
    if "qpdownloads.php" in low or "qp_uploads" in low:
        return True
    return False


def cache_key(url: str) -> str:
    return hashlib.sha1(url.encode("utf-8")).hexdigest()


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
    for a in soup.find_all("a", href=True):
        href = canonical(a["href"], url)
        if href and is_pdf(href) and href not in seen_pdf:
            label = " ".join(a.get_text(" ").split())
            seen_pdf.add(href)
            pdf_links.append({"url": href, "label": label[:220]})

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
    if offline and cached is not None:
        page = extract_page(cached, url)
        page["source"] = "cache"
        return page
    if not force and cached is not None:
        page = extract_page(cached, url)
        page["source"] = "cache"
        return page
    try:
        r = session().get(url, timeout=(10, 30), allow_redirects=True)
        if r.status_code in (404, 410):
            return {"url": url, "status": r.status_code, "error": f"HTTP {r.status_code}", "failed": True}
        if r.status_code >= 400:
            return {"url": url, "status": r.status_code, "error": f"HTTP {r.status_code}", "failed": True}
        final = canonical(r.url) or url
        ctype = (r.headers.get("content-type") or "").lower()
        if "html" not in ctype and not (ctype.startswith("text/") or "xml" in ctype):
            return {"url": url, "status": r.status_code, "error": f"non-html content-type {ctype}", "failed": True}
        if len(r.content) > MAX_HTML_BYTES:
            return {"url": url, "status": r.status_code, "error": "html too large", "failed": True}
        html = decode_html(r.content, r)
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


def pdf_text(path_bytes: bytes) -> dict:
    import pypdf

    out = {"pages": 0, "pageTexts": [], "text": "", "extractor": "pypdf"}
    try:
        reader = pypdf.PdfReader(io.BytesIO(path_bytes))
        out["pages"] = len(reader.pages)
        texts = []
        for page in reader.pages:
            try:
                texts.append(page.extract_text() or "")
            except Exception:
                texts.append("")
        out["pageTexts"] = texts
        out["text"] = clean_lines("\n".join(texts))
        out["metaTitle"] = str((reader.metadata or {}).get("/Title", "") or "").strip()
    except Exception as e:
        out["extractError"] = str(e)[:300]
    if len(out["text"]) < 60:
        try:
            import pymupdf

            doc = pymupdf.open(stream=path_bytes, filetype="pdf")
            out["pages"] = doc.page_count
            texts = []
            for page in doc:
                texts.append(page.get_text("text") or "")
            doc.close()
            out["pageTexts"] = texts
            out["text"] = clean_lines("\n".join(texts))
            out["extractor"] = "pymupdf"
            if len(out["text"]) < 20:
                out["text"] = ""
        except Exception as e:
            out["extractError2"] = str(e)[:300]
    return out


def ocr_pdf(path_bytes: bytes, page_count: int) -> str:
    """OCR rendered pages with RapidOCR when available (offline, no API)."""
    global _ocr_engine
    try:
        import pymupdf
        import numpy as np
    except Exception:
        return ""
    with _ocr_lock:
        if _ocr_engine is None:
            from rapidocr_onnxruntime import RapidOCR

            _ocr_engine = RapidOCR()
        engine = _ocr_engine
    doc = pymupdf.open(stream=path_bytes, filetype="pdf")
    texts = []
    for i in range(min(page_count or 1, OCR_MAX_PAGES)):
        try:
            page = doc[i]
            pix = page.get_pixmap(dpi=180, alpha=False)
            img = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
            result, _ = engine(img)
            if result:
                texts.append(" ".join(str(x[1]) for x in result))
        except Exception:
            continue
    doc.close()
    return clean_lines("\n".join(texts))


def fetch_pdf(url: str, force: bool = False, offline: bool = False, ocr: bool = True) -> dict:
    cached = read_cache(url, binary=True)
    if offline and cached is None:
        return {"url": url, "error": "no cached PDF", "failed": True}
    if not force and cached is not None:
        data = cached
        source = "cache"
    else:
        try:
            r = session().get(url, timeout=(10, 45), allow_redirects=True)
            if r.status_code in (404, 410):
                return {"url": url, "status": r.status_code, "error": f"HTTP {r.status_code}", "failed": True}
            if r.status_code >= 400:
                return {"url": url, "status": r.status_code, "error": f"HTTP {r.status_code}", "failed": True}
            ctype = (r.headers.get("content-type") or "").lower()
            if "pdf" not in ctype and not url.lower().endswith(".pdf"):
                return {"url": url, "status": r.status_code, "error": f"non-pdf {ctype}", "failed": True}
            if len(r.content) > MAX_PDF_BYTES:
                return {"url": url, "status": r.status_code, "error": "pdf too large", "failed": True}
            data = r.content
            source = "live"
            write_cache(canonical(r.url) or url, data, binary=True)
        except Exception as e:
            return {"url": url, "error": str(e)[:500], "failed": True}

    parsed = pdf_text(data)
    text = parsed.get("text", "")
    ocr_used = False
    if len(text.strip()) < 80 and ocr and parsed.get("pages", 0) > 0:
        try:
            ocr_text = ocr_pdf(data, parsed.get("pages", 0))
        except Exception:
            ocr_text = ""
        if len(ocr_text.strip()) >= 30:
            text = ocr_text
            ocr_used = True
            parsed["extractor"] = "rapidocr"
            parsed["pageTexts"] = [ocr_text]
    title = parsed.get("metaTitle") or ""
    if len(title) < 4:
        name = unquote(os.path.basename(urlparse(url).path)).replace("_", " ").replace("-", " ")
        title = re.sub(r"\s+", " ", re.sub(r"\.pdf$", "", name, flags=re.I)).strip()
    text = text[:MAX_PDF_CHARS]
    return {
        "url": url,
        "title": clean_lines(title),
        "text": text,
        "pages": parsed.get("pages", 0),
        "pageTexts": [t[:20000] for t in parsed.get("pageTexts", [])][:MAX_PAGE_TEXTS],
        "bytes": len(data),
        "extractor": parsed.get("extractor", ""),
        "ocr": ocr_used,
        "needsOcr": len(text.strip()) < 80,
        "status": 200,
        "source": source,
    }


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
    queued_html = deque()
    queued_pdf = deque()
    seen_html = set()
    seen_pdf = set()

    def enqueue(u: str):
        cu = canonical(u)
        if not cu:
            return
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

    print(f"seed: html={len(queued_html)} pdf={len(queued_pdf)}", flush=True)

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
                    enqueue(pl["url"])
                # Faculty cards link to profile PDFs via onclick buttons, which
                # never appear in pdfLinks. Queue those URLs explicitly or most
                # profile PDFs are never even discovered.
                for fe in page.get("facultyEntries", []) or []:
                    if fe.get("profileUrl"):
                        enqueue(fe["profileUrl"])
                # Discover additional HTML links from raw HTML cache / live body.
                raw = read_cache(page["url"])
                if raw:
                    soup = BeautifulSoup(raw, "html.parser")
                    for a in soup.find_all("a", href=True):
                        enqueue(a["href"] if "://" in a["href"] else urljoin(page["url"], a["href"]))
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
                enqueue(pl["url"])
            for fe in page.get("facultyEntries", []) or []:
                if fe.get("profileUrl"):
                    enqueue(fe["profileUrl"])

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
        return fetch_pdf(u, force=args.force, offline=args.offline, ocr=not args.no_ocr)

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

    # On partial runs preserve cache-backed old records so we never silently drop coverage.
    old_pages = []
    old_pdfs = []
    try:
        if os.path.exists(os.path.join(OUTDIR, "pages.json")):
            old_pages = json.load(open(os.path.join(OUTDIR, "pages.json"), encoding="utf-8"))
        if os.path.exists(os.path.join(OUTDIR, "pdfs.json")):
            old_pdfs = json.load(open(os.path.join(OUTDIR, "pdfs.json"), encoding="utf-8"))
    except Exception:
        pass
    # Multiple passes accumulate coverage: a later pass with a higher
    # --max-pdfs must not drop records fetched by an earlier pass.
    for p in old_pages:
        pages.setdefault(p["url"], p)
    for p in old_pdfs:
        pdfs.setdefault(p["url"], p)

    page_list = sorted(pages.values(), key=lambda p: p["url"])
    pdf_list_out = sorted(pdfs.values(), key=lambda p: p["url"])
    failures = sorted(failures, key=lambda f: f.get("url", ""))
    excluded = sorted(excluded, key=lambda f: f.get("url", ""))

    with _write_lock:
        json.dump(page_list, open(os.path.join(OUTDIR, "pages.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        json.dump(pdf_list_out, open(os.path.join(OUTDIR, "pdfs.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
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
        "facultyProfilePdfs": len([p for p in pdf_list_out if "faculty/profiles/" in p["url"].lower()]),
        "pdfBytes": sum(int(p.get("bytes", 0)) for p in pdf_list_out),
        "htmlChars": sum(len(p.get("text", "")) for p in page_list),
        "pdfChars": sum(len(p.get("text", "")) for p in pdf_list_out),
        "tables": sum(len(p.get("tables", [])) for p in page_list),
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
    args = ap.parse_args()
    if args.fast:
        args.force = False
    crawl(args)


if __name__ == "__main__":
    main()
