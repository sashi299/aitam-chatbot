"""Unit & integration tests for safe archive extraction, PDF/image rendering, and conservative classification."""

import io
import zipfile
from pathlib import Path

import pymupdf as fitz
from PIL import Image

from worker.archive_utils import extract_archive_safely
from worker.classifier import classify_document
from worker.pdf_ocr import process_image_file, process_pdf_file, slice_pdf_bytes, split_pdf_paper_ranges


def _make_sample_pdf(path: Path, pages_text: list[str]) -> Path:
    doc = fitz.open()
    for txt in pages_text:
        page = doc.new_page()
        page.insert_text((50, 72), txt, fontsize=12)
    doc.save(str(path))
    doc.close()
    return path


def _make_sample_png(path: Path, size=(600, 800), color=(240, 244, 248)) -> Path:
    img = Image.new("RGB", size, color=color)
    img.save(str(path), format="PNG")
    return path


def test_zip_nested_duplicates_and_path_traversal(tmp_path: Path):
    src_dir = tmp_path / "src"
    src_dir.mkdir()
    pdf1 = _make_sample_pdf(src_dir / "dbms.pdf", [
        "ADITYA INSTITUTE OF TECHNOLOGY AND MANAGEMENT\nB.Tech II Year I Semester (AR23) Regular Examinations\nCSE (Data Science)\nSubject Code: 23CDT201\nSubject Name: Database Management Systems\nDate: 14-11-2024",
        "Page 2 questions\n1. Explain B+ Trees (10M)",
    ])
    png1 = _make_sample_png(src_dir / "scan.png")

    nested_zip = src_dir / "inner.zip"
    with zipfile.ZipFile(nested_zip, "w") as nz:
        nz.write(pdf1, arcname="nested_dbms.pdf")

    outer_zip = tmp_path / "outer.zip"
    with zipfile.ZipFile(outer_zip, "w") as oz:
        oz.write(pdf1, arcname="folder/dbms.pdf")
        oz.write(png1, arcname="folder/scan.png")
        oz.write(nested_zip, arcname="folder/inner.zip")
        oz.writestr("../../evil.pdf", b"%PDF-1.4 fake traversal")

    out_dir = tmp_path / "out"
    res = extract_archive_safely(outer_zip, out_dir)
    assert res.status in ("partial", "successful")
    assert res.files_found == 3
    assert res.pdfs_found == 2
    assert res.images_found == 1
    assert res.duplicates_found == 1  # nested_dbms.pdf matches folder/dbms.pdf SHA-256
    assert any("Path traversal" in e for e in res.errors)
    assert not (tmp_path / "evil.pdf").exists()


def test_corrupt_and_empty_zip(tmp_path: Path):
    bad = tmp_path / "corrupt.zip"
    bad.write_bytes(b"not a real zip archive")
    res_bad = extract_archive_safely(bad, tmp_path / "out1")
    assert res_bad.status == "corrupt"

    empty = tmp_path / "empty.zip"
    with zipfile.ZipFile(empty, "w"):
        pass
    res_empty = extract_archive_safely(empty, tmp_path / "out2")
    assert res_empty.status == "empty"


def test_pdf_and_image_rendering(tmp_path: Path):
    pdf = _make_sample_pdf(tmp_path / "multi.pdf", [
        "II B.Tech I Sem AR23 CSE Data Science DBMS 23CDT201 Regular Exam Dec 2024 Max Marks 70 " * 3,
        "Part B Answer All Questions Unit I Unit II " * 4,
    ])
    media = process_pdf_file(pdf, enable_vision_ocr=False)
    assert media.page_count == 2
    assert len(media.pages) == 2
    assert media.pages[0].png_bytes.startswith(b"\x89PNG")
    assert media.pages[0].thumb_bytes.startswith(b"\xff\xd8")
    assert media.pages[0].width > 0 and media.pages[0].height > 0

    jpg = tmp_path / "photo.jpg"
    Image.new("RGB", (900, 1200), (255, 255, 255)).save(str(jpg), format="JPEG")
    img_media = process_image_file(jpg, enable_vision_ocr=False)
    assert img_media.page_count == 1
    assert img_media.pages[0].png_bytes.startswith(b"\x89PNG")
    assert img_media.pages[0].thumb_bytes.startswith(b"\xff\xd8")


def test_classifier_conservative_and_conflict_detection():
    # CSD II-I AR23 DBMS
    c1 = classify_document(
        ocr_text="ADITYA INSTITUTE OF TECHNOLOGY AND MANAGEMENT\nB.Tech II Year I Semester Regular Examinations (AR23)\nBranch: CSE (Data Science)\nSubject Code: 23CDT201\nSubject Name: Database Management Systems\nDate: 18-12-2024",
        original_filename="qp_abc.pdf",
        source_url="https://exams.adityatekkali.edu.in/uploads/qp_uploads/qp_abc.zip",
        source_hint="AR23 2-1 B.Tech Regular Dec-2024 All",
        ocr_confidence=0.95,
    )
    assert c1.programme == "B.Tech"
    assert c1.branch == "CSD"
    assert c1.regulation == "AR23"
    assert c1.student_year == "II"
    assert c1.semester == "I"
    assert c1.academic_year == "2024-25"
    assert c1.subject_code == "23CDT201"
    assert c1.status == "classified"

    # Never assume unclear year/branch/regulation when missing
    c2 = classify_document(
        ocr_text="Part A 1. Define normalization.",
        original_filename="2021_cse_paper.pdf",
        source_url="https://exams.adityatekkali.edu.in/x.zip",
        ocr_confidence=0.35,
    )
    assert c2.academic_year == "unknown"
    assert c2.regulation == "unknown"
    assert c2.branch == "unknown"
    assert c2.status in ("unclassified", "needs_review")

    # Conflicting regulation / branch flagged instead of guessed
    c3 = classify_document(
        ocr_text="B.Tech ECE AR20 III Year II Semester",
        original_filename="doc.pdf",
        source_url="https://exams.adityatekkali.edu.in/x.zip",
        source_hint="AR23 CSE",
        ocr_confidence=0.9,
    )
    assert c3.status == "conflicting"
    assert c3.conflict_notes


def test_multi_paper_pdf_split_and_slice(tmp_path: Path):
    pdf = _make_sample_pdf(tmp_path / "compiled.pdf", [
        "AR24 CODE: 24MCA2001 SET-1 ADITYA INSTITUTE OF TECHNOLOGY AND MANAGEMENT, TEKKALI (AUTONOMOUS) I MCA II Semester Regular Examinations, July, 2026 Database Management Systems (MCA)",
        "AR24 CODE: 24MCA2002 SET-1 ADITYA INSTITUTE OF TECHNOLOGY AND MANAGEMENT, TEKKALI (AUTONOMOUS) I MCA II Semester Regular Examinations, July, 2026 Computer Networks (MCA)",
        "UNIT-III 5. Explain routing algorithms. (14M)",
    ])
    media = process_pdf_file(pdf, enable_vision_ocr=False)
    ranges = split_pdf_paper_ranges(media.pages)
    assert ranges == [(0, 0, False), (1, 2, False)]
    sliced = slice_pdf_bytes(pdf, 1, 2)
    with fitz.open(stream=sliced, filetype="pdf") as d:
        assert len(d) == 2


def test_worker_cli_subcommands():
    from worker.worker import build_parser

    parser = build_parser()
    for argv in (
        ["discover", "--no-probe"],
        ["process-one", "--archive-id", "1"],
        ["process-all", "--limit", "5", "--max-minutes", "10"],
        ["retry-failed", "--include-dead-letter"],
        ["reprocess", "--doc-id", "7", "--doc-id", "8"],
        ["status"],
        ["serve"],
    ):
        args = parser.parse_args(argv)
        assert args.command == argv[0]
