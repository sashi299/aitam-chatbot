"""Phase 1 & Phase 7 full AITAM Question Paper, Archive, and Quick Links discovery."""

import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set, Tuple
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup

MAIN_URL = "https://www.adityatekkali.edu.in/"
EXAMS_QP_URL = "https://exams.adityatekkali.edu.in/qpdownloads.php"

SEED_PAGES = [
    "https://www.adityatekkali.edu.in/",
    "https://www.adityatekkali.edu.in/download.php",
    "https://www.adityatekkali.edu.in/autonomous.php",
    "https://www.adityatekkali.edu.in/admissions.php",
    "https://www.adityatekkali.edu.in/antiragging.php",
    "https://www.adityatekkali.edu.in/grievances.php",
    "https://www.adityatekkali.edu.in/careers.php",
    "https://www.adityatekkali.edu.in/collegefee.php",
    "https://www.adityatekkali.edu.in/onlinefeepayment.php",
    "https://www.adityatekkali.edu.in/cse.php",
    "https://www.adityatekkali.edu.in/csd.php",
    "https://www.adityatekkali.edu.in/csc.php",
    "https://www.adityatekkali.edu.in/csm.php",
    "https://www.adityatekkali.edu.in/it.php",
    "https://www.adityatekkali.edu.in/ece.php",
    "https://www.adityatekkali.edu.in/eee.php",
    "https://www.adityatekkali.edu.in/mech.php",
    "https://www.adityatekkali.edu.in/civil.php",
    "https://www.adityatekkali.edu.in/mba.php",
    "https://www.adityatekkali.edu.in/mca.php",
    "https://www.adityatekkali.edu.in/diploma.php",
    "https://exams.adityatekkali.edu.in/",
    "https://exams.adityatekkali.edu.in/circulars.php",
    "https://exams.adityatekkali.edu.in/results.php",
]

AUTH_HOSTS = ("beessoftware.cloud", "directverify.in", "alumni.adityatekkali.edu.in")
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; AITAM-Chatbot-Indexer/2.0)"}


@dataclass
class DiscoveredArchive:
    source_url: str
    original_filename: str
    source_page_url: str
    file_type: str
    regulation: str = "unknown"
    programme: str = "unknown"
    branch: str = "unknown"
    academic_year: str = "unknown"
    semester: str = "unknown"
    exam_type: str = "unknown"
    exam_label: str = ""


@dataclass
class DiscoveredQuickLink:
    label: str
    category: str
    source_page_url: str
    destination_url: str
    final_url: Optional[str] = None
    http_status: Optional[int] = None
    redirect_count: int = 0
    link_kind: str = "page"
    requires_auth: bool = False
    verification_blocked: bool = False
    is_outdated: bool = False
    outdated_reason: Optional[str] = None
    notes: Optional[str] = None


@dataclass
class DiscoveryBundle:
    archives: List[DiscoveredArchive] = field(default_factory=list)
    quick_links: List[DiscoveredQuickLink] = field(default_factory=list)
    direct_doc_urls: List[Tuple[str, str, str]] = field(default_factory=list)  # (url, label, source_page)
    pages_crawled: int = 0


def _infer_archive_row_meta(reg_col: str, exam_col: str, branch_col: str) -> Dict[str, str]:
    prog = "unknown"
    for p, pat in [
        ("B.Tech", r"\bB\.?\s*Tech\b"),
        ("M.Tech", r"\bM\.?\s*Tech\b"),
        ("MBA", r"\bMBA\b"),
        ("MCA", r"\bMCA\b"),
        ("BBA", r"\bBBA\b"),
        ("BCA", r"\bBCA\b"),
        ("Polytechnic", r"\bDiploma|Polytechnic\b"),
    ]:
        if re.search(pat, f"{exam_col} {branch_col}", re.I):
            prog = p
            break

    sem = "unknown"
    yr = "unknown"
    m = re.search(r"\b([1-4])\s*-\s*([12])\b", exam_col)
    if m:
        yr = {"1": "I", "2": "II", "3": "III", "4": "IV"}[m.group(1)]
        sem = {"1": "I", "2": "II"}[m.group(2)]

    exam_type = "unknown"
    if re.search(r"Regular\s+and\s+Supplementary", exam_col, re.I):
        exam_type = "Regular & Supplementary"
    elif re.search(r"Supplementary", exam_col, re.I):
        exam_type = "Supplementary"
    elif re.search(r"Regular", exam_col, re.I):
        exam_type = "Regular"
    elif re.search(r"Mid\s*-?\s*II", exam_col, re.I):
        exam_type = "Mid-II"
    elif re.search(r"Mid\s*-?\s*I", exam_col, re.I):
        exam_type = "Mid-I"

    reg = reg_col.strip() or "unknown"
    if "," in reg:
        reg = reg  # keep comma-list for archive row context; individual papers classify per-doc

    branch = branch_col.strip() or "unknown"
    if branch.lower() == "all":
        branch = "ALL"

    ay = "unknown"
    m_ay = re.search(r"(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s*[-/]?\s*(20\d{2})", exam_col, re.I)
    if m_ay:
        mo_map = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12}
        mo = mo_map[m_ay.group(1)[:3].lower()]
        y = int(m_ay.group(2))
        s = y if mo >= 6 else y - 1
        ay = f"{s}-{str(s + 1)[-2:]}"

    return {
        "programme": prog,
        "branch": branch,
        "academic_year": ay,
        "regulation": reg,
        "semester": sem,
        "student_year": yr,
        "exam_type": exam_type,
    }


def _categorize_link(label: str, url: str) -> str:
    probe = f"{label} {url}".lower()
    if "admission" in probe:
        return "admissions"
    if "fee" in probe or "payment" in probe:
        return "fee_payment"
    if "ragging" in probe:
        return "anti_ragging"
    if "grievance" in probe:
        return "grievance"
    if "career" in probe or "recruit" in probe:
        return "careers"
    if "exam" in probe or "qp" in probe or "result" in probe:
        return "examination"
    if "library" in probe or "opac" in probe:
        return "library"
    if "download" in probe or "registration" in probe:
        return "downloads"
    if any(h in probe for h in ("portal", "beessoftware", "directverify", "alumni", "aicte", "youth4work")):
        return "portal"
    return "quick_link"


def _probe_link(session: requests.Session, label: str, src_page: str, dest_url: str) -> DiscoveredQuickLink:
    low = dest_url.lower()
    host = (urlparse(dest_url).hostname or "").lower()
    ext = low.split("?")[0].rsplit(".", 1)[-1] if "." in low.split("?")[0] else ""
    kind = "archive" if ext in ("zip", "rar", "7z") else ("pdf" if ext == "pdf" else ("portal" if any(h in host for h in AUTH_HOSTS) else "page"))

    ql = DiscoveredQuickLink(
        label=label[:160] or dest_url,
        category=_categorize_link(label, dest_url),
        source_page_url=src_page,
        destination_url=dest_url,
        link_kind=kind,
        requires_auth=any(h in host for h in AUTH_HOSTS),
    )

    try:
        r = session.head(dest_url, timeout=10, allow_redirects=True)
        if r.status_code in (405, 403):
            r = session.get(dest_url, timeout=12, allow_redirects=True, stream=True)
            r.close()
        ql.final_url = r.url
        ql.http_status = r.status_code
        ql.redirect_count = len(r.history or [])
        body_probe = ""
        if r.status_code in (403, 429, 503):
            ql.verification_blocked = True
            ql.notes = f"HTTP {r.status_code} (automated verification/access gate; recorded as unverified)"
        elif r.status_code == 200 and any(k in (r.url or "").lower() for k in ("login", "signin", "auth")):
            ql.requires_auth = True
        if "2020" in label or "2021" in label or "2022" in label:
            ql.is_outdated = True
            ql.outdated_reason = "Older year referenced in link label"
    except Exception as exc:
        ql.notes = f"Probe error: {str(exc)[:180]}"

    return ql


def discover_aitam_sources(probe_links: bool = True, max_pages: int = 80, crawl_seeds: bool = True) -> DiscoveryBundle:
    """Crawl AITAM main site, department pages, downloads, and exams.adityatekkali.edu.in/qpdownloads.php."""
    session = requests.Session()
    session.headers.update(HEADERS)

    bundle = DiscoveryBundle()
    seen_archives: Set[str] = set()
    seen_ql: Set[str] = set()
    seen_docs: Set[str] = set()

    # 1. Paginated Examination Cell question-paper archives
    page_num = 1
    while page_num <= 25:
        qp_url = f"{EXAMS_QP_URL}?page={page_num}"
        try:
            r = session.get(qp_url, timeout=15)
            bundle.pages_crawled += 1
            if r.status_code != 200:
                break
            soup = BeautifulSoup(r.text, "html.parser")
            rows = [tr for tr in soup.select("table tr") if tr.find_all("td")]
            if not rows:
                break
            for tr in rows:
                tds = [td.get_text(" ", strip=True) for td in tr.find_all("td")]
                reg_col = tds[0] if len(tds) > 0 else ""
                exam_col = tds[1] if len(tds) > 1 else ""
                branch_col = tds[2] if len(tds) > 2 else ""
                meta = _infer_archive_row_meta(reg_col, exam_col, branch_col)
                for a in tr.find_all("a", href=True):
                    href = urljoin(qp_url, a["href"].strip())
                    ext = href.split("?")[0].rsplit(".", 1)[-1].lower()
                    if ext not in ("zip", "rar", "7z", "pdf"):
                        continue
                    if href in seen_archives:
                        continue
                    seen_archives.add(href)
                    fname = href.split("?")[0].split("/")[-1]
                    if ext == "pdf":
                        bundle.direct_doc_urls.append((href, exam_col or fname, qp_url))
                        continue
                    bundle.archives.append(
                        DiscoveredArchive(
                            source_url=href,
                            original_filename=fname,
                            source_page_url=qp_url,
                            file_type=ext,
                            regulation=meta["regulation"],
                            programme=meta["programme"],
                            branch=meta["branch"],
                            academic_year=meta["academic_year"],
                            semester=meta["semester"],
                            exam_type=meta["exam_type"],
                            exam_label=exam_col,
                        )
                    )
            max_p = max([int(a.get_text(strip=True)) for a in soup.find_all("a", href=True) if a.get_text(strip=True).isdigit()] or [1])
            if page_num >= max_p:
                break
            page_num += 1
        except Exception:
            break

    # 2. Crawl main pages, Quick Links, Footer links, Departments & Downloads.
    #    Skipped when crawl_seeds=False (QP-portal-only ingestion): seed pages
    #    also link large non-QP archives (lesson plans), which must not enter
    #    the question-paper corpus.
    visited_html: Set[str] = set()
    queue = list(SEED_PAGES) if crawl_seeds else []
    while queue and len(visited_html) < max_pages:
        url = queue.pop(0)
        if url in visited_html:
            continue
        visited_html.add(url)
        try:
            r = session.get(url, timeout=15)
            bundle.pages_crawled += 1
            if r.status_code != 200 or "html" not in (r.headers.get("content-type") or "").lower():
                continue
        except Exception:
            continue

        soup = BeautifulSoup(r.text, "html.parser")
        for a in soup.find_all("a", href=True):
            raw_href = a["href"].strip()
            if not raw_href or raw_href.startswith(("javascript:", "mailto:", "tel:", "#")):
                continue
            dest = urljoin(url, raw_href)
            label = " ".join(a.get_text(" ", strip=True).split()) or dest
            parsed = urlparse(dest)
            host = (parsed.hostname or "").lower()
            ext = parsed.path.lower().rsplit(".", 1)[-1] if "." in parsed.path else ""

            if ext in ("zip", "rar", "7z") and dest not in seen_archives:
                seen_archives.add(dest)
                bundle.archives.append(
                    DiscoveredArchive(
                        source_url=dest,
                        original_filename=parsed.path.split("/")[-1],
                        source_page_url=url,
                        file_type=ext,
                        exam_label=label,
                    )
                )
            elif ext in ("pdf", "jpg", "jpeg", "png") and dest not in seen_docs and "adityatekkali.edu.in" in host:
                seen_docs.add(dest)
                bundle.direct_doc_urls.append((dest, label, url))

            # Record Quick Links from homepage/download/exams or external portals
            if url in (MAIN_URL, "https://www.adityatekkali.edu.in/download.php") or any(h in host for h in AUTH_HOSTS) or _categorize_link(label, dest) != "quick_link":
                key = dest
                if key not in seen_ql:
                    seen_ql.add(key)
                    if probe_links and len(bundle.quick_links) < 120:
                        bundle.quick_links.append(_probe_link(session, label, url, dest))
                    else:
                        bundle.quick_links.append(
                            DiscoveredQuickLink(
                                label=label[:160],
                                category=_categorize_link(label, dest),
                                source_page_url=url,
                                destination_url=dest,
                                requires_auth=any(h in host for h in AUTH_HOSTS),
                            )
                        )

            if host in ("www.adityatekkali.edu.in", "adityatekkali.edu.in", "exams.adityatekkali.edu.in") and ext in ("", "php", "html"):
                if dest not in visited_html and dest not in queue and len(visited_html) + len(queue) < max_pages:
                    if any(k in parsed.path.lower() for k in ("dept", "cse", "csd", "it", "ece", "eee", "mech", "civil", "mba", "mca", "bba", "bca", "exam", "qp", "download", "admission", "anti", "griev", "career", "fee", "autonomous", "syllabus")):
                        queue.append(dest)

    return bundle
