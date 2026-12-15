"""
Safe ingestion for non-PDF college files.

Downloads stream to disk, extracts text/tables without executing anything,
and recurses into archives in memory with zip-slip, symlink, count, size,
ratio, and depth caps. Archive children keep their parent archive URL as
provenance (sourceParent + archivePath).

Run directly for one URL:
    python scraper/file_ingest.py https://adityatekkali.edu.in/path/file.docx
"""
from __future__ import annotations

import csv
import hashlib
import io
import os
import re
import sys
import tempfile
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from urllib.parse import unquote, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import crawl as crawl_mod  # noqa: E402

MAX_FILE_BYTES = int(os.environ.get("MAX_FILE_BYTES", str(250 * 1024 * 1024)))
MAX_OFFICE_BYTES = int(os.environ.get("MAX_OFFICE_BYTES", str(100 * 1024 * 1024)))
MAX_IMAGE_BYTES = int(os.environ.get("MAX_IMAGE_BYTES", str(25 * 1024 * 1024)))
MAX_ARCHIVE_BYTES = int(os.environ.get("MAX_ARCHIVE_BYTES", str(500 * 1024 * 1024)))
MAX_ARCHIVE_FILES = int(os.environ.get("MAX_ARCHIVE_FILES", "2000"))
MAX_ARCHIVE_TOTAL_BYTES = int(os.environ.get("MAX_ARCHIVE_TOTAL_BYTES", str(1024 * 1024 * 1024)))
MAX_ARCHIVE_CHILD_BYTES = int(os.environ.get("MAX_ARCHIVE_CHILD_BYTES", str(100 * 1024 * 1024)))
MAX_ARCHIVE_DEPTH = int(os.environ.get("MAX_ARCHIVE_DEPTH", "3"))
MAX_TEXT_CHARS = int(os.environ.get("MAX_FILE_TEXT_CHARS", "800000"))
MAX_IMAGE_PIXELS = int(os.environ.get("MAX_IMAGE_PIXELS", "50000000"))

ARCHIVE_EXTS = crawl_mod.ARCHIVE_EXTS
IMAGE_EXTS = crawl_mod.IMAGE_EXTS
OFFICE_EXTS = crawl_mod.OFFICE_EXTS
EXECUTABLE_EXTS = {".exe", ".dll", ".bat", ".cmd", ".ps1", ".sh", ".jar", ".class", ".msi", ".com", ".scr"}


def _clean(text: str) -> str:
    return crawl_mod.clean_lines(str(text or ""))


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _title_from_url(url: str) -> str:
    name = unquote(os.path.basename(urlparse(url).path)).strip()
    name = re.sub(r"\.[a-z0-9]{1,8}$", "", name, flags=re.I)
    return re.sub(r"\s+", " ", name.replace("_", " ").replace("-", " ")).strip() or url


def _base_record(url, parent="", archive_path=""):
    ext = crawl_mod.path_ext(url.split("#")[0]) if "#" not in url else crawl_mod.path_ext(url)
    if "#" in url:
        # Archive-child URLs carry the member name in the fragment.
        frag = url.split("#", 1)[1].strip("/")
        ext = crawl_mod.path_ext(frag) or ext
    return {
        "url": url,
        "title": _title_from_url(url.split("#")[0]),
        "text": "",
        "pageTexts": [],
        "tables": [],
        "kind": ext[1:] if ext else "file",
        "contentType": ext[1:] if ext else "file",
        "bytes": 0,
        "hash": "",
        "extractor": "",
        "ocr": False,
        "needsOcr": False,
        "status": 200,
        "source": "live",
        "sourceParent": parent or "",
        "parentUrl": parent or "",
        "archivePath": archive_path or "",
        "metadata": crawl_mod.infer_metadata(url, "", ""),
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
    }


def _finish_record(rec, text="", tables=None, extractor="", ocr=False, needs_ocr=False, byte_count=None, file_hash=""):
    rec["text"] = _clean(text)[:MAX_TEXT_CHARS]
    if not rec["text"].strip() and tables:
        lines = []
        for tb in tables:
            for row in tb.get("rows") or []:
                lines.append(" | ".join(str(c) for c in row if c is not None))
        rec["text"] = _clean("\n".join(lines))[:MAX_TEXT_CHARS]
    rec["pageTexts"] = [rec["text"][:20000]] if rec["text"] else []
    rec["tables"] = tables or []
    rec["extractor"] = extractor or ""
    rec["ocr"] = bool(ocr)
    rec["needsOcr"] = bool(needs_ocr or len(rec["text"].strip()) < 80)
    if byte_count is not None:
        rec["bytes"] = int(byte_count)
    if file_hash:
        rec["hash"] = file_hash
    rec["metadata"] = {**crawl_mod.infer_metadata(rec["url"], rec.get("title", ""), rec["text"][:4000]), **(rec.get("metadata") or {})}
    if rec.get("sourceParent") and not rec["metadata"].get("department"):
        rec["metadata"].update({k: v for k, v in crawl_mod.infer_metadata(rec["sourceParent"]).items() if v and not rec["metadata"].get(k)})
    return rec


def decode_text_bytes(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16", "latin-1"):
        try:
            return data.decode(enc)
        except Exception:
            continue
    return data.decode("utf-8", errors="replace")


def legacy_office_strings(data: bytes, min_len: int = 4) -> str:
    """Extract readable strings from legacy .doc/.xls/.ppt binaries.

    No external parser is assumed. This is intentionally conservative: it
    recovers searchable labels/values and is marked extractor=
    legacy-office-strings so coverage can distinguish it from OOXML parses.
    """
    found = []
    seen = set()

    def _junk(value: str) -> bool:
        # Drop binary/image-table noise while keeping sentences, dates and
        # amounts. Real Office text has vowels and mostly letters/spaces.
        if not value:
            return True
        letters = sum(1 for c in value if c.isalpha() or c == " ")
        digits = sum(1 for c in value if c.isdigit())
        punct = sum(1 for c in value if c in ".,/-:%()&@")
        ratio = (letters + digits + punct) / max(1, len(value))
        if ratio < 0.82:
            return True
        has_vowel = bool(re.search(r"[aeiouAEIOU]", value))
        if not has_vowel and digits == 0:
            return True
        if " " not in value and len(value) >= 8 and not has_vowel:
            return True
        return False

    def add(value):
        value = re.sub(r"\s+", " ", str(value or "")).strip()
        if len(value) >= min_len and value not in seen and not _junk(value):
            seen.add(value)
            found.append(value)

    for m in re.finditer(rb"[\x20-\x7e\t]{4,}", data or b""):
        try:
            add(m.group(0).decode("ascii", "ignore"))
        except Exception:
            pass
    # UTF-16LE runs (common in Word/PowerPoint text).
    for m in re.finditer(rb"(?:[\x20-\x7e]\x00){4,}", data or b""):
        try:
            add(m.group(0).decode("utf-16le", "ignore"))
        except Exception:
            pass
    return _clean("\n".join(found))


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _xml_texts(root, wanted):
    out = []
    for el in root.iter():
        if _local(el.tag) in wanted and el.text and el.text.strip():
            out.append(el.text.strip())
    return out


def _docx_tables(root):
    tables = []
    for tbl in root.iter():
        if _local(tbl.tag) != "tbl":
            continue
        rows = []
        for tr in tbl:
            if _local(tr.tag) != "tr":
                continue
            cells = []
            for tc in tr:
                if _local(tc.tag) != "tc":
                    continue
                cells.append(" ".join(_xml_texts(tc, {"t"})).strip())
            if any(cells):
                rows.append(cells)
        if rows:
            tables.append({"index": len(tables), "rows": rows[:500]})
    return tables


def extract_docx(data: bytes) -> dict:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        parts = []
        tables = []
        for name in names:
            if name == "word/document.xml" or re.match(r"word/(header|footer)\d*\.xml$", name):
                root = ET.fromstring(z.read(name))
                if name == "word/document.xml":
                    tables.extend(_docx_tables(root))
                # Paragraph-by-paragraph text preserves reading order better
                # than a flat iterator over every w:t node.
                for p in root.iter():
                    if _local(p.tag) == "p":
                        txt = "".join(_xml_texts(p, {"t"})).strip()
                        if txt:
                            parts.append(txt)
        for tb in tables:
            for row in tb["rows"]:
                parts.append(" | ".join(row))
        return {"text": _clean("\n".join(parts)), "tables": tables, "extractor": "docx-xml"}


def _col_index(cell_ref: str) -> int:
    letters = re.match(r"([A-Z]+)", cell_ref or "")
    n = 0
    for ch in letters.group(1) if letters else "":
        n = n * 26 + (ord(ch) - 64)
    return max(0, n - 1)


def extract_xlsx_stdlib(data: bytes) -> dict:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = set(z.namelist())
        shared = []
        if "xl/sharedStrings.xml" in names:
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root:
                shared.append("".join(_xml_texts(si, {"t"})))
        sheet_names = [n for n in sorted(names) if re.match(r"xl/worksheets/sheet\d+\.xml$", n)]
        tables = []
        lines = []
        for si, name in enumerate(sheet_names):
            root = ET.fromstring(z.read(name))
            rows_by_idx = {}
            for c in root.iter():
                if _local(c.tag) != "c":
                    continue
                ref = c.attrib.get("r", "")
                ridx = int(re.search(r"(\d+)$", ref).group(1)) - 1 if re.search(r"(\d+)$", ref or "") else 0
                cidx = _col_index(ref)
                t = c.attrib.get("t", "")
                value = ""
                for child in c:
                    if _local(child.tag) == "v" and child.text is not None:
                        value = child.text
                        if t == "s":
                            try:
                                value = shared[int(value)]
                            except Exception:
                                value = ""
                    elif _local(child.tag) == "is":
                        value = "".join(_xml_texts(child, {"t"}))
                rows_by_idx.setdefault(ridx, {})[cidx] = value
            rows = []
            for ridx in sorted(rows_by_idx):
                maxc = max(rows_by_idx[ridx].keys()) if rows_by_idx[ridx] else -1
                row = [str(rows_by_idx[ridx].get(i, "")) for i in range(maxc + 1)]
                if any(row):
                    rows.append(row)
                    lines.append(f"Sheet {si + 1}: " + " | ".join(row) if ridx == min(rows_by_idx) else " | ".join(row))
            if rows:
                tables.append({"index": si, "name": f"Sheet {si + 1}", "rows": rows[:1000]})
        return {"text": _clean("\n".join(lines)), "tables": tables, "extractor": "xlsx-xml"}


def extract_xlsx(data: bytes) -> dict:
    try:
        import openpyxl

        wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        tables = []
        lines = []
        for si, ws in enumerate(wb.worksheets):
            rows = []
            for row in ws.iter_rows(min_row=1, max_row=1000, max_col=50):
                cells = ["" if c is None else str(c) for c in row]
                while cells and cells[-1] == "":
                    cells.pop()
                if any(cells):
                    rows.append(cells)
                    lines.append(" | ".join(cells))
            if rows:
                tables.append({"index": si, "name": ws.title, "rows": rows})
            if len(tables) >= 20:
                break
        return {"text": _clean("\n".join(lines)), "tables": tables, "extractor": "openpyxl"}
    except Exception:
        return extract_xlsx_stdlib(data)


def extract_pptx(data: bytes) -> dict:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        slide_names = []
        for name in z.namelist():
            m = re.match(r"ppt/slides/slide(\d+)\.xml$", name)
            if m:
                slide_names.append((int(m.group(1)), name))
        parts = []
        tables = []
        for num, name in sorted(slide_names):
            root = ET.fromstring(z.read(name))
            parts.append(f"Slide {num}:")
            for p in root.iter():
                if _local(p.tag) == "p":
                    txt = "".join(_xml_texts(p, {"t"})).strip()
                    if txt:
                        parts.append(txt)
            for tbl in root.iter():
                if _local(tbl.tag) != "tbl":
                    continue
                rows = []
                for tr in tbl:
                    if _local(tr.tag) != "tr":
                        continue
                    cells = [" ".join(_xml_texts(tc, {"t"})).strip() for tc in tr if _local(tc.tag) == "tc"]
                    if any(cells):
                        rows.append(cells)
                if rows:
                    tables.append({"index": len(tables), "rows": rows[:200]})
        return {"text": _clean("\n".join(parts)), "tables": tables, "extractor": "pptx-xml"}


def extract_csv_text(data: bytes) -> dict:
    text = decode_text_bytes(data)
    sample = text[:4096]
    delimiter = ","
    try:
        delimiter = csv.Sniffer().sniff(sample, delimiters=[",", ";", "\t", "|"]).delimiter
    except Exception:
        pass
    rows = []
    try:
        reader = csv.reader(io.StringIO(text), delimiter=delimiter)
        for row in reader:
            cells = [str(c).strip() for c in row]
            if any(cells):
                rows.append(cells)
            if len(rows) >= 1000:
                break
    except Exception:
        rows = [[line] for line in text.splitlines() if line.strip()][:1000]
    printable = "\n".join(" | ".join(r) for r in rows)
    return {"text": _clean(printable), "tables": [{"index": 0, "rows": rows}] if rows else [], "extractor": "csv"}


def _sniff_ooxml_kind(data: bytes):
    if data[:2] != b"PK":
        return ""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            names = set(z.namelist())
    except Exception:
        return ""
    if "word/document.xml" in names:
        return ".docx"
    if "xl/workbook.xml" in names:
        return ".xlsx"
    if "ppt/presentation.xml" in names:
        return ".pptx"
    return ""


def extract_from_bytes(data: bytes, ext: str) -> dict:
    ext = (ext or "").lower()
    sniffed = _sniff_ooxml_kind(data)
    effective = sniffed or ext
    if effective == ".docx":
        return extract_docx(data)
    if effective == ".xlsx":
        return extract_xlsx(data)
    if effective == ".pptx":
        return extract_pptx(data)
    if effective == ".csv":
        return extract_csv_text(data)
    if effective == ".txt" or ext in (".txt", ".csv"):
        text = decode_text_bytes(data)
        return {"text": _clean(text), "tables": [], "extractor": "text"}
    if ext in (".doc", ".xls", ".ppt"):
        return {"text": legacy_office_strings(data), "tables": [], "extractor": "legacy-office-strings"}
    if ext in OFFICE_EXTS:
        # Unknown Office subtype: fall back to readable strings rather than
        # silently dropping the document.
        return {"text": legacy_office_strings(data), "tables": [], "extractor": "legacy-office-strings"}
    return {"text": "", "tables": [], "extractor": "unsupported", "unsupported": True}


def ocr_image_bytes(data: bytes, ocr: bool = True):
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    with Image.open(io.BytesIO(data)) as im:
        im.load()
        width, height = im.size
        pixels = int(width or 0) * int(height or 0)
        if pixels > MAX_IMAGE_PIXELS:
            return "", "", {"width": width, "height": height, "pixels": pixels, "tooLarge": True}
        img = im.convert("RGB")
        img.thumbnail((3000, 3000))
        meta = {"width": width, "height": height, "pixels": pixels, "tooLarge": False}
    if not ocr:
        return "", "", meta
    import numpy as np

    text, engine = crawl_mod.ocr_array(np.asarray(img, dtype=np.uint8))
    return text, engine, meta


def ocr_image_path(path: str, ocr: bool = True):
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    with Image.open(path) as im:
        im.load()
        width, height = im.size
        pixels = int(width or 0) * int(height or 0)
        if pixels > MAX_IMAGE_PIXELS:
            return "", "", {"width": width, "height": height, "pixels": pixels, "tooLarge": True}
        img = im.convert("RGB")
        img.thumbnail((3000, 3000))
        meta = {"width": width, "height": height, "pixels": pixels, "tooLarge": False}
    if not ocr:
        return "", "", meta
    import numpy as np

    text, engine = crawl_mod.ocr_array(np.asarray(img, dtype=np.uint8))
    return text, engine, meta


def image_record(url, parent, byte_count, file_hash, ocr=True, path=None, data=None, archive_path=""):
    rec = _base_record(url, parent=parent, archive_path=archive_path)
    try:
        if path:
            text, engine, meta = ocr_image_path(path, ocr=ocr)
        else:
            text, engine, meta = ocr_image_bytes(data or b"", ocr=ocr)
    except Exception as e:
        rec.update({"failed": True, "status": 422, "error": f"image decode/OCR failed: {str(e)[:240]}"})
        return rec
    rec["image"] = meta
    if meta.get("tooLarge"):
        rec.update({"skipped": True, "skipReason": "image pixel count exceeds decompression cap", "error": "image too large (pixel cap)"})
        return _finish_record(rec, "", extractor="", needs_ocr=False, byte_count=byte_count, file_hash=file_hash)
    small_decorative = (meta.get("width") or 0) < 160 and (meta.get("height") or 0) < 160
    if not text and small_decorative:
        rec.update({"skipped": True, "skipReason": "small decorative image with no OCR text"})
    return _finish_record(rec, text, extractor=engine or ("rapidocr" if text else ""), ocr=bool(text), needs_ocr=not bool(text), byte_count=byte_count, file_hash=file_hash)


def validate_archive_member(name: str, info=None):
    """Return (safe_relative_path, reason). Rejects traversal/absolute/drive/symlink."""
    raw = str(name or "")
    if not raw or "\x00" in raw:
        return "", "empty or NUL member name"
    if "\\" in raw:
        return "", "backslash in member name"
    if re.match(r"^[A-Za-z]:", raw) or raw.startswith("/") or raw.startswith("//"):
        return "", "absolute member path"
    parts = []
    for part in raw.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            return "", "path traversal (..) in member name"
        parts.append(part)
    if not parts:
        return "", "empty member name"
    if info is not None:
        mode = getattr(info, "external_attr", 0) >> 16
        if mode and (mode & 0o170000) == 0o120000:
            return "", "symlink member"
        if getattr(info, "is_symlink", None):
            try:
                if info.is_symlink():
                    return "", "symlink member"
            except Exception:
                pass
    return "/".join(parts), ""


def _archive_child_records(data: bytes, member: str, child_url: str, parent_url: str, depth: int, ocr: bool, archive_prefix: str = ""):
    ext = crawl_mod.path_ext(member)
    file_hash = _sha256(data)
    archive_path = f"{archive_prefix}{member}" if archive_prefix else member
    if ext in crawl_mod.ARCHIVE_EXTS:
        if depth >= MAX_ARCHIVE_DEPTH:
            rec = _base_record(child_url, parent=parent_url, archive_path=archive_path)
            rec.update({"skipped": True, "skipReason": f"archive nesting depth exceeds cap ({MAX_ARCHIVE_DEPTH})"})
            return [_finish_record(rec, "", byte_count=len(data), file_hash=file_hash)]
        fd, tmp = tempfile.mkstemp(prefix="child-", suffix=ext, dir=os.path.join(crawl_mod.OUTDIR, "tmp") if os.path.isdir(os.path.join(crawl_mod.OUTDIR, "tmp")) else None)
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            return process_archive_path(tmp, child_url, parent_url, depth + 1, ocr, archive_prefix=archive_path + "/")
        finally:
            try:
                os.unlink(tmp)
            except OSError:
                pass
    if ext in EXECUTABLE_EXTS or ext == "":
        rec = _base_record(child_url, parent=parent_url, archive_path=archive_path)
        rec.update({"skipped": True, "skipReason": "executable or extensionless archive member is never executed/indexed as text"})
        return [_finish_record(rec, "", byte_count=len(data), file_hash=file_hash)]
    if ext == ".pdf":
        fd, tmp = tempfile.mkstemp(prefix="child-", suffix=".pdf", dir=os.path.join(crawl_mod.OUTDIR, "tmp") if os.path.isdir(os.path.join(crawl_mod.OUTDIR, "tmp")) else None)
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            rec = crawl_mod.extract_pdf_path(tmp, url=child_url, parent=parent_url, ocr=ocr)
        finally:
            try:
                os.unlink(tmp)
            except OSError:
                pass
        rec = {**_base_record(child_url, parent=parent_url, archive_path=archive_path), **rec}
        rec["archivePath"] = archive_path
        rec["hash"] = file_hash
        return [rec]
    if ext in IMAGE_EXTS:
        return [image_record(child_url, parent_url, len(data), file_hash, ocr=ocr, data=data, archive_path=archive_path)]
    rec = _base_record(child_url, parent=parent_url, archive_path=archive_path)
    try:
        extracted = extract_from_bytes(data, ext)
    except Exception as e:
        rec.update({"failed": True, "status": 422, "error": f"extraction failed: {str(e)[:240]}"})
        return [rec]
    if extracted.get("unsupported"):
        rec.update({"skipped": True, "skipReason": f"unsupported archive member type {ext or '(none)'}"})
        return [_finish_record(rec, "", byte_count=len(data), file_hash=file_hash)]
    return [_finish_record(rec, extracted.get("text", ""), tables=extracted.get("tables"), extractor=extracted.get("extractor", ""), byte_count=len(data), file_hash=file_hash)]


def _process_zip_path(path, url, parent, depth, ocr, archive_prefix=""):
    records = []
    archive_rec = _base_record(url, parent=parent, archive_path=archive_prefix.rstrip("/"))
    archive_rec.update({"kind": "zip", "contentType": "zip", "title": _title_from_url(url)})
    try:
        with zipfile.ZipFile(path) as z:
            infos = [i for i in z.infolist() if not i.is_dir()]
            if len(infos) > MAX_ARCHIVE_FILES:
                archive_rec.update({"failed": True, "status": 413, "error": f"archive file count {len(infos)} exceeds cap {MAX_ARCHIVE_FILES}"})
                return [archive_rec]
            total = sum(int(i.file_size or 0) for i in infos)
            if total > MAX_ARCHIVE_TOTAL_BYTES:
                archive_rec.update({"failed": True, "status": 413, "error": f"archive uncompressed size {total} exceeds cap {MAX_ARCHIVE_TOTAL_BYTES}"})
                return [archive_rec]
            child_names = []
            for info in sorted(infos, key=lambda x: x.filename.lower()):
                safe, reason = validate_archive_member(info.filename, info)
                archive_path = f"{archive_prefix}{info.filename.lstrip('/')}"
                child_url = f"{url}#/{archive_path}"
                if not safe:
                    rec = _base_record(child_url, parent=url, archive_path=archive_path)
                    rec.update({"skipped": True, "skipReason": reason})
                    records.append(_finish_record(rec, "", byte_count=int(info.file_size or 0)))
                    continue
                if int(info.file_size or 0) > MAX_ARCHIVE_CHILD_BYTES:
                    rec = _base_record(child_url, parent=url, archive_path=archive_path)
                    rec.update({"skipped": True, "skipReason": f"archive member exceeds per-file cap ({MAX_ARCHIVE_CHILD_BYTES} bytes)"})
                    records.append(_finish_record(rec, "", byte_count=int(info.file_size or 0)))
                    continue
                comp = int(getattr(info, "compress_size", 0) or 0)
                unc = int(info.file_size or 0)
                if comp > 0 and unc > 10 * 1024 * 1024 and (unc / max(1, comp)) > 500:
                    rec = _base_record(child_url, parent=url, archive_path=archive_path)
                    rec.update({"skipped": True, "skipReason": "suspicious compression ratio (possible zip bomb)"})
                    records.append(_finish_record(rec, "", byte_count=unc))
                    continue
                try:
                    data = z.read(info.filename)
                except Exception as e:
                    rec = _base_record(child_url, parent=url, archive_path=archive_path)
                    rec.update({"failed": True, "status": 422, "error": f"archive member read failed: {str(e)[:200]}"})
                    records.append(rec)
                    continue
                child_names.append(archive_path)
                records.extend(_archive_child_records(data, safe, child_url, url, depth, ocr, archive_prefix=archive_prefix))
    except zipfile.BadZipFile as e:
        archive_rec.update({"failed": True, "status": 422, "error": f"corrupt zip: {str(e)[:240]}"})
        return [archive_rec]
    except Exception as e:
        archive_rec.update({"failed": True, "status": 422, "error": str(e)[:300]})
        return [archive_rec]
    archive_rec["childCount"] = len(child_names)
    archive_rec["children"] = child_names[:200]
    return [_finish_record(archive_rec, "Archive contents:\n" + "\n".join(child_names), extractor="zip-index", byte_count=os.path.getsize(path) if os.path.exists(path) else 0)] + records


def _process_rar_path(path, url, parent, depth, ocr, archive_prefix=""):
    archive_rec = _base_record(url, parent=parent, archive_path=archive_prefix.rstrip("/"))
    archive_rec.update({"kind": "rar", "contentType": "rar"})
    try:
        import rarfile
    except Exception as e:
        archive_rec.update({"failed": True, "status": 422, "error": f"RAR support unavailable: {str(e)[:200]}"})
        return [archive_rec]
    try:
        with rarfile.RarFile(path) as rf:
            infos = [i for i in rf.infolist() if not getattr(i, "is_directory", lambda: False)()]
            if len(infos) > MAX_ARCHIVE_FILES:
                archive_rec.update({"failed": True, "status": 413, "error": f"archive file count {len(infos)} exceeds cap {MAX_ARCHIVE_FILES}"})
                return [archive_rec]
            records = []
            child_names = []
            for info in sorted(infos, key=lambda x: str(getattr(x, "filename", "")).lower()):
                name = str(getattr(info, "filename", "") or "")
                safe, reason = validate_archive_member(name, info)
                archive_path = f"{archive_prefix}{name.lstrip('/')}"
                child_url = f"{url}#/{archive_path}"
                if not safe:
                    rec = _base_record(child_url, parent=url, archive_path=archive_path)
                    rec.update({"skipped": True, "skipReason": reason})
                    records.append(rec)
                    continue
                try:
                    data = rf.read(name)
                except Exception as e:
                    rec = _base_record(child_url, parent=url, archive_path=archive_path)
                    rec.update({"failed": True, "status": 422, "error": f"RAR member read failed (install unrar/7z): {str(e)[:240]}"})
                    records.append(rec)
                    continue
                child_names.append(archive_path)
                records.extend(_archive_child_records(data, safe, child_url, url, depth, ocr, archive_prefix=archive_prefix))
            archive_rec["childCount"] = len(child_names)
            archive_rec["children"] = child_names[:200]
            return [_finish_record(archive_rec, "Archive contents:\n" + "\n".join(child_names), extractor="rar-index")] + records
    except Exception as e:
        archive_rec.update({"failed": True, "status": 422, "error": f"RAR extraction unavailable: {str(e)[:300]}"})
        return [archive_rec]


def _process_7z_path(path, url, parent, depth, ocr, archive_prefix=""):
    archive_rec = _base_record(url, parent=parent, archive_path=archive_prefix.rstrip("/"))
    archive_rec.update({"kind": "7z", "contentType": "7z"})
    try:
        import py7zr
    except Exception as e:
        archive_rec.update({"failed": True, "status": 422, "error": f"7z support unavailable (install py7zr): {str(e)[:200]}"})
        return [archive_rec]
    try:
        with py7zr.SevenZipFile(path, mode="r") as z:
            names = [n for n in z.getnames() if not n.endswith("/")]
            if len(names) > MAX_ARCHIVE_FILES:
                archive_rec.update({"failed": True, "status": 413, "error": f"archive file count {len(names)} exceeds cap {MAX_ARCHIVE_FILES}"})
                return [archive_rec]
            records = []
            child_names = []
            # py7zr extracts to a dict of streams when reset() is used.
            buf = {}
            z.reset()
            for n in names:
                bio = io.BytesIO()
                # Extract one member at a time via extractall into memory is
                # version-dependent; use the public read API when present.
                try:
                    data = z.read(n)[n].read()
                except Exception:
                    data = None
                if data is None:
                    rec = _base_record(f"{url}#/{archive_prefix}{n}", parent=url, archive_path=f"{archive_prefix}{n}")
                    rec.update({"failed": True, "status": 422, "error": "7z member read failed"})
                    records.append(rec)
                    continue
                safe, reason = validate_archive_member(n)
                archive_path = f"{archive_prefix}{n.lstrip('/')}"
                child_url = f"{url}#/{archive_path}"
                if not safe:
                    rec = _base_record(child_url, parent=url, archive_path=archive_path)
                    rec.update({"skipped": True, "skipReason": reason})
                    records.append(rec)
                    continue
                child_names.append(archive_path)
                records.extend(_archive_child_records(data, safe, child_url, url, depth, ocr, archive_prefix=archive_prefix))
            archive_rec["childCount"] = len(child_names)
            archive_rec["children"] = child_names[:200]
            return [_finish_record(archive_rec, "Archive contents:\n" + "\n".join(child_names), extractor="7z-index")] + records
    except Exception as e:
        archive_rec.update({"failed": True, "status": 422, "error": str(e)[:300]})
        return [archive_rec]


def process_archive_path(path, url, parent="", depth=0, ocr=True, archive_prefix=""):
    ext = crawl_mod.path_ext(url.split("#")[0])
    if ext == ".zip":
        return _process_zip_path(path, url, parent, depth, ocr, archive_prefix)
    if ext == ".rar":
        return _process_rar_path(path, url, parent, depth, ocr, archive_prefix)
    if ext == ".7z":
        return _process_7z_path(path, url, parent, depth, ocr, archive_prefix)
    rec = _base_record(url, parent=parent, archive_path=archive_prefix)
    rec.update({"failed": True, "status": 415, "error": f"unsupported archive type {ext or '(none)'}"})
    return [rec]


def fetch_file(url: str, parent: str = "", ocr: bool = True, depth: int = 0):
    """Download + extract one supported non-PDF file (or archive)."""
    ext = crawl_mod.path_ext(url)
    if ext in IMAGE_EXTS:
        max_bytes = MAX_IMAGE_BYTES
    elif ext in ARCHIVE_EXTS:
        max_bytes = MAX_ARCHIVE_BYTES
    else:
        max_bytes = MAX_FILE_BYTES
    dl = crawl_mod.download_stream(url, max_bytes, suffix=ext or ".bin")
    if dl.get("failed"):
        dl = dict(dl)
        dl["kind"] = ext[1:] if ext else "file"
        return [dl]
    path = dl["path"]
    file_hash = dl.get("hash", "")
    byte_count = dl.get("bytes", 0)
    try:
        if ext in ARCHIVE_EXTS:
            records = process_archive_path(path, url, parent=parent, depth=depth, ocr=ocr)
            for rec in records:
                if rec.get("url") == url:
                    rec["hash"] = rec.get("hash") or file_hash
                    rec["bytes"] = rec.get("bytes") or byte_count
            return records
        if ext == ".pdf":
            rec = crawl_mod.extract_pdf_path(path, url=url, parent=parent, ocr=ocr)
            rec["kind"] = "pdf"
            rec["contentType"] = "pdf"
            rec["hash"] = file_hash or rec.get("hash", "")
            return [rec]
        if ext in IMAGE_EXTS:
            return [image_record(url, parent, byte_count, file_hash, ocr=ocr, path=path)]
        if byte_count > MAX_OFFICE_BYTES:
            rec = _base_record(url, parent=parent)
            rec.update({"failed": True, "status": 413, "error": f"office/text file exceeds read cap ({MAX_OFFICE_BYTES} bytes)", "bytes": byte_count, "hash": file_hash})
            return [rec]
        with open(path, "rb") as f:
            data = f.read()
        rec = _base_record(url, parent=parent)
        try:
            extracted = extract_from_bytes(data, ext)
        except Exception as e:
            rec.update({"failed": True, "status": 422, "error": f"extraction failed: {str(e)[:300]}", "bytes": byte_count, "hash": file_hash or _sha256(data)})
            return [rec]
        if extracted.get("unsupported"):
            rec.update({"skipped": True, "skipReason": f"unsupported file type {ext or '(none)'}", "bytes": byte_count, "hash": file_hash or _sha256(data)})
            return [_finish_record(rec, "", byte_count=byte_count, file_hash=file_hash or _sha256(data))]
        return [_finish_record(rec, extracted.get("text", ""), tables=extracted.get("tables"), extractor=extracted.get("extractor", ""), byte_count=byte_count, file_hash=file_hash or _sha256(data))]
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


if __name__ == "__main__":
    import json

    if len(sys.argv) < 2:
        raise SystemExit("usage: python scraper/file_ingest.py URL [parent-url]")
    out = fetch_file(sys.argv[1], parent=sys.argv[2] if len(sys.argv) > 2 else "", ocr="--no-ocr" not in sys.argv)
    print(json.dumps(out, ensure_ascii=False, indent=1)[:20000])


