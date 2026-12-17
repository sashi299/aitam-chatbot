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
    ("CSE", re.compile(r"\b(COMPUTER\s+SCIENCE\s+(?:AND|&)\s+ENGINEERING|\bCSE\b(?!\s*\())\b", re.I)),
    ("IT", re.compile(r"(?i:\bINFORMATION\s+TECHNOLOGY\b)|(?-i:\bIT\b)")),
    ("ECE", re.compile(r"\b(ELECTRONICS\s+(?:AND|&)\s+COMMUNICATION|\bECE\b)\b", re.I)),
    ("EEE", re.compile(r"\b(ELECTRICAL\s+(?:AND|&)\s+ELECTRONICS|\bEEE\b)\b", re.I)),
    ("MECH", re.compile(r"(?i:\bMECHANICAL\s+ENGINEERING\b|\bMECH\b)|(?-i:\bME\b(?=[,\s\)]))")),
    ("CIVIL", re.compile(r"(?i:\bCIVIL\s+ENGINEERING\b|\bCIVIL\b)|(?-i:\bCE\b(?=[,\s\)]))")),
]

# Branch aliases as printed in AITAM paper headers / galleys. The college
# prints CSE specialisations as "CSE(DS)", "CSE(AIML)", "CSE (AI&ML)" and, in
# "(Common to ...)" lists, bare "DS" / "AIML". DS is CSD and AIML is CSM —
# mapping those tokens (instead of dropping them or inventing a separate
# "AIML" branch) is what keeps CSD papers visible to CSD students.
_BRANCH_SEGMENT_ALIASES: List[Tuple[str, re.Pattern]] = [
    ("CSD", re.compile(r"CSE\s*\(\s*(?:DS|DATA\s+SCIENCE)\s*\)", re.I)),
    ("CSM", re.compile(r"CSE\s*\(\s*(?:AI\s*&?\s*ML|AIML)\s*\)", re.I)),
    ("CSC", re.compile(r"CSE\s*\(\s*(?:CS|CYBER\s+SECURITY)\s*\)", re.I)),
    ("CSD", re.compile(r"\bCSD\b|(?<![A-Za-z])DS(?![A-Za-z])", re.I)),
    ("CSM", re.compile(r"\bCSM\b|\bAIML\b|\bAI\s*&?\s*ML\b", re.I)),
    ("CSC", re.compile(r"\bCSC\b|(?<![A-Za-z])CS(?![A-Za-z])", re.I)),
    ("CSE", re.compile(r"COMPUTER\s+SCIENCE\s+(?:AND|&)\s+ENGINEERING(?!\s*\()|\bCSE\b(?!\s*\()", re.I)),
    ("IT", re.compile(r"\bINFORMATION\s+TECHNOLOGY\b|\bIT\b", re.I)),
    ("ECE", re.compile(r"ELECTRONICS\s+(?:AND|&)\s+COMMUNICATION|\bECE\b", re.I)),
    ("EEE", re.compile(r"ELECTRICAL\s+(?:AND|&)\s+ELECTRONICS|\bEEE\b", re.I)),
    ("MECH", re.compile(r"\bMECHANICAL\s+ENGINEERING\b|\bMECH\b|\bME\b", re.I)),
    ("CIVIL", re.compile(r"\bCIVIL\s+ENGINEERING\b|\bCIVIL\b|\bCE\b", re.I)),
]


def _branches_from_segment(segment: str) -> List[str]:
    """Canonical branch list from one printed branch segment, in print order.

    Aliases are consumed left-to-right and blanked out, so the plain CSE in
    "CSE(DS)" is never double-counted and bare DS/AIML list tokens map to
    CSD/CSM instead of vanishing.
    """
    found: List[Tuple[int, str]] = []
    work = segment or ""
    for canonical, pat in _BRANCH_SEGMENT_ALIASES:
        spans = [m.span() for m in pat.finditer(work)]
        for start, _end in spans:
            found.append((start, canonical))
        for start, end in reversed(spans):
            work = work[:start] + " " * (end - start) + work[end:]
    ordered: List[str] = []
    for _pos, canonical in sorted(found):
        if canonical not in ordered:
            ordered.append(canonical)
    return ordered


def _extract_branch_segment(head: str) -> Optional[str]:
    """Return the printed branch segment: a "(Common to ...)" clause if
    present, else the last parenthetical in the header that names branches."""
    # Prefer the "... Branches)" ending; a lazy match would stop at the
    # first nested ")" (e.g. the one closing "CSE(AIML)") and truncate the
    # segment. Without "Branches", take everything up to the last ")" on
    # the printed line (segments like "... & CSE(DS))" nest one deep).
    m = re.search(
        r"\(\s*COMMON\s+TO\s+(.{1,180}?)\bBranches?\b\s*\)",
        head,
        re.I | re.S,
    )
    if not m:
        m = re.search(r"\(\s*COMMON\s+TO\s+([^\n]{1,180})\)", head, re.I)
    if m and _branches_from_segment(m.group(1)):
        return m.group(1)
    # Allow "(" inside the segment: headers print nested specialisations
    # like "(CSE(DS & CSE (AIML))" and the outer segment then runs to the
    # first ")".
    for seg in reversed(re.findall(r"\(([^)\n]{2,120})\)", head[:900])):
        if _branches_from_segment(seg):
            return seg
    return None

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
    "AM": "CSM",
    "AI": "CSM",
    "IT": "IT",
    "EC": "ECE",
    "EE": "EEE",
    "ME": "MECH",
    "CE": "CIVIL",
    "MB": "MBA",
    "MC": "MCA",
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
        r"(?:subject|course|paper)\s*code\s*[:\-]?\s*([A-Z0-9]{2}\d{2}[A-Z0-9]{2,5}|\d{2}[A-Z]{2,4}\d{2,4}[A-Z0-9]?)",
        text,
        re.I,
    )
    if m:
        return m.group(1).upper()
    # AITAM common patterns: 23CST201, 20CS301, 18ECS101, 25BHT101
    m2 = re.search(r"\b(\d{2}[A-Z]{2,4}\d{3}[A-Z]?)\b", text)
    if m2:
        return m2.group(1).upper()
    return None


def _extract_subject_name(text: str, filename: str) -> Optional[str]:
    for pat in [
        r"(?:subject(?:\s*name)?|course(?:\s*title)?|paper(?:\s*name)?)\s*[:\-]\s*([^\n\r|]{3,90})",
        r"(?:title\s+of\s+the\s+paper)\s*[:\-]\s*([^\n\r|]{3,90})",
    ]:
        m = re.search(pat, text, re.I)
        if m:
            cleaned = " ".join(m.group(1).split()).strip(" -–:|.")
            if 3 <= len(cleaned) <= 90:
                return cleaned
    # AITAM exam header format: "... Examinations, <Month>, <Year> <Subject Name> (<Branch>)"
    # Months are printed both as "November, 2025" and "November- 2025".
    m_hdr = re.search(
        r"Examinations?,?\s*(?:[A-Za-z]+,?\s*-?\s*20\d{2})\s+([A-Za-z0-9][A-Za-z0-9\s&/,–\-]{2,80}?)\s*\(",
        text[:900],
        re.I,
    )
    if m_hdr:
        cand = " ".join(m_hdr.group(1).split()).strip(" -–:,.")
        if 3 <= len(cand) <= 80 and not re.search(r"\b(set|code|time|hours)\b", cand, re.I):
            return cand
    # Fallback: clean filename stem if it looks descriptive (not qp_6a8403...)
    stem = re.sub(r"\.[^.]+$", "", filename or "")
    stem = re.sub(r"[_]+", " ", stem).strip()
    if stem and not re.match(r"^(?:qp_[0-9a-f]+|\d{2}\.\d{2}\.\d{4}|all)$", stem, re.I) and len(stem) >= 4:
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
    if re.search(r"\b(scheme\s+of\s+evaluation|key\s+of\s+evaluation|galley)\b", probe):
        return "other"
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
    head = (ocr_text or "")[:3000]
    hint_safe = source_hint or ""
    doc_kind = _detect_doc_kind(head, original_filename, source_url, hint_safe)

    # Programme (prefer document text, fall back to source table hint)
    programme = "unknown"
    for prog, pat in PROGRAMME_PATTERNS:
        if pat.search(head):
            programme = prog
            break
    if programme == "unknown":
        for prog, pat in PROGRAMME_PATTERNS:
            if pat.search(hint_safe):
                programme = prog
                break

    # Branch: restrict inspection to paper heading line (first 900 chars) so question body text doesn't trigger false branches.
    # Prefer the printed branch segment ("(Common to CSE, CSE(DS) & IT
    # Branches)", "(Computer Science and Engineering)") — tokenising that
    # segment maps CSE(DS)/DS to CSD and CSE(AIML)/AIML to CSM instead of
    # dropping the specialisations the college actually examined.
    branch_header = head[:900]
    text_branches = []
    segment_found = False
    if re.search(r"\bCOMMON\s+TO\s+ALL\b", branch_header, re.I):
        text_branches = ["ALL"]
    else:
        segment = _extract_branch_segment(branch_header)
        if segment:
            segment_found = True
            text_branches = _branches_from_segment(segment)
        # Non-B.Tech programmes are their own archive dimension: branch
        # words inside their papers (e.g. "Data science" in an MBA
        # question) are subject content, not an audience branch. The
        # generic B.Tech branch patterns must not override the programme.
        if not text_branches and programme not in ("MBA", "MCA", "BBA", "BCA"):
            for br, pat in BRANCH_PATTERNS:
                if pat.search(branch_header):
                    if br == "CSE" and any(x in text_branches for x in ("CSD", "CSC", "CSM")) and not re.search(r"\bCSE\s*,", branch_header, re.I):
                        continue
                    if br not in text_branches:
                        text_branches.append(br)

    subject_code = _extract_subject_code(head)
    if not text_branches and subject_code and len(subject_code) >= 4:
        code_mid = subject_code[2:4].upper()
        if code_mid in CODE_BRANCH_MAP:
            text_branches.append(CODE_BRANCH_MAP[code_mid])

    # Check hint-only branch if it's a branch-specific row (not "All"), and flag conflicts instead of guessing
    conflicts: List[str] = []
    hint_branches = []
    for br, pat in BRANCH_PATTERNS:
        if pat.search(hint_safe):
            if br == "CSE" and any(x in hint_branches for x in ("CSD", "CSC", "CSM")):
                continue
            hint_branches.append(br)

    branch = "unknown"
    if len(text_branches) == 1:
        branch = text_branches[0]
        if hint_branches and branch != "ALL" and branch not in hint_branches:
            conflicts.append(f"Branch mismatch: text indicates {branch}, source row indicates {','.join(hint_branches)}")
    elif len(text_branches) > 1:
        if segment_found or re.search(r"\bCOMMON\s+TO\b", branch_header, re.I):
            # A printed "(Common to ...)" segment is authoritative even when
            # the word "Common" is abbreviated away in the header.
            branch = "/".join(text_branches)
        else:
            conflicts.append(f"Multiple branch tokens in text: {','.join(text_branches)}")
    elif len(hint_branches) == 1 and re.search(r"\b(MBA|MCA|BBA|BCA)\b", hint_branches[0], re.I):
        branch = hint_branches[0]
    elif programme in ("MBA", "MCA", "BBA", "BCA"):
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
