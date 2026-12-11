"""Safe ZIP, RAR, and nested archive extraction with path-traversal, bomb, and duplicate guards."""

import hashlib
import os
import shutil
import subprocess
import tempfile
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import List, Optional, Tuple

import rarfile

SUPPORTED_DOC_EXTS = {".pdf", ".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}
SUPPORTED_ARCHIVE_EXTS = {".zip", ".rar"}

# Configure rarfile to use whichever native tool is installed (Linux: unar/unrar/7z; Windows: tar/7z/unrar)
if shutil.which("unrar"):
    rarfile.UNRAR_TOOL = "unrar"
elif shutil.which("unar"):
    rarfile.UNAR_TOOL = "unar"
elif shutil.which("7z"):
    rarfile.UNAR_TOOL = "7z"
elif shutil.which("bsdtar"):
    rarfile.UNAR_TOOL = "bsdtar"


@dataclass
class ExtractedMember:
    member_path: str
    local_path: Path
    original_filename: str
    ext: str
    mime_type: str
    byte_size: int
    sha256: str
    is_duplicate: bool = False
    duplicate_of_member: Optional[str] = None


@dataclass
class ArchiveExtractionResult:
    status: str  # successful | partial | failed | password_protected | corrupt | empty
    files_found: int = 0
    pdfs_found: int = 0
    images_found: int = 0
    duplicates_found: int = 0
    nested_archives_found: int = 0
    errors: List[str] = field(default_factory=list)
    members: List[ExtractedMember] = field(default_factory=list)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def guess_mime(ext: str) -> str:
    return {
        ".pdf": "application/pdf",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".bmp": "image/bmp",
        ".tif": "image/tiff",
        ".tiff": "image/tiff",
    }.get(ext.lower(), "application/octet-stream")


def _safe_rel_path(raw_name: str) -> Optional[Path]:
    normalized = (raw_name or "").replace("\\", "/").strip()
    if not normalized or normalized.endswith("/"):
        return None
    posix = PurePosixPath(normalized)
    if posix.is_absolute() or ":" in posix.parts[0]:
        raise ValueError(f"Unsafe absolute archive member path rejected: {raw_name}")
    parts = [p for p in posix.parts if p not in ("", ".")]
    if not parts or any(p == ".." for p in parts):
        raise ValueError(f"Path traversal member rejected: {raw_name}")
    if "__MACOSX" in parts:
        return None
    return Path(*parts)


def _unique_dest(dest_root: Path, rel: Path) -> Path:
    candidate = (dest_root / rel).resolve()
    root_resolved = dest_root.resolve()
    if root_resolved != candidate and root_resolved not in candidate.parents:
        raise ValueError(f"Escaped extraction root: {rel}")
    candidate.parent.mkdir(parents=True, exist_ok=True)
    if not candidate.exists():
        return candidate
    stem, suffix = candidate.stem, candidate.suffix
    counter = 1
    while True:
        alt = candidate.with_name(f"{stem}__{counter}{suffix}")
        if not alt.exists():
            return alt
        counter += 1


def _extract_rar_via_windows_tar(archive_path: Path, out_dir: Path) -> bool:
    """Fallback on Windows where bsdtar (`tar.exe`) supports reading RAR archives natively via libarchive."""
    tar_exe = shutil.which("tar")
    if not tar_exe:
        return False
    res = subprocess.run(
        [tar_exe, "-xf", str(archive_path), "-C", str(out_dir)],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    return res.returncode == 0


def _collect_extracted_tree(
    src_root: Path,
    dest_root: Path,
    prefix: str,
    seen_hashes: dict,
    max_files: int,
    max_bytes: int,
    depth: int,
    max_depth: int,
    result: ArchiveExtractionResult,
    total_bytes: List[int],
) -> None:
    for p in sorted(src_root.rglob("*")):
        if p.is_symlink() or not p.is_file():
            continue
        rel = p.relative_to(src_root)
        member_rel = f"{prefix}/{rel.as_posix()}".strip("/")
        ext = p.suffix.lower()
        size = p.stat().st_size
        if ext in SUPPORTED_ARCHIVE_EXTS:
            result.nested_archives_found += 1
            if depth >= max_depth:
                result.errors.append(f"Max nesting depth reached for {member_rel}")
                continue
            _extract_single_archive(
                p, dest_root, member_rel, seen_hashes, max_files, max_bytes, depth + 1, max_depth, result, total_bytes
            )
            continue
        if ext not in SUPPORTED_DOC_EXTS:
            continue
        if result.files_found + 1 > max_files:
            raise ValueError(f"Archive exceeded max supported file limit ({max_files})")
        total_bytes[0] += size
        if total_bytes[0] > max_bytes:
            raise ValueError(f"Archive exceeded max uncompressed byte limit ({max_bytes} bytes)")

        dest_file = _unique_dest(dest_root, Path(member_rel))
        shutil.copy2(p, dest_file)
        file_hash = sha256_file(dest_file)
        dup_of = seen_hashes.get(file_hash)
        is_dup = dup_of is not None
        if not is_dup:
            seen_hashes[file_hash] = member_rel
        else:
            result.duplicates_found += 1

        result.files_found += 1
        if ext == ".pdf":
            result.pdfs_found += 1
        else:
            result.images_found += 1

        result.members.append(
            ExtractedMember(
                member_path=member_rel,
                local_path=dest_file,
                original_filename=p.name,
                ext=ext,
                mime_type=guess_mime(ext),
                byte_size=size,
                sha256=file_hash,
                is_duplicate=is_dup,
                duplicate_of_member=dup_of,
            )
        )


def _extract_single_archive(
    archive_path: Path,
    dest_root: Path,
    prefix: str,
    seen_hashes: dict,
    max_files: int,
    max_bytes: int,
    depth: int,
    max_depth: int,
    result: ArchiveExtractionResult,
    total_bytes: List[int],
) -> None:
    ext = archive_path.suffix.lower()
    if ext == ".zip":
        try:
            with zipfile.ZipFile(archive_path, "r") as zf:
                infos = zf.infolist()
                if not infos:
                    if depth == 0:
                        result.status = "empty"
                    return
                for info in infos:
                    if info.is_dir():
                        continue
                    # Reject symlinks stored inside zip external_attr
                    mode = (info.external_attr >> 16) & 0o170000
                    if mode == 0o120000:
                        result.errors.append(f"Symlink skipped: {info.filename}")
                        continue
                    try:
                        rel = _safe_rel_path(info.filename)
                    except ValueError as exc:
                        result.errors.append(str(exc))
                        continue
                    if rel is None:
                        continue
                    if info.flag_bits & 0x1:
                        result.errors.append(f"Password-protected entry: {info.filename}")
                        if depth == 0:
                            result.status = "password_protected"
                        continue
                    if info.compress_size > 0 and info.file_size / max(1, info.compress_size) > 200 and info.file_size > 20 * 1024 * 1024:
                        raise ValueError(f"Suspicious compression ratio on {info.filename}")
                    total_bytes[0] += info.file_size
                    if total_bytes[0] > max_bytes:
                        raise ValueError(f"Archive exceeded max uncompressed byte limit ({max_bytes} bytes)")

                    member_rel = f"{prefix}/{rel.as_posix()}".strip("/")
                    m_ext = rel.suffix.lower()
                    if m_ext in SUPPORTED_ARCHIVE_EXTS:
                        result.nested_archives_found += 1
                        if depth >= max_depth:
                            result.errors.append(f"Max nesting depth reached for {member_rel}")
                            continue
                        with tempfile.TemporaryDirectory() as tmpd:
                            nested_path = Path(tmpd) / rel.name
                            with zf.open(info, "r") as src, open(nested_path, "wb") as out:
                                shutil.copyfileobj(src, out)
                            _extract_single_archive(
                                nested_path, dest_root, member_rel, seen_hashes, max_files, max_bytes, depth + 1, max_depth, result, total_bytes
                            )
                        continue

                    if m_ext not in SUPPORTED_DOC_EXTS:
                        continue
                    if result.files_found + 1 > max_files:
                        raise ValueError(f"Archive exceeded max supported file limit ({max_files})")

                    dest_file = _unique_dest(dest_root, Path(member_rel))
                    with zf.open(info, "r") as src, open(dest_file, "wb") as out:
                        shutil.copyfileobj(src, out)
                    size = dest_file.stat().st_size
                    file_hash = sha256_file(dest_file)
                    dup_of = seen_hashes.get(file_hash)
                    is_dup = dup_of is not None
                    if not is_dup:
                        seen_hashes[file_hash] = member_rel
                    else:
                        result.duplicates_found += 1

                    result.files_found += 1
                    if m_ext == ".pdf":
                        result.pdfs_found += 1
                    else:
                        result.images_found += 1

                    result.members.append(
                        ExtractedMember(
                            member_path=member_rel,
                            local_path=dest_file,
                            original_filename=rel.name,
                            ext=m_ext,
                            mime_type=guess_mime(m_ext),
                            byte_size=size,
                            sha256=file_hash,
                            is_duplicate=is_dup,
                            duplicate_of_member=dup_of,
                        )
                    )
        except zipfile.BadZipFile as exc:
            result.errors.append(f"Corrupt ZIP {archive_path.name}: {exc}")
            if depth == 0:
                result.status = "corrupt"
            return
        except RuntimeError as exc:
            msg = str(exc).lower()
            result.errors.append(f"ZIP error {archive_path.name}: {exc}")
            if depth == 0:
                result.status = "password_protected" if "encrypted" in msg or "password" in msg else "failed"
            return

    elif ext == ".rar":
        with tempfile.TemporaryDirectory() as tmpd:
            tmp_path = Path(tmpd)
            extracted_ok = False
            try:
                with rarfile.RarFile(archive_path) as rf:
                    if rf.needs_password():
                        result.errors.append(f"Password-protected RAR: {archive_path.name}")
                        if depth == 0:
                            result.status = "password_protected"
                        return
                    infos = rf.infolist()
                    if not infos:
                        if depth == 0:
                            result.status = "empty"
                        return
                    for info in infos:
                        if info.isdir():
                            continue
                        _safe_rel_path(info.filename)
                        if info.file_size + total_bytes[0] > max_bytes:
                            raise ValueError(f"RAR exceeded max uncompressed byte limit ({max_bytes} bytes)")
                    rf.extractall(tmp_path)
                    extracted_ok = True
            except (rarfile.RarCannotExec, rarfile.Error, OSError) as exc:
                msg = str(exc).lower()
                if "password" in msg:
                    result.errors.append(f"Password-protected RAR {archive_path.name}: {exc}")
                    if depth == 0:
                        result.status = "password_protected"
                    return
                if _extract_rar_via_windows_tar(archive_path, tmp_path):
                    extracted_ok = True
                else:
                    result.errors.append(f"RAR extraction failed for {archive_path.name}: {exc}")
                    if depth == 0:
                        result.status = "corrupt" if "bad" in msg or "corrupt" in msg else "failed"
                    return
            if extracted_ok:
                # Re-validate extracted paths inside tmp_path before ingesting
                for child in tmp_path.rglob("*"):
                    if child.is_symlink():
                        child.unlink(missing_ok=True)
                _collect_extracted_tree(
                    tmp_path, dest_root, prefix, seen_hashes, max_files, max_bytes, depth, max_depth, result, total_bytes
                )


def extract_archive_safely(
    archive_path: Path,
    dest_root: Path,
    max_files: Optional[int] = None,
    max_extracted_mb: Optional[int] = None,
    max_depth: int = 3,
) -> ArchiveExtractionResult:
    """Safely extract a ZIP/RAR archive (plus nested archives) into dest_root without overwriting existing files."""
    max_files = max_files or int(os.getenv("WORKER_MAX_ARCHIVE_FILES", "500"))
    max_bytes = (max_extracted_mb or int(os.getenv("WORKER_MAX_EXTRACTED_MB", "300"))) * 1024 * 1024

    dest_root.mkdir(parents=True, exist_ok=True)
    result = ArchiveExtractionResult(status="successful")
    seen_hashes: dict = {}
    total_bytes = [0]

    try:
        _extract_single_archive(
            archive_path=archive_path,
            dest_root=dest_root,
            prefix="",
            seen_hashes=seen_hashes,
            max_files=max_files,
            max_bytes=max_bytes,
            depth=0,
            max_depth=max_depth,
            result=result,
            total_bytes=total_bytes,
        )
    except ValueError as exc:
        result.errors.append(str(exc))
        result.status = "failed"
        return result

    if result.status in ("password_protected", "corrupt", "empty", "failed"):
        return result
    if result.files_found == 0 and result.nested_archives_found == 0:
        result.status = "empty" if not result.errors else "failed"
    elif result.errors:
        result.status = "partial"
    else:
        result.status = "successful"
    return result
