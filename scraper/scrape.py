"""
AITAM website & PDF scraper with priority crawling, PDF extraction, and change detection.
Run:  pip install requests beautifulsoup4 pypdf
      python scraper/scrape.py
Output: data/college_data.json
"""
import hashlib
import io
import json
import os
import re
import sys
import time
from collections import deque
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urljoin, urlparse, urlunparse

import requests
from bs4 import BeautifulSoup
from pypdf import PdfReader

START = os.environ.get("START_URL", "https://adityatekkali.edu.in").rstrip("/")
MAX_PAGES = int(os.environ.get("MAX_PAGES", 360))
MAX_PDF_BYTES = int(os.environ.get("MAX_PDF_BYTES", 10 * 1024 * 1024))  # 10 MB
MAX_SYLLABUS_PDF_BYTES = int(os.environ.get("MAX_SYLLABUS_PDF_BYTES", 30 * 1024 * 1024))  # 30 MB for autonomous syllabus books
MAX_PDF_CHARS = int(os.environ.get("MAX_PDF_CHARS", 100000))
OUT = os.path.join(os.path.dirname(__file__), "..", "data", "college_data.json")

ALLOWED_HOSTS = {"adityatekkali.edu.in", "exams.adityatekkali.edu.in"}

PRIORITY_SEEDS = [
    "https://adityatekkali.edu.in/",
    "https://adityatekkali.edu.in/autonomous.php",
    "https://adityatekkali.edu.in/curriculum_AR23.php",
    "https://exams.adityatekkali.edu.in/",
    "https://exams.adityatekkali.edu.in/circulars.php",
    "https://exams.adityatekkali.edu.in/results.php",
    "https://adityatekkali.edu.in/admissions.php",
    "https://adityatekkali.edu.in/admissions_nri.php",
    "https://adityatekkali.edu.in/admission_statistics.php",
    "https://adityatekkali.edu.in/admissionstaff.php",
    "https://adityatekkali.edu.in/collegefee.php",
    "https://adityatekkali.edu.in/btech.php",
    "https://adityatekkali.edu.in/mtech.php",
    "https://adityatekkali.edu.in/diploma.php",
    "https://adityatekkali.edu.in/managementstudies.php",
    "https://adityatekkali.edu.in/mca.php",
    "https://adityatekkali.edu.in/bba.php",
    "https://adityatekkali.edu.in/bca.php",
    "https://adityatekkali.edu.in/placements.php",
    "https://adityatekkali.edu.in/placementdetails.php",
    "https://adityatekkali.edu.in/hostels.php",
    "https://adityatekkali.edu.in/transport.php",
    "https://adityatekkali.edu.in/departments.php",
    "https://adityatekkali.edu.in/faculty.php",
    "https://adityatekkali.edu.in/library.php",
    "https://adityatekkali.edu.in/otherfacilities.php",
    "https://adityatekkali.edu.in/contact.php",
    "https://adityatekkali.edu.in/about.php",
    "https://adityatekkali.edu.in/Files/admissions/procedure.pdf",
    "https://adityatekkali.edu.in/Files/placements/PLACEMENTS-2025-26.pdf",
    "https://adityatekkali.edu.in/Files/placements/PLACEMENTS-2024-25.pdf",
]

SKIP_EXT = (
    ".jpg", ".jpeg", ".png", ".gif", ".zip", ".rar", ".7z", ".doc", ".docx",
    ".xls", ".xlsx", ".ppt", ".pptx", ".mp4", ".mp3", ".avi", ".svg", ".webp",
    ".css", ".js", ".ico", ".woff", ".woff2", ".ttf", ".eot",
)

JUNK_URL_PARTS = (
    "login", "signin", "signup", "logout", "forgot", "reset", "admin",
    "wp-admin", "qpdownloads.php", "feedbacksystem.php", "order=", "dir=",
    "gallery.php", "lessonplans.php", "academicaudit.php", "internalreport.php",
    "internalreports.php", "magazine.php", "midquestionpapers.php",
)

PRIORITY_KEYWORDS = (
    "notice", "announce", "news", "event", "circular", "exam", "result",
    "admission", "fee", "hostel", "transport", "placement", "recruit",
    "contact", "department", "faculty", "disclosure", "procedure", "brochure",
    "afrc", "cat-b", "scholarship", "syllabus", "regulation",
)

JUNK_TEXT_SNIPPETS = (
    "How to Change my Plan using PayPal?",
    "Cras justo odio Dapibus ac facilisis in Morbi leo risus Porta ac consectetur ac Vestibulum at eros",
    "Quick Loading",
    "Cancel Preloader",
)


def norm_host(u):
    h = urlparse(u).netloc.lower()
    return h[4:] if h.startswith("www.") else h


def canonical_url(u):
    p = urlparse(u.split("#")[0].strip())
    if p.scheme not in ("http", "https"):
        return ""
    h = p.netloc.lower()
    if h.startswith("www."):
        h = h[4:]
    if h not in ALLOWED_HOSTS:
        return ""
    path = p.path or "/"
    if path in ("/index.php", "/index.html"):
        path = "/"
    if len(path) > 1 and path.endswith("/"):
        path = path.rstrip("/")
    query = f"?{p.query}" if p.query else ""
    return urlunparse(("https", h, path, "", query, ""))


def is_junk_url(u):
    low = u.lower()
    if any(low.endswith(ext) for ext in SKIP_EXT):
        return True
    if any(part in low for part in JUNK_URL_PARTS):
        return True
    # Skip archived pre-AR20 legacy syllabus PDFs to keep active curriculum prioritized
    if low.endswith(".pdf") and any(
        old in low for old in ("ar13", "ar-13", "ar16", "ar-16", "ar17", "ar-17", "ar18", "ar-18", "ar19", "ar-19", "r-17", "mtech_cse.pdf")
    ):
        return True
    return False


def is_priority_url(u):
    low = u.lower()
    if low in {canonical_url(s) for s in PRIORITY_SEEDS}:
        return True
    if low.endswith(".pdf") and ("faculty/profiles" in low or "/tpc/" in low):
        return False
    if low.endswith(".pdf") and any(k in low for k in ("/files/autonomous/", "/files/regulations/", "ar25", "ar-25", "ar23", "ar-23", "ar26", "ar-26", "syllabus")):
        return True
    return any(k in low for k in PRIORITY_KEYWORDS)


def content_hash(title, text):
    return hashlib.sha256(f"{title}\n{text}".encode("utf-8")).hexdigest()


def parse_last_modified(headers):
    lm = headers.get("Last-Modified")
    if not lm:
        return ""
    try:
        dt = parsedate_to_datetime(lm)
        return dt.strftime("%Y-%m-%d")
    except Exception:
        return ""


def infer_date_from_url_or_text(url, title, text):
    # Match ISO dates like 2026-11-03
    m = re.search(r"\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b", f"{title} {text[:400]}")
    if m:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    # Match DD.MM.YYYY or DD-MM-YYYY
    m = re.search(r"\b(\d{1,2})[./-](\d{1,2})[./-](20\d{2})\b", f"{title} {text[:400]}")
    if m:
        d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    # Match /circulars/YYYY/M/DDMMYYnn.pdf
    m = re.search(r"/circulars/(20\d{2})/(\d{1,2})/(\d{2})(\d{2})(\d{2})\d+\.pdf", url.lower())
    if m:
        y, _, dd, mm, yy = int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4)), int(m.group(5))
        if 1 <= mm <= 12 and 1 <= dd <= 31 and y == 2000 + yy:
            return f"{y:04d}-{mm:02d}-{dd:02d}"
    return ""


def clean_text(raw):
    txt = " ".join(raw.split())
    for snip in JUNK_TEXT_SNIPPETS:
        txt = txt.replace(snip, "")
    return " ".join(txt.split())


def extract_circular_links_summary(soup, base_url):
    """Capture linked circular/notice titles and URLs on HTML pages (helps when PDFs are scanned)."""
    items = []
    seen_links = set()
    for a in soup.find_all("a", href=True):
        href = canonical_url(urljoin(base_url, a["href"]))
        if not href or href in seen_links:
            continue
        if href.lower().endswith(".pdf") or "circular" in href.lower():
            label = " ".join(a.get_text(" ").split())
            if len(label) >= 8 and label.lower() not in ("download", "view file", "click here"):
                seen_links.add(href)
                items.append(f"{label} ({href})")
    if not items:
        return ""
    return " Linked Notices and Documents: " + " | ".join(items[:40])


def extract_table_rows_with_links(soup, base_url):
    """Preserve tabular notice/syllabus rows with all linked PDF URLs."""
    rows_out = []
    for tr in soup.find_all("tr"):
        cells = []
        pdf_urls = []
        for td in tr.find_all(["td", "th"]):
            txt = " ".join(td.get_text(" ").split())
            if txt and txt.lower() != "download":
                cells.append(txt)
            for a in td.find_all("a", href=True):
                if ".pdf" in a["href"].lower():
                    pu = canonical_url(urljoin(base_url, a["href"]))
                    if pu and pu not in pdf_urls:
                        pdf_urls.append(pu)
        if cells and pdf_urls:
            rows_out.append(f"{' - '.join(cells)} ({', '.join(pdf_urls)})")
    if not rows_out:
        return ""
    return " Notice/Document Table: " + " | ".join(rows_out[:80])


def load_existing(path):
    if not os.path.exists(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, list):
            return {}
        out = {}
        for item in data:
            if not isinstance(item, dict) or not item.get("url"):
                continue
            if str(item.get("text", "")).startswith("This is placeholder content."):
                continue
            cu = canonical_url(item["url"]) or item["url"]
            out[cu] = item
        return out
    except Exception:
        return {}


def url_is_404(session, url):
    try:
        r = session.head(url, timeout=(6, 10), allow_redirects=True)
        if r.status_code in (404, 410):
            return True
        if r.status_code == 405:
            with session.get(url, timeout=(6, 10), stream=True, allow_redirects=True) as g:
                return g.status_code in (404, 410)
    except Exception:
        return False
    return False


def main():
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    existing = load_existing(OUT)

    session = requests.Session()
    session.headers["User-Agent"] = "Mozilla/5.0 (AITAM-chatbot-scraper)"

    priority_html_q = deque()
    priority_pdf_q = deque()
    normal_q = deque()
    queued = set()
    visited = set()

    def enqueue(u, high=False):
        cu = canonical_url(u)
        if not cu or cu in visited or cu in queued or is_junk_url(cu):
            return
        queued.add(cu)
        if high or is_priority_url(cu):
            if cu.lower().endswith(".pdf"):
                if any(k in cu.lower() for k in ("/files/autonomous/", "/files/regulations/", "/files/admissions/", "/files/placements/", "ar25", "ar-25", "ar23", "ar-23", "ar26", "ar-26")):
                    priority_pdf_q.appendleft(cu)
                else:
                    priority_pdf_q.append(cu)
            else:
                priority_html_q.append(cu)
        else:
            normal_q.append(cu)

    enqueue(START, high=True)
    for s in PRIORITY_SEEDS:
        enqueue(s, high=True)

    results = {}
    seen_hashes = set()
    footer_saved = False
    removed_urls = set()
    pdf_saved = 0
    pdf_attempts = 0
    max_pdfs = int(os.environ.get("MAX_PDFS", 120))
    max_pdf_attempts = int(os.environ.get("MAX_PDF_ATTEMPTS", 250))
    stats = {"new": 0, "changed": 0, "removed": 0, "unchanged": 0, "needs_ocr": 0, "skipped_large": 0}

    # Drop any previously stored junk URLs right away
    for old_u in list(existing.keys()):
        if is_junk_url(old_u):
            existing.pop(old_u)
            removed_urls.add(old_u)

    while (priority_html_q or priority_pdf_q or normal_q) and len(visited) < MAX_PAGES:
        if priority_html_q:
            url = priority_html_q.popleft()
        elif priority_pdf_q and pdf_saved < max_pdfs and pdf_attempts < max_pdf_attempts:
            url = priority_pdf_q.popleft()
        elif normal_q:
            url = normal_q.popleft()
        else:
            break
        if url in visited:
            continue
        if url.lower().endswith(".pdf"):
            if pdf_saved >= max_pdfs or pdf_attempts >= max_pdf_attempts:
                continue
            pdf_attempts += 1
        visited.add(url)

        try:
            with session.get(url, timeout=(8, 15), stream=True, allow_redirects=True) as r:
                if r.status_code in (404, 410):
                    if url in existing:
                        removed_urls.add(url)
                    continue
                if r.status_code >= 400:
                    continue

                final_url = canonical_url(r.url)
                if not final_url:
                    continue
                ctype = r.headers.get("content-type", "").lower()
                is_pdf = "application/pdf" in ctype or final_url.lower().endswith(".pdf")

                if not is_pdf and "text/html" not in ctype:
                    continue

                pdf_cap = (
                    MAX_SYLLABUS_PDF_BYTES
                    if is_pdf and ("/files/autonomous/" in final_url.lower() or "/files/regulations/" in final_url.lower())
                    else MAX_PDF_BYTES
                )
                cl = r.headers.get("Content-Length")
                if is_pdf and cl and cl.isdigit() and int(cl) > pdf_cap:
                    stats["skipped_large"] += 1
                    print(f"skip >{pdf_cap/1024/1024:.0f}MB ({int(cl)/1024/1024:.1f} MB): {final_url}", flush=True)
                    continue

                chunks = []
                total_bytes = 0
                too_big = False
                max_bytes = pdf_cap if is_pdf else 5 * 1024 * 1024
                for chunk in r.iter_content(chunk_size=65536):
                    if not chunk:
                        continue
                    total_bytes += len(chunk)
                    if total_bytes > max_bytes:
                        too_big = True
                        break
                    chunks.append(chunk)
                if too_big:
                    stats["skipped_large"] += 1
                    print(f"skip >10MB stream: {final_url}", flush=True)
                    continue

                raw_bytes = b"".join(chunks)
                hdr_date = parse_last_modified(r.headers)
        except Exception as e:
            print(f"skip {url}: {e}", flush=True)
            continue

        if is_pdf:
            try:
                reader = PdfReader(io.BytesIO(raw_bytes))
                extracted = " ".join((page.extract_text() or "") for page in reader.pages)
                text = clean_text(extracted)
            except Exception as e:
                print(f"skip broken pdf {final_url}: {e}", flush=True)
                continue

            if len(text) < 40 or not re.search(r"[A-Za-z0-9\u0C00-\u0C7F]{3,}", text):
                stats["needs_ocr"] += 1
                print(f"needs OCR: {final_url}", flush=True)
                continue

            # Derive readable title from PDF metadata or filename
            meta_title = ""
            try:
                if reader.metadata and reader.metadata.title:
                    meta_title = str(reader.metadata.title).strip()
            except Exception:
                pass
            filename = os.path.basename(urlparse(final_url).path).replace("%20", " ")
            title = clean_text(meta_title) if len(meta_title) > 3 else filename
            if len(text) > MAX_PDF_CHARS:
                text = text[:MAX_PDF_CHARS]
            item_type = "pdf"
        else:
            html_str = raw_bytes.decode("utf-8", errors="replace")
            soup = BeautifulSoup(html_str, "html.parser")

            # Discover links before decomposing nav/header/footer
            for a in soup.find_all("a", href=True):
                nxt = urljoin(final_url, a["href"])
                enqueue(nxt)

            # Save footer contact text once
            if not footer_saved:
                f = soup.find("footer")
                if f:
                    ftext = clean_text(f.get_text(" "))
                    if len(ftext) > 40:
                        furl = f"{final_url}#footer"
                        fh = content_hash("Contact / Footer", ftext)
                        old_f = existing.get(furl)
                        if old_f and old_f.get("hash") == fh:
                            results[furl] = old_f
                            stats["unchanged"] += 1
                        else:
                            results[furl] = {
                                "url": furl,
                                "title": "Contact / Footer",
                                "text": ftext,
                                "type": "html",
                                "hash": fh,
                                "lastSeen": today,
                                "lastUpdated": "",
                            }
                            stats["changed" if old_f else "new"] += 1
                        footer_saved = True

            # Preserve notice/circular links & tables before decomposing nav/footer
            extra_notices = extract_table_rows_with_links(soup, final_url)
            if not extra_notices and final_url.rstrip("/") == START.rstrip("/"):
                extra_notices = extract_circular_links_summary(soup, final_url)

            for t in soup(["script", "style", "nav", "footer", "header", "noscript", "form"]):
                t.decompose()
            for pre in soup.select(".preloader, #preloader"):
                pre.decompose()

            body_text = clean_text(soup.get_text(" "))
            text = clean_text(f"{body_text} {extra_notices}")
            if len(text) < 150:
                continue

            raw_title = soup.title.string.strip() if soup.title and soup.title.string else final_url
            title = clean_text(raw_title) or final_url
            item_type = "html"

        h = content_hash(title, text)
        if h in seen_hashes:
            continue
        seen_hashes.add(h)

        inferred = infer_date_from_url_or_text(final_url, title, text)
        last_updated = inferred or hdr_date or ""

        old = existing.get(final_url)
        if item_type == "pdf":
            pdf_saved += 1
        if old and (
            old.get("hash") == h
            or (
                item_type == "pdf"
                and len(old.get("text", "")) > len(text) + 5000
                and (not last_updated or last_updated == old.get("lastUpdated"))
            )
        ):
            results[final_url] = old
            stats["unchanged"] += 1
        else:
            results[final_url] = {
                "url": final_url,
                "title": title,
                "text": text,
                "type": item_type,
                "hash": h,
                "lastSeen": today,
                "lastUpdated": last_updated,
            }
            if old:
                stats["changed"] += 1
            else:
                stats["new"] += 1
            print(f"[{len(results)}] ({item_type}) {final_url} ({len(text)} chars)", flush=True)

        time.sleep(0.25)

    # Check previously stored URLs not visited in this run for 404 removal
    for old_url, old_item in existing.items():
        if old_url in results or old_url in removed_urls:
            continue
        base_check = old_url.split("#")[0]
        if base_check in visited:
            continue
        if url_is_404(session, base_check):
            removed_urls.add(old_url)
        else:
            h = old_item.get("hash") or content_hash(old_item.get("title", ""), old_item.get("text", ""))
            if h not in seen_hashes:
                seen_hashes.add(h)
                results[old_url] = old_item
                stats["unchanged"] += 1

    stats["removed"] = len(removed_urls)
    pages_out = list(results.values())

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(pages_out, f, ensure_ascii=False, indent=1)

    total = sum(len(p["text"]) for p in pages_out)
    print(
        f"\nSummary: new={stats['new']}, changed={stats['changed']}, "
        f"removed={stats['removed']}, unchanged={stats['unchanged']}, "
        f"needs_ocr={stats['needs_ocr']}, skipped_large={stats['skipped_large']}",
        flush=True,
    )
    print(f"Saved {len(pages_out)} items, {total/1000:.1f} KB of text -> {os.path.abspath(OUT)}", flush=True)


if __name__ == "__main__":
    main()
