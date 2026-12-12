"""Conservative Phase-4 document & question-paper metadata classifier.

Rules enforced:
1. Never assume academic year from filename alone unless explicitly confirmed by content or verified exam header.
2. Never assume branch from parent directory name alone without corroboration; cross-check document text & codes.
3. Preserve unknown metadata as 'unknown'.
4. Detect conflicting branch/regulation/semester signals and flag as 'conflicting' for admin review.
5. Never discard a document solely because some fields are missing.
"""

import re
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple


BRANCH_PATTERNS: List[Tuple[str, re.Pattern]] = [
    ("CSD", re.compile(r"\b(CSE\s*[\(\[-]*\s*DS|CSE\s*\(\s*DATA\s+SCIENCE\s*\)|CSD|DATA\s+SCIENCE)\b", re.I)),
    ("CSC", re.compile(r"\b(CSE\s*[\(\[-]*\s*CS\b|CSE\s*\(\s*CYBER\s+SECURITY\s*\)|CSC|CYBER\s+SECURITY)\b", re.I)),
    ("CSM", re.compile(r"\b(CSE\s*[\(\[-]*\s*(?:AI\s*&?\s*ML|AIML)|CSM|ARTIFICIAL\s+INTELLIGENCE\s*(?:&|AND)\s*MACHINE\s+LEARNING)\b", re.I)),
    ("AIML", re.compile(r"\b(AI\s*&?\s*ML|AIML)\b", re.I)),
    ("CSE", re.compile(r"\b(COMPUTER\s+SCIENCE\s+(?:AND|&)\s+ENGINEERING|\bCSE\b(?!\s*\())\b", re.I)),
    ("IT", re.compile(r"(?i:\bINFORMATION\s+TECHNOLOGY\b)|(?-i:\bIT\b)")),
    ("ECE", re.compile(r"\b(ELECTRONICS\s+(?:AND|&)\s+COMMUNICATION|\bECE\b)\b", re.I)),
    ("EEE", re.compile(r"\b(ELECTRICAL\s+(?:AND|&)\s+ELECTRONICS|\bEEE\b)\b", re.I)),
    ("MECH", re.compile(r"(?i:\bMECHANICAL\s+ENGINEERING\b|\bMECH\b)|(?-i:\bME\b(?=[,\s\)]))")),
    ("CIVIL", re.compile(r"(?i:\bCIVIL\s+ENGINEERING\b|\bCIVIL\b)|(?-i:\bCE\b(?=[,\s\)]))")),
]

PROGRAMME_PATTERNS: List[Tuple[str, re.Pattern]] = [
    ("B.Tech", re.compile(r"\bB\.?\s*TECH\b", re.I)),
    ("M.Tech", re.compile(r"\bM\.?\s*TECH\b", re.I)),
    ("MBA", re.compile(r"\bM\.?\s*B\.?\s*A\b|\bMBA\b", re.I)),
    ("MCA", re.compile(r"\bM\.?\s*C\.?\s*A\b|\bMCA\b", re.I)),
    ("BBA", re.compile(r"\bB\.?\s*B\.?\s*A\b|\bBBA\b", re.I)),
    ("BCA", re.compile(r"\bB\.?\s*C\.?\s*A\b|\bBCA\b", re.I)),
    ("Polytechnic", re.compile(r"\b(DIPLOMA|POLYTECHNIC)\b", re.I)),
]

# Common AITAM branch code prefixes inside 8-char course codes (e.g. 23CST201 -> CSE, 23CDT201 -> CSD, 23ECT203 -> ECE)
CODE_BRANCH_MAP = {
    "CS": "CSE",
    "CD": "CSD",
    "DS": "CSD",
    "CC": "CSC",
    "CM": "CSM",
    "CA": "CSM",
    "AM": "CSM",
    "AI": "CSM",
    "IT": "IT",
    "EC": "ECE",
    "EE": "EEE",
    "ME": "MECH",
    "CE": "CIVIL",
    "MB": "MBA",
    "MC": "MCA",
    "ES": "ALL",
    "BS": "ALL",
    "BH": "ALL",
    "HS": "ALL",
    "SS": "ALL",
    "OE": "ALL",
    "IE": "ALL",
    "EV": "ALL",
    "CY": "ALL",
    "HA": "ALL",
    "HC": "ALL",
    "HD": "ALL",
    "HE": "ALL",
    "HI": "ALL",
    "HR": "ALL",
    "HV": "ALL",
    "NA": "ALL",
    "ND": "ALL",
    "NI": "ALL",
    "MS": "M.Tech",
    "MV": "M.Tech",
    "MP": "M.Tech",
    "MD": "M.Tech",
    "IO": "ALL",
    "RO": "ALL",
    "SC": "ALL",
}

MONTH_MAP = {
    "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3,
    "apr": 4, "april": 4, "may": 5, "jun": 6, "june": 6, "jul": 7, "july": 7,
    "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10, "nov": 11, "november": 11, "dec": 12, "december": 12,
}


@dataclass
class ClassificationResult:
    doc_kind: str
    programme: str
    branch: str
    academic_year: str
    regulation: str
    student_year: str
    semester: str
    exam_type: str
    subject_name: Optional[str]
    subject_code: Optional[str]
    exam_date: Optional[str]
    title: str
    confidence: float
    status: str  # classified | needs_review | conflicting | unclassified
    conflict_notes: Optional[str] = None


def _extract_subject_code(text: str) -> Optional[str]:
    # Prefer explicit "Subject Code" / "Course Code" label first
    m = re.search(
        r"(?:subject|course|paper)\s*code\s*[:\-]?\s*([A-Z0-9]{2}\d{2}[A-Z0-9]{2,5}|\d{2}[A-Z]{2,4}\d{2,5}[A-Z0-9]?)",
        text,
        re.I,
    )
    if m:
        return m.group(1).upper()
    # AITAM common patterns: 23CST201, 20CS301, 18ECS101, 25BHT101
    m2 = re.search(r"\b(\d{2}[A-Z]{2,4}\d{2,5}[A-Z]?)\b", text)
    if m2:
        return m2.group(1).upper()
    return None


def _clean_subject(cand: str) -> str:
    cand = " ".join((cand or "").split()).strip(" -–:,.")
    # Drop a leading exam month/year that leaked in from a header without brackets.
    cand = re.sub(
        r"^[A-Za-z]{3,9}\s*[,./\-]?\s*20\d{2}\s*[.,]?\s+",
        "",
        cand,
        flags=re.I,
    )
    # Remove a branch/programme token that sat right before the "(Branch)" token.
    cand = re.sub(r"\s+(?:B\.?\s*Tech|M\.?\s*Tech|MBA|MCA|BBA|BCA)\s*$", "", cand, flags=re.I)
    cand = re.sub(
        r"\s+(?:CSE\s*\([^)]*\)|CSE|CSD|CSC|CSM|AIML|IT|ECE|EEE|MECH|CIVIL)\s*[.,]?\s*$",
        "",
        cand,
        flags=re.I,
    )
    cand = re.sub(
        r"\s+(?:Mechanical|Civil|Electrical|Electronics|Computer\s+Science)\s+Branch\s*$",
        "",
        cand,
        flags=re.I,
    )
    cand = re.sub(r"\s+(?:Professional|Open|Program|Department|Institute|Mandatory)\s+Elective\b.*$", "", cand, flags=re.I)
    cand = re.sub(r"\s*[\[(]\s*Common\s+(?:to|for)\b.*$", "", cand, flags=re.I)
    return " ".join(cand.split()).strip(" -–:,.(")


def _extract_subject_name(text: str, filename: str) -> Optional[str]:
    for pat in [
        r"(?:subject(?:\s*name)?|course(?:\s*title)?|paper(?:\s*name)?)\s*[:\-]\s*([^\n\r|]{3,90})",
        r"(?:title\s+of\s+the\s+paper)\s*[:\-]\s*([^\n\r|]{3,90})",
    ]:
        m = re.search(pat, text, re.I)
        if m:
            cleaned = _clean_subject(m.group(1))
            if 3 <= len(cleaned) <= 90:
                return cleaned
    # AITAM exam header format: "... Examinations, <Month>, <Year> <Subject Name> (<Branch>)"
    m_hdr = re.search(
        r"Examinations?,?\s*(?:[A-Za-z]{3,9}\s*(?:/\s*[A-Za-z]{3,9})?\s*[-/,\s]*\s*20\d{2})\s*[.,]?\s+([A-Za-z0-9][A-Za-z0-9\s&/,.\u2013\-+]{2,80}?)\s*[\(\[]",
        text[:1200],
        re.I,
    )
    if not m_hdr:
        # Some headers put the date after the subject, or omit the parentheses.
        m_hdr = re.search(
            r"(?:Regular|Supplementary|Regular\s*&\s*Supplementary)\s+Examinations?\s*[,:]?\s*"
            r"(?:[A-Za-z]{3,9}\s*(?:/\s*[A-Za-z]{3,9})?\s*[-/,\s]*\s*20\d{2})?\s*[.,]?\s*"
            r"([A-Za-z0-9][A-Za-z0-9\s&/,.\u2013\-+]{2,80}?)\s+(?:Time|Max\.?\s*Marks)\b",
            text[:1500],
            re.I,
        )
    if m_hdr:
        cand = _clean_subject(m_hdr.group(1))
        if 3 <= len(cand) <= 80 and not re.search(r"\b(set|code)\b|time\s*:|\bhours\b", cand, re.I):
            return cand
    # Fallback: clean filename stem if it looks descriptive (not qp_6a8403...)
    stem = re.sub(r"\.[^.]+$", "", filename or "")
    stem = re.sub(r"[_]+", " ", stem).strip()
    if stem and not re.match(
        r"^(?:qp_[0-9a-f]+|all|\d[\d._\-/ ]*(?:[ap]m)?)$", stem, re.I
    ) and len(stem) >= 4:
        return stem[:90]
    return None


def _extract_exam_date_and_year(text: str, hint_text: str) -> Tuple[Optional[str], str]:
    """Infer exam date and academic year strictly from content / verified exam notice."""
    # Check numeric date (DD-MM-YYYY or DD/MM/YYYY or DD.MM.YYYY)
    for src in (text[:2500], hint_text):
        m = re.search(r"\b([0-3]?\d)[-/\.]([01]?\d)[-/\.](20\d{2})\b", src)
        if m:
            d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
            if 1 <= mo <= 12 and 1 <= d <= 31:
                exam_date = f"{y:04d}-{mo:02d}-{d:02d}"
                ay_start = y if mo >= 6 else y - 1
                ay = f"{ay_start}-{str(ay_start + 1)[-2:]}"
                return exam_date, ay

        # Check Month-YYYY in official exam heading (e.g. "July-2026", "Nov/Dec 2024")
        m2 = re.search(
            r"\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s*[-/,]?\s*(20\d{2})\b",
            src,
            re.I,
        )
        if m2:
            mo = MONTH_MAP[m2.group(1).lower()]
            y = int(m2.group(2))
            ay_start = y if mo >= 6 else y - 1
            return f"{m2.group(1).title()} {y}", f"{ay_start}-{str(ay_start + 1)[-2:]}"

        # Explicit academic year YYYY-YY
        m3 = re.search(r"\b(20\d{2})\s*[-–]\s*(\d{2,4})\b", src)
        if m3:
            y1 = int(m3.group(1))
            y2_tail = m3.group(2)[-2:]
            return None, f"{y1}-{y2_tail}"

    return None, "unknown"


def _extract_regulation(head_text: str, hint_text: str) -> Tuple[str, List[str]]:
    regs_text = sorted(set(f"AR{m}" for m in re.findall(r"\bAR\s*[-_]?\s*(\d{2})\b", head_text, re.I)))
    regs_hint = sorted(set(f"AR{m}" for m in re.findall(r"\bAR\s*[-_]?\s*(\d{2})\b", hint_text, re.I)))
    conflicts: List[str] = []
    if len(regs_text) == 1:
        if regs_hint and regs_text[0] not in regs_hint:
            conflicts.append(f"Regulation mismatch: document says {regs_text[0]}, source table lists {','.join(regs_hint)}")
        return regs_text[0], conflicts
    if len(regs_text) > 1:
        conflicts.append(f"Multiple regulations detected in document text: {','.join(regs_text)}")
        return "unknown", conflicts
    if len(regs_hint) == 1:
        return regs_hint[0], conflicts
    return "unknown", conflicts


def _extract_year_sem(head_text: str, hint_text: str) -> Tuple[str, str]:
    header_slice = (head_text or "")[:800]
    for src in (header_slice, hint_text):
        m_full = re.search(
            r"\b(I{1,3}|IV|[1-4](?:st|nd|rd|th)?)\s*(?:YEAR|B\.?\s*TECH|M\.?\s*TECH|MCA|MBA|BBA|BCA)\s*[-/,\s]*(I|II|[12](?:st|nd)?)\s*SEM",
            src,
            re.I,
        )
        if m_full:
            ymap = {"1": "I", "1ST": "I", "2": "II", "2ND": "II", "3": "III", "3RD": "III", "4": "IV", "4TH": "IV"}
            smap = {"1": "I", "1ST": "I", "2": "II", "2ND": "II"}
            y_raw = m_full.group(1).upper()
            s_raw = m_full.group(2).upper()
            return ymap.get(y_raw, y_raw), smap.get(s_raw, s_raw)
        # Compact patterns like "1-2 MCA" or "2-2 B.Tech"
        m = re.search(r"\b([1-4])\s*-\s*([1-2])\s+(?:B\.?\s*Tech|M\.?\s*Tech|MCA|MBA|BBA|BCA|Regular|Supple)", src, re.I)
        if m:
            ymap = {"1": "I", "2": "II", "3": "III", "4": "IV"}
            smap = {"1": "I", "2": "II"}
            return ymap[m.group(1)], smap[m.group(2)]

    yr = "unknown"
    sem = "unknown"
    for src in (header_slice, hint_text):
        if yr == "unknown":
            my = re.search(r"\b(?:(I{1,3}|IV)|([1-4])(?:st|nd|rd|th))\s*(?:Year|B\.?\s*Tech|MCA|MBA|BBA|BCA)\b", src, re.I)
            if my:
                yr = my.group(1).upper() if my.group(1) else {"1": "I", "2": "II", "3": "III", "4": "IV"}[my.group(2)]
        if sem == "unknown":
            ms = re.search(r"\b(?:(II|I)|([12])(?:st|nd))\s*Sem(?:ester)?\b", src, re.I)
            if ms:
                sem = ms.group(1).upper() if ms.group(1) else {"1": "I", "2": "II"}[ms.group(2)]
    return yr, sem


def _extract_exam_type(head_text: str, hint_text: str) -> str:
    combined = f"{head_text}\n{hint_text}"
    if re.search(r"\bMID\s*[-–]?\s*(?:II|2)\b", combined, re.I):
        return "Mid-II"
    if re.search(r"\bMID\s*[-–]?\s*(?:I|1)\b", combined, re.I):
        return "Mid-I"
    has_reg = bool(re.search(r"\bREGULAR\b", combined, re.I))
    has_sup = bool(re.search(r"\bSUPPLEMENTARY\b|\bSUPPLE\b", combined, re.I))
    if has_reg and has_sup:
        return "Regular & Supplementary"
    if has_sup:
        return "Supplementary"
    if has_reg:
        return "Regular"
    if re.search(r"\b(END\s+SEMESTER|SEMESTER\s+EXAMINATIONS?)\b", combined, re.I):
        return "Semester"
    return "unknown"


def _detect_doc_kind(text: str, filename: str, source_url: str, source_hint: str) -> str:
    probe = f"{filename} {source_url} {source_hint} {text[:1200]}".lower()
    fname = (filename or "").lower()
    if re.search(r"\b(scheme\s+of\s+evaluation|key\s+of\s+evaluation|galley|galey|gally|grlly)\b", probe):
        return "other"
    if re.search(r"(?:^|[\s_.-])(?:tt|time[\s_-]*table|timetable)(?:[\s_.-]|$)", fname):
        return "timetable"
    if re.search(r"t\s*i\s*m\s*e\s*t\s*a\s*b\s*l\s*e|time\s*table|timetable", probe):
        return "timetable"
    if any(k in probe for k in ("qpdownloads", "qp_uploads", "question paper", "max. marks", "answer any", "part-a", "part a", "examinations")):
        return "question_paper"
    if any(k in probe for k in ("syllabus", "course structure", "l t p c")):
        return "syllabus"
    if "time table" in probe or "timetable" in probe:
        return "timetable"
    if "academic calendar" in probe:
        return "academic_calendar"
    if "fee" in probe and "circular" in probe:
        return "fee_circular"
    if "scholarship" in probe:
        return "scholarship_notice"
    if "lab manual" in probe:
        return "lab_manual"
    if "registration" in probe or "application form" in probe:
        return "form"
    if "regulation" in probe:
        return "regulation"
    return "question_paper"


def classify_document(
    ocr_text: str,
    original_filename: str,
    source_url: str,
    archive_member_path: str = "",
    source_hint: str = "",
    ocr_confidence: float = 0.0,
) -> ClassificationResult:
    """Conservatively classify a paper or academic document from verified headings & internal content."""
    raw_head = (ocr_text or "").replace("\u2013", "-").replace("\u2014", "-").replace("\u2010", "-").replace("\u00a0", " ")
    head = " ".join(raw_head.split())[:4000]
    hint_safe = " ".join((source_hint or "").split())
    doc_kind = _detect_doc_kind(head, original_filename, source_url, hint_safe)

    # Programme: pick the programme that appears EARLIEST in the document head.
    # (Loop order alone can mislabel a BBA header when the question body later
    # mentions B.Tech, etc.)
    programme = "unknown"
    best_pos = None
    for prog, pat in PROGRAMME_PATTERNS:
        m = pat.search(head)
        if m and (best_pos is None or m.start() < best_pos):
            best_pos = m.start()
            programme = prog
    if programme == "unknown":
        for prog, pat in PROGRAMME_PATTERNS:
            if pat.search(hint_safe):
                programme = prog
                break

    # Branch: restrict inspection to the paper heading so the question body
    # cannot inject false branch tokens.
    branch_header = head[:1100]
    stop = re.search(r"\b(?:Time\s*:|Max\.?\s*Marks)\b", branch_header, re.I)
    if stop:
        branch_header = branch_header[: stop.start()]

    BRANCH_ORDER = ["CSE", "CSD", "CSC", "CSM", "IT", "ECE", "EEE", "MECH", "CIVIL"]
    common = re.search(r"Common\s+(?:to|for)\s+([^)\n]{2,180})", branch_header, re.I)
    branch_source = common.group(1) if common else branch_header
    text_set = set()
    if re.search(r"\bCOMMON\s+TO\s+ALL\b", branch_header, re.I) or re.search(
        r"Honou?rs?\s*/\s*Mono?r", branch_header, re.I
    ):
        text_set = {"ALL"}
    else:
        for br, pat in BRANCH_PATTERNS:
            if pat.search(branch_source):
                text_set.add("CSM" if br == "AIML" else br)
    text_branches = [b for b in BRANCH_ORDER if b in text_set] + (["ALL"] if "ALL" in text_set else [])

    subject_code = _extract_subject_code(head)
    if not text_branches and subject_code and len(subject_code) >= 4:
        code_mid = subject_code[2:4].upper()
        if code_mid in CODE_BRANCH_MAP:
            mapped = CODE_BRANCH_MAP[code_mid]
            text_branches = ["ALL"] if mapped == "ALL" else [mapped]

    # Hint-only branch is used only when the document itself is silent and the
    # source row names exactly one PG programme (never guess for B.Tech).
    conflicts: List[str] = []
    hint_branches = []
    for br, pat in BRANCH_PATTERNS:
        if pat.search(hint_safe):
            hint_branches.append("CSM" if br == "AIML" else br)
    hint_branches = [b for b in BRANCH_ORDER if b in set(hint_branches)]

    branch = "unknown"
    if len(text_branches) >= 8:
        branch = "ALL"
    elif text_branches:
        branch = "/".join(text_branches)
        if len(text_branches) == 1 and hint_branches and branch != "ALL" and branch not in hint_branches:
            conflicts.append(
                f"Branch mismatch: text indicates {branch}, source row indicates {','.join(hint_branches)}"
            )
    elif len(hint_branches) == 1 and re.search(r"\b(MBA|MCA|BBA|BCA)\b", hint_branches[0], re.I):
        branch = hint_branches[0]
    elif programme in ("MBA", "MCA", "BBA", "BCA", "M.Tech"):
        branch = programme

    regulation, reg_conflicts = _extract_regulation(head, hint_safe)
    conflicts.extend(reg_conflicts)
    student_year, semester = _extract_year_sem(head, hint_safe)
    exam_date, academic_year = _extract_exam_date_and_year(head, hint_safe)
    exam_type = _extract_exam_type(head, hint_safe)
    subject_name = _extract_subject_name(head, original_filename)

    known_count = sum(
        1
        for v in (programme, branch, academic_year, regulation, student_year, semester, exam_type)
        if v != "unknown"
    ) + (1 if subject_name else 0) + (1 if subject_code else 0)

    confidence = round(min(1.0, (known_count / 9.0) * 0.7 + (ocr_confidence * 0.3)), 3)

    if conflicts:
        status = "conflicting"
    elif known_count >= 5 and (branch != "unknown" or programme in ("MBA", "MCA", "BBA", "BCA")):
        status = "classified"
    elif known_count >= 2:
        status = "needs_review"
    else:
        status = "unclassified"

    title_parts = [p for p in (subject_code, subject_name, branch if branch != "unknown" else None, regulation if regulation != "unknown" else None) if p]
    title = " - ".join(title_parts) if title_parts else (original_filename or "AITAM Document")

    return ClassificationResult(
        doc_kind=doc_kind,
        programme=programme,
        branch=branch,
        academic_year=academic_year,
        regulation=regulation,
        student_year=student_year,
        semester=semester,
        exam_type=exam_type,
        subject_name=subject_name,
        subject_code=subject_code,
        exam_date=exam_date,
        title=title[:180],
        confidence=confidence,
        status=status,
        conflict_notes="; ".join(conflicts) if conflicts else None,
    )
