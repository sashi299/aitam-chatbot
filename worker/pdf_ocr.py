"""PDF rendering (PyMuPDF), image thumbnails (Pillow), and Gemini Vision OCR pipeline."""

import base64
import io
import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Tuple

import pymupdf as fitz  # PyMuPDF
import requests
from PIL import Image, ImageOps


@dataclass
class RenderedPage:
    page_number: int
    png_bytes: bytes
    thumb_bytes: bytes
    width: int
    height: int
    embedded_text: str = ""
    ocr_text: str = ""
    ocr_confidence: float = 0.0


@dataclass
class ProcessedDocumentMedia:
    page_count: int
    pages: List[RenderedPage] = field(default_factory=list)
    combined_text: str = ""
    avg_confidence: float = 0.0
    needs_manual_review: bool = False
    warnings: List[str] = field(default_factory=list)


def _gemini_keys() -> List[str]:
    raw = [
        *(os.getenv("GEMINI_API_KEYS", "") or "").split(","),
        os.getenv("GEMINI_API_KEY", ""),
        os.getenv("GEMINI_API_KEY_2", ""),
    ]
    seen = []
    for k in raw:
        k = k.strip()
        if k and k not in seen:
            seen.append(k)
    return seen


def _make_thumbnail(png_or_img_bytes: bytes, max_width: int = 420) -> Tuple[bytes, int, int]:
    with Image.open(io.BytesIO(png_or_img_bytes)) as img:
        img = ImageOps.exif_transpose(img)
        w, h = img.size
        rgb = img.convert("RGB")
        if w > max_width:
            new_h = max(1, int(round(h * (max_width / float(w)))))
            thumb = rgb.resize((max_width, new_h), Image.Resampling.LANCZOS)
        else:
            thumb = rgb
        out = io.BytesIO()
        thumb.save(out, format="JPEG", quality=80, optimize=True)
        return out.getvalue(), w, h


def _normalize_image_png(image_bytes: bytes) -> Tuple[bytes, bytes, int, int]:
    """Preserve original visual fidelity while respecting EXIF rotation and producing PNG + JPEG thumb."""
    with Image.open(io.BytesIO(image_bytes)) as img:
        img = ImageOps.exif_transpose(img)
        w, h = img.size
        out_png = io.BytesIO()
        img.save(out_png, format="PNG", optimize=True)
        png_data = out_png.getvalue()
        thumb_data, _, _ = _make_thumbnail(png_data)
        return png_data, thumb_data, w, h


def ocr_image_with_gemini(image_bytes: bytes, mime_type: str = "image/jpeg") -> Tuple[str, float, str]:
    """Extract text & header metadata from scanned page/photo via Gemini Vision without inventing unclear text.

    Returns (text, confidence, warning).
    """
    keys = _gemini_keys()
    if not keys:
        return "", 0.0, "GEMINI_API_KEY missing; OCR skipped"

    b64 = base64.b64encode(image_bytes).decode("ascii")
    prompt = (
        "Read this AITAM college document/question-paper image carefully (supports English and Telugu, tables, equations, rotated or blurry scans).\n"
        "Return strict JSON with keys:\n"
        '  "confidence": number between 0.0 and 1.0 reflecting readability,\n'
        '  "text": plain-text transcription preserving heading, subject code, subject name, branch/year/semester/regulation if printed, exam date, question numbers, and marks (use [UNCLEAR] for illegible parts — NEVER invent missing text).\n'
        "Output JSON only."
    )
    models = [
        m
        for m in dict.fromkeys(
            [os.getenv("GEMINI_MODEL", "gemini-flash-lite-latest"), "gemini-flash-lite-latest", "gemini-3.5-flash-lite"]
        )
        if m
    ]
    last_err = ""
    for model in models:
        t_cfg = {"thinkingLevel": "low"} if "3.8" in model else {"thinkingLevel": "minimal"}
        for key in keys:
            try:
                resp = requests.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                    headers={"Content-Type": "application/json", "x-goog-api-key": key},
                    json={
                        "contents": [
                            {
                                "role": "user",
                                "parts": [
                                    {"inlineData": {"mimeType": mime_type, "data": b64}},
                                    {"text": prompt},
                                ],
                            }
                        ],
                        "generationConfig": {"temperature": 0, "maxOutputTokens": 3000, "thinkingConfig": t_cfg},
                    },
                    timeout=35,
                )
                if resp.status_code == 429:
                    last_err = f"{model} 429"
                    continue
                if not resp.ok:
                    last_err = f"{model} HTTP {resp.status_code}"
                    break
                parts = ((resp.json().get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
                raw = "".join(p.get("text", "") for p in parts).strip()
                raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.S).strip()
                try:
                    parsed = json.loads(raw)
                    txt = str(parsed.get("text") or "").strip()
                    conf = float(parsed.get("confidence", 0.7 if txt else 0.0))
                    conf = max(0.0, min(1.0, conf))
                    return txt, conf, ""
                except Exception:
                    # Fallback if model returned plain text instead of JSON
                    conf = 0.65 if len(raw) > 40 else 0.25
                    return raw, conf, ""
            except Exception as exc:
                last_err = str(exc)
    return "", 0.0, f"OCR failed: {last_err}"


def process_pdf_file(
    pdf_path: Path,
    dpi: Optional[int] = None,
    enable_vision_ocr: bool = True,
    max_ocr_pages: int = 8,
) -> ProcessedDocumentMedia:
    """Render every page of a PDF to PNG + JPEG thumbnail, extract embedded text, and OCR scanned pages."""
    render_dpi = dpi or int(os.getenv("WORKER_RENDER_DPI", "160"))
    zoom = max(1.0, render_dpi / 72.0)
    mat = fitz.Matrix(zoom, zoom)

    pages: List[RenderedPage] = []
    warnings: List[str] = []
    ocr_calls = 0

    try:
        doc = fitz.open(str(pdf_path))
    except Exception as exc:
        return ProcessedDocumentMedia(
            page_count=0,
            pages=[],
            combined_text="",
            avg_confidence=0.0,
            needs_manual_review=True,
            warnings=[f"Failed to open PDF: {exc}"],
        )

    with doc:
        for idx, page in enumerate(doc):
            page_num = idx + 1
            embedded = " ".join((page.get_text("text") or "").split())
            pix = page.get_pixmap(matrix=mat, alpha=False)
            png_bytes = pix.tobytes("png")
            thumb_bytes, w, h = _make_thumbnail(png_bytes)

            ocr_text = embedded
            conf = 0.95 if len(embedded) >= 80 else 0.0

            if len(embedded) < 80 and enable_vision_ocr and ocr_calls < max_ocr_pages:
                ocr_calls += 1
                # Use JPEG payload for OCR upload speed while storing full PNG for display
                ocr_jpg, _, _ = _make_thumbnail(png_bytes, max_width=1400)
                vis_txt, vis_conf, warn = ocr_image_with_gemini(ocr_jpg, "image/jpeg")
                if warn:
                    warnings.append(f"p{page_num}: {warn}")
                if vis_txt:
                    ocr_text = f"{embedded}\n{vis_txt}".strip() if embedded else vis_txt
                    conf = vis_conf

            pages.append(
                RenderedPage(
                    page_number=page_num,
                    png_bytes=png_bytes,
                    thumb_bytes=thumb_bytes,
                    width=w,
                    height=h,
                    embedded_text=embedded,
                    ocr_text=ocr_text,
                    ocr_confidence=conf,
                )
            )

    combined = "\n\n".join(p.ocr_text for p in pages if p.ocr_text).strip()
    avg_conf = sum(p.ocr_confidence for p in pages) / len(pages) if pages else 0.0
    needs_review = avg_conf < 0.45 or len(combined) < 40
    return ProcessedDocumentMedia(
        page_count=len(pages),
        pages=pages,
        combined_text=combined,
        avg_confidence=round(avg_conf, 3),
        needs_manual_review=needs_review,
        warnings=warnings,
    )


_PAPER_START_RE = re.compile(
    r"(ADITYA\s+INSTITUTE\s+OF\s+TECHNOLOGY\s+AND\s+MANAGEMENT.{0,220}?(?:EXAMINATIONS|SET\s*-?\s*\d|CODE\s*:)|^\s*(?:AR\s*\d{2}\s+)?CODE\s*:\s*[A-Z0-9]{5,})",
    re.I | re.S,
)
_EVAL_KEY_RE = re.compile(r"\b(SCHEME\s+OF\s+EVALUATION|KEY\s+OF\s+EVALUATION)\b", re.I)


def split_pdf_paper_ranges(pages: List[RenderedPage]) -> List[Tuple[int, int, bool]]:
    """Detect individual question-paper boundaries inside multi-paper compiled AITAM PDFs.

    Returns list of (start_0_idx, end_0_idx_inclusive, is_eval_key).
    """
    if not pages:
        return []
    starts: List[Tuple[int, bool]] = [(0, bool(_EVAL_KEY_RE.search(pages[0].ocr_text[:400])))]
    for i in range(1, len(pages)):
        head = (pages[i].ocr_text or "")[:650]
        is_eval = bool(_EVAL_KEY_RE.search(head))
        if _PAPER_START_RE.search(head) or is_eval:
            starts.append((i, is_eval))

    ranges: List[Tuple[int, int, bool]] = []
    for idx, (st, is_eval) in enumerate(starts):
        end = (starts[idx + 1][0] - 1) if idx + 1 < len(starts) else (len(pages) - 1)
        if end >= st:
            ranges.append((st, end, is_eval))
    return ranges


def slice_pdf_bytes(pdf_path: Path, start_idx: int, end_idx: int) -> bytes:
    """Create a standalone PDF containing only pages [start_idx..end_idx] (0-based inclusive)."""
    with fitz.open(str(pdf_path)) as src, fitz.open() as out_doc:
        out_doc.insert_pdf(src, from_page=start_idx, to_page=end_idx)
        return out_doc.tobytes(garbage=3, deflate=True)


def process_image_file(image_path: Path, enable_vision_ocr: bool = True) -> ProcessedDocumentMedia:
    """Process an image-based question paper (JPG/JPEG/PNG/etc.) into display image + thumbnail + OCR text."""
    raw = image_path.read_bytes()
    try:
        png_bytes, thumb_bytes, w, h = _normalize_image_png(raw)
    except Exception as exc:
        return ProcessedDocumentMedia(
            page_count=0,
            pages=[],
            combined_text="",
            avg_confidence=0.0,
            needs_manual_review=True,
            warnings=[f"Unreadable image: {exc}"],
        )

    ocr_txt = ""
    conf = 0.0
    warnings: List[str] = []
    if enable_vision_ocr:
        ocr_payload, _, _ = _make_thumbnail(png_bytes, max_width=1400)
        ocr_txt, conf, warn = ocr_image_with_gemini(ocr_payload, "image/jpeg")
        if warn:
            warnings.append(warn)

    page = RenderedPage(
        page_number=1,
        png_bytes=png_bytes,
        thumb_bytes=thumb_bytes,
        width=w,
        height=h,
        embedded_text="",
        ocr_text=ocr_txt,
        ocr_confidence=conf,
    )
    needs_review = conf < 0.45 or len(ocr_txt) < 30
    return ProcessedDocumentMedia(
        page_count=1,
        pages=[page],
        combined_text=ocr_txt,
        avg_confidence=round(conf, 3),
        needs_manual_review=needs_review,
        warnings=warnings,
    )
