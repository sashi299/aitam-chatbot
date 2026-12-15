"""Conservative question-paper boundary detection for AITAM archive PDFs.

AITAM exam-cell PDFs are frequently *bundles*: one PDF per exam date, holding
many papers back to back.  Each paper starts on a page whose header carries the
college name, the regulation (ARxx) and a paper CODE.  Some PDFs are a single
paper, and a few old scans have no text layer at all.

Rules:
  * A new paper starts only on a page that proves it is an exam front page.
  * Pages that follow a front page belong to that paper until the next proof.
  * Stub/blank pages are merged into the adjacent paper with the same code.
  * Identical repeated scans inside one PDF are reported as duplicates, not
    indexed twice.
  * If no front page can be proven, the entire PDF is treated as ONE paper and
    flagged for review - we never invent a split.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

COLLEGE_RE = re.compile(r"ADITYA\s+INSTITUTE\s+OF\s+TECHN", re.I)
CODE_RE = re.compile(r"\bCODE\s*[:\-]?\s*([0-9]{2}[A-Z]{2,4}[0-9]{2,5}[A-Z]?|[A-Z]{2,4}[0-9]{3,5}[A-Z]?)\b", re.I)
CODEISH_RE = re.compile(r"\b([0-9]{2}[A-Z]{2,4}[0-9]{2,5}[A-Z]?)\b")
REG_RE = re.compile(r"\bAR\s*[-_]?\s*(?:25|24|23|22|20|19|18|16|13)\b", re.I)
EXAM_RE = re.compile(r"EXAMINATIONS?|SEMESTER", re.I)
SET_RE = re.compile(r"\bSET\s*[-:]?\s*(III|II|IV|I|V|[0-9])\b", re.I)
_SET_ROMAN = {"I": "1", "II": "2", "III": "3", "IV": "4", "V": "5"}


def flat(text: str) -> str:
    return " ".join((text or "").split())


def extract_code(text: str) -> Optional[str]:
    head = flat(text)[:900]
    m = CODE_RE.search(head) or CODEISH_RE.search(head[:220])
    return m.group(1).upper() if m else None


def extract_set(text: str) -> Optional[str]:
    m = SET_RE.search(flat(text)[:900])
    if not m:
        return None
    token = m.group(1).upper()
    return _SET_ROMAN.get(token, token)


def is_paper_front_page(text: str) -> bool:
    """True only when the page carries unambiguous exam front-page evidence."""
    if not text:
        return False
    head = flat(text)[:900]
    if not COLLEGE_RE.search(head):
        return False
    has_reg = bool(REG_RE.search(head))
    has_code = bool(CODE_RE.search(head) or CODEISH_RE.search(head[:220]))
    has_exam = bool(EXAM_RE.search(head))
    # Front pages always have a regulation + code; the exam wording is present
    # on every authentic AITAM paper but tolerate an OCR gap on old scans.
    return has_code and (has_reg or has_exam)


@dataclass
class PaperSpan:
    start: int
    end: int  # inclusive
    code: Optional[str] = None
    set_label: Optional[str] = None
    char_count: int = 0
    duplicate: bool = False
    notes: List[str] = field(default_factory=list)

    @property
    def page_count(self) -> int:
        return self.end - self.start + 1


def _group_text(pages_text: List[str], span: PaperSpan) -> str:
    return "\n".join(pages_text[span.start : span.end + 1])


def split_paper_spans(pages_text: List[str]) -> List[PaperSpan]:
    """Return conservative paper page spans (0-based, inclusive)."""
    n = len(pages_text)
    if n == 0:
        return []
    if n == 1:
        span = PaperSpan(0, 0)
        span.code = extract_code(pages_text[0])
        span.set_label = extract_set(pages_text[0])
        span.char_count = len(flat(pages_text[0]))
        return [span]

    starts = [i for i, t in enumerate(pages_text) if is_paper_front_page(t)]

    # No provable front page -> one paper for the whole PDF (marked for review).
    if not starts:
        span = PaperSpan(0, n - 1)
        span.code = extract_code(pages_text[0])
        span.char_count = len(flat(_group_text(pages_text, span)))
        span.notes.append("no_front_page_detected_single_document")
        return [span]

    # Prepend leading pages only when they carry real content (e.g. a cover).
    if starts[0] > 0:
        lead_chars = sum(len(flat(pages_text[i])) for i in range(starts[0]))
        if lead_chars >= 120:
            starts = [0] + starts

    spans: List[PaperSpan] = []
    for idx, s in enumerate(starts):
        e = starts[idx + 1] - 1 if idx + 1 < len(starts) else n - 1
        span = PaperSpan(s, e)
        span.code = extract_code(pages_text[s])
        span.set_label = extract_set(pages_text[s])
        span.char_count = len(flat(_group_text(pages_text, span)))
        spans.append(span)

    # Blank/short leading pages before the second front page are separators.
    # Merge a stub span into the neighbouring span that shares its code.
    merged: List[PaperSpan] = []
    for span in spans:
        if span.char_count < 120 and merged:
            prev = merged[-1]
            if prev.end + 1 == span.start and (
                not span.code or not prev.code or span.code == prev.code
            ):
                prev.end = span.end
                prev.char_count = len(flat(_group_text(pages_text, prev)))
                if span.code and not prev.code:
                    prev.code = span.code
                continue
        if span.char_count < 120 and span.code:
            span.notes.append("stub_front_page")
        merged.append(span)

    # Merge stub last span into the previous span when it adds nothing new.
    if len(merged) >= 2 and merged[-1].char_count < 120:
        last = merged.pop()
        merged[-1].end = last.end
        merged[-1].char_count = len(flat(_group_text(pages_text, merged[-1])))

    # Drop exact duplicates (same code/regulation/set repeats inside one PDF).
    seen: Dict[str, int] = {}
    result: List[PaperSpan] = []
    for span in merged:
        body = flat(_group_text(pages_text, span))[:6000]
        key = f"{span.code or ''}|{span.set_label or ''}|{body}"
        if span.code and key in seen:
            span.duplicate = True
            span.notes.append(f"duplicate_of_page_{seen[key] + 1}")
            result.append(span)
            continue
        seen[key] = span.start
        result.append(span)

    return result
