"""Automatic PDF -> Markdown pipeline with SHA-256 dataset deduplication.

Checks whether an uploaded/local PDF already has a validated Markdown deliverable
in dataset_files/ (matched strictly by SHA-256 byte hash, optionally scoped to
company_id). If found, reuses it immediately without invoking MinerU; otherwise
immutably archives the original PDF with its hash suffix, runs classification,
chunked MinerU parsing, auditing, and automatic table/text repair or OCR cleanup
inside an isolated staging directory before atomically publishing the result.
"""

from __future__ import annotations

import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from typing import Callable, Iterator

if os.name == "nt":
    import msvcrt
else:
    import fcntl

from pypdf import PdfReader

PROJECT_ROOT = Path(__file__).resolve().parent
RUNTIME_ROOT = PROJECT_ROOT.parent
DEFAULT_DATASET_ROOT = RUNTIME_ROOT / "dataset_files"
FINAL_MD_PRIORITY = ("combined_ocr_cleaned.md", "combined_repaired.md", "combined.md")
DEFAULT_PARSE_TIMEOUT_SECONDS = 1800
DEFAULT_STEP_TIMEOUT_SECONDS = 300
FULL_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import parse_pdfs_mineru as ppm
import repair_mineru_output as rmo


@dataclass(frozen=True)
class DatasetEntry:
    sha256: str
    company_id: str
    source_pdf_name: str
    parsed_dir_rel: str
    markdown_rel_path: str
    markdown_name: str
    pages: int
    tier: str
    ocr_mode: str


_INDEX_CACHE_LOCK = threading.Lock()
_INDEX_CACHE: dict[Path, tuple[str, list[DatasetEntry]]] = {}
_PDF_HASH_CACHE_LOCK = threading.Lock()
_PDF_HASH_CACHE: dict[tuple[Path, int, int], str] = {}


def invalidate_index_cache(dataset_root: Path | None = None) -> None:
    with _INDEX_CACHE_LOCK:
        if dataset_root is None:
            _INDEX_CACHE.clear()
        else:
            _INDEX_CACHE.pop(dataset_root.resolve(), None)


@contextmanager
def _file_lock(lock_path: Path, *, timeout_seconds: float = 60.0) -> Iterator[None]:
    """Cross-process exclusive file lock (msvcrt on Windows, flock on POSIX)."""
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
    acquired = False
    try:
        if os.name == "nt":
            if os.fstat(fd).st_size == 0:
                os.write(fd, b"0")
            deadline = time.monotonic() + timeout_seconds
            while True:
                try:
                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                    acquired = True
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError(f"Timed out acquiring lock {lock_path}")
                    time.sleep(0.05)
        else:
            deadline = time.monotonic() + timeout_seconds
            while True:
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    acquired = True
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError(f"Timed out acquiring lock {lock_path}")
                    time.sleep(0.05)
        yield
    finally:
        if acquired:
            try:
                if os.name == "nt":
                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(fd, fcntl.LOCK_UN)
            except OSError:
                pass
        os.close(fd)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _sha256_file_cached(path: Path) -> str:
    resolved = path.resolve()
    st = resolved.stat()
    key = (resolved, st.st_size, st.st_mtime_ns)
    with _PDF_HASH_CACHE_LOCK:
        cached = _PDF_HASH_CACHE.get(key)
    if cached is not None:
        return cached
    digest = sha256_file(resolved)
    with _PDF_HASH_CACHE_LOCK:
        if len(_PDF_HASH_CACHE) > 2048:
            _PDF_HASH_CACHE.clear()
        _PDF_HASH_CACHE[key] = digest
    return digest


def select_final_markdown(parsed_dir: Path) -> Path | None:
    for name in FINAL_MD_PRIORITY:
        candidate = parsed_dir / name
        if candidate.is_file():
            return candidate
    return None


def _compute_dataset_signature(dataset_root: Path) -> str:
    """Compute a deterministic signature covering original PDFs, chunk parse_record.json,
    manifests, audit/repair/OCR reports, and final Markdown deliverables."""
    hasher = hashlib.sha256()
    for sub in ("Enterprise_Dataset", "Uploaded_Documents"):
        base = dataset_root / "data" / sub
        if not base.is_dir():
            continue
        for group_dir in sorted(p for p in base.iterdir() if p.is_dir()):
            orig_dir = group_dir / "original"
            if orig_dir.is_dir():
                for pdf_file in sorted(p for p in orig_dir.iterdir() if p.is_file() and p.suffix.lower() == ".pdf"):
                    try:
                        st = pdf_file.stat()
                        hasher.update(f"O:{sub}/{group_dir.name}/{pdf_file.name}:{st.st_size}:{st.st_mtime_ns}\n".encode("utf-8"))
                    except OSError:
                        pass
            parsed_root = group_dir / "parsed_chunked"
            if not parsed_root.is_dir():
                continue
            for pd in sorted(p for p in parsed_root.iterdir() if p.is_dir() and not p.name.startswith(".staging_")):
                try:
                    hasher.update(f"D:{sub}/{group_dir.name}/{pd.name}:{pd.stat().st_mtime_ns}\n".encode("utf-8"))
                except OSError:
                    pass
                for fname in (
                    "merge_manifest.json",
                    "audit_report.json",
                    "table_repair_report.json",
                    "ocr_repetition_cleanup_report.json",
                    "ocr_proofread_summary.md",
                    *FINAL_MD_PRIORITY,
                ):
                    fp = pd / fname
                    if fp.is_file():
                        try:
                            st = fp.stat()
                            hasher.update(f"F:{pd.name}/{fname}:{st.st_size}:{st.st_mtime_ns}\n".encode("utf-8"))
                        except OSError:
                            pass
                chunks_dir = pd / "chunks"
                if chunks_dir.is_dir():
                    for ch in sorted(p for p in chunks_dir.iterdir() if p.is_dir()):
                        rec = ch / "parse_record.json"
                        if rec.is_file():
                            try:
                                st = rec.stat()
                                hasher.update(f"C:{pd.name}/{ch.name}:{st.st_size}:{st.st_mtime_ns}\n".encode("utf-8"))
                            except OSError:
                                pass
    return hasher.hexdigest()


def _resolve_archived_source_pdf(parsed_dir: Path, manifest: dict) -> Path | None:
    """Resolve the archived original PDF inside the same company/upload group directory."""
    raw_source = str(manifest.get("source_pdf", "")).strip()
    if not raw_source:
        return None
    group_root = parsed_dir.parent.parent.resolve()
    candidates = [
        (parsed_dir / raw_source).resolve(),
        (group_root / "original" / Path(raw_source).name).resolve(),
    ]
    for candidate in candidates:
        if candidate.is_file() and candidate.is_relative_to(group_root):
            return candidate
    return None


def _extract_verified_chunk_sha256(parsed_dir: Path, manifest: dict) -> str | None:
    """Verify every chunk's parse_record.json shares the exact same full 64-char SHA-256
    AND verify the archived source PDF on disk matches that exact SHA-256 byte-for-byte."""
    chunks = manifest.get("chunks")
    if not isinstance(chunks, list) or not chunks:
        return None
    seen_hashes: set[str] = set()
    for item in chunks:
        folder = item.get("folder")
        if not folder:
            return None
        rec_path = parsed_dir / folder / "parse_record.json"
        if not rec_path.is_file():
            return None
        try:
            rec = json.loads(rec_path.read_text(encoding="utf-8"))
        except Exception:
            return None
        digest = str(rec.get("source_sha256", "")).strip().lower()
        if not FULL_SHA256_RE.fullmatch(digest):
            return None
        seen_hashes.add(digest)
    if len(seen_hashes) != 1:
        return None
    chunk_digest = next(iter(seen_hashes))

    archived_pdf = _resolve_archived_source_pdf(parsed_dir, manifest)
    if archived_pdf is None:
        return None
    try:
        actual_digest = _sha256_file_cached(archived_pdf)
    except OSError:
        return None
    if actual_digest != chunk_digest:
        return None
    return chunk_digest


def _collect_deliverable_review_reasons(parsed_dir: Path, final_md: Path) -> list[str]:
    """Single source of truth for deliverable QA across all final Markdown types."""
    reasons: list[str] = []
    audit_path = parsed_dir / "audit_report.json"
    if not audit_path.is_file():
        return ["missing_audit_report"]
    try:
        audit = json.loads(audit_path.read_text(encoding="utf-8"))
    except Exception:
        return ["invalid_audit_report"]

    if audit.get("structural_errors"):
        reasons.append(f"structural_errors={audit['structural_errors']}")
    if audit.get("broken_image_links"):
        reasons.append(f"broken_image_links={audit['broken_image_links']}")
    if audit.get("audited_markdown") and audit.get("audited_markdown") != final_md.name:
        reasons.append(f"audited_markdown_mismatch={audit.get('audited_markdown')}!={final_md.name}")

    confirmed_issues = sorted({int(p) for p in (audit.get("confirmed_content_issue_pages") or [])})

    if final_md.name == "combined.md":
        if confirmed_issues:
            reasons.append(f"unrepaired_content_issue_pages={confirmed_issues}")
    elif final_md.name == "combined_repaired.md":
        repair_path = parsed_dir / "table_repair_report.json"
        if not repair_path.is_file():
            reasons.append("missing_table_repair_report")
        else:
            try:
                rep = json.loads(repair_path.read_text(encoding="utf-8"))
            except Exception:
                reasons.append("invalid_table_repair_report")
            else:
                if rep.get("status") != "pass":
                    reasons.append(f"table_repair_status={rep.get('status')}")
                if rep.get("pages_with_remaining_number_gaps"):
                    reasons.append(f"remaining_number_gaps={rep.get('pages_with_remaining_number_gaps')}")
                cleanly_repaired = {
                    int(pg["physical_page"])
                    for pg in (rep.get("repaired_pages") or [])
                    if isinstance(pg, dict)
                    and "physical_page" in pg
                    and not pg.get("missing_numbers_after_repair")
                }
                uncovered = sorted(set(confirmed_issues) - cleanly_repaired)
                if uncovered:
                    reasons.append(f"uncovered_content_issue_pages={uncovered}")
    elif final_md.name == "combined_ocr_cleaned.md":
        ocr_path = parsed_dir / "ocr_repetition_cleanup_report.json"
        if not ocr_path.is_file():
            reasons.append("missing_ocr_cleanup_report")
        else:
            try:
                ocr_rep = json.loads(ocr_path.read_text(encoding="utf-8"))
            except Exception:
                reasons.append("invalid_ocr_cleanup_report")
            else:
                if ocr_rep.get("status") != "pass":
                    reasons.append(f"ocr_cleanup_status={ocr_rep.get('status')}")
        if confirmed_issues and not (parsed_dir / "ocr_proofread_summary.md").is_file():
            reasons.append(f"ocr_pages_require_visual_proofread={confirmed_issues}")
    else:
        reasons.append(f"unsupported_final_markdown={final_md.name}")

    return reasons


def _is_validated_deliverable(parsed_dir: Path, final_md: Path) -> bool:
    """Only allow deliverables with zero remaining QA / review reasons into cache index."""
    return len(_collect_deliverable_review_reasons(parsed_dir, final_md)) == 0


def build_dataset_index(
    dataset_root: Path = DEFAULT_DATASET_ROOT, *, use_cache: bool = True
) -> list[DatasetEntry]:
    """Scan Enterprise_Dataset and Uploaded_Documents for fully validated PDF -> MD entries."""
    root = dataset_root.resolve()
    sig = _compute_dataset_signature(root) if use_cache else None
    if use_cache and sig is not None:
        with _INDEX_CACHE_LOCK:
            cached = _INDEX_CACHE.get(root)
            if cached is not None and cached[0] == sig:
                return list(cached[1])

    entries: list[DatasetEntry] = []
    search_roots = [
        root / "data" / "Enterprise_Dataset",
        root / "data" / "Uploaded_Documents",
    ]
    for base in search_roots:
        if not base.is_dir():
            continue
        for group_dir in sorted(p for p in base.iterdir() if p.is_dir()):
            parsed_root = group_dir / "parsed_chunked"
            if not parsed_root.is_dir():
                continue
            for pd in sorted(p for p in parsed_root.iterdir() if p.is_dir() and not p.name.startswith(".staging_")):
                final_md = select_final_markdown(pd)
                manifest_path = pd / "merge_manifest.json"
                if final_md is None or not manifest_path.is_file():
                    continue
                if not _is_validated_deliverable(pd, final_md):
                    continue
                try:
                    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                except Exception:
                    continue
                digest = _extract_verified_chunk_sha256(pd, manifest)
                if not digest:
                    continue
                source_name = Path(str(manifest.get("source_pdf", ""))).name
                entries.append(
                    DatasetEntry(
                        sha256=digest,
                        company_id=group_dir.name,
                        source_pdf_name=source_name or pd.name,
                        parsed_dir_rel=pd.relative_to(root).as_posix(),
                        markdown_rel_path=final_md.relative_to(root).as_posix(),
                        markdown_name=final_md.name,
                        pages=int(manifest.get("total_pages", 0)),
                        tier=str(manifest.get("tier", "")),
                        ocr_mode=str(manifest.get("ocr_mode", "")),
                    )
                )

    if use_cache and sig is not None:
        with _INDEX_CACHE_LOCK:
            _INDEX_CACHE[root] = (sig, list(entries))
    return entries


def find_existing_by_sha256(
    sha256_hex: str,
    dataset_root: Path = DEFAULT_DATASET_ROOT,
    *,
    company_id: str | None = None,
) -> DatasetEntry | None:
    target = sha256_hex.lower().strip()
    scoped_company = company_id.strip() if company_id else None
    for entry in build_dataset_index(dataset_root):
        if entry.sha256 != target:
            continue
        if scoped_company is not None and entry.company_id != scoped_company:
            continue
        md_file = dataset_root.resolve() / entry.markdown_rel_path
        if md_file.is_file():
            return entry
    return None


def sanitize_stem(filename: str, *, max_len: int = 40) -> str:
    stem = Path(filename).stem
    stem = re.sub(r"\s+", "", stem)
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", stem)
    stem = stem.strip("._")
    return stem[:max_len] or "uploaded_document"


def archive_pdf_immutably(
    source_pdf: Path, original_dir: Path, safe_stem: str, sha256_hex: str
) -> Path:
    """Archive a PDF using a full 64-char SHA-256 content-bound filename under a
    cross-process file lock and unique temp file; never overwrite a different PDF."""
    digest = sha256_hex.strip().lower()
    if not FULL_SHA256_RE.fullmatch(digest):
        raise ValueError(f"Expected full 64-char SHA-256 hex digest, got: {sha256_hex!r}")
    original_dir.mkdir(parents=True, exist_ok=True)
    target = original_dir / f"{safe_stem}_{digest}.pdf"
    lock_path = original_dir / f".{target.name}.lock"

    with _file_lock(lock_path):
        if target.exists():
            existing_hash = sha256_file(target)
            if existing_hash != digest:
                raise FileExistsError(
                    f"Immutable archive conflict at {target.name}: existing hash {existing_hash} != {digest}"
                )
            return target

        tmp_fd, tmp_name = tempfile.mkstemp(
            prefix=f".{target.name}.",
            suffix=".tmp",
            dir=original_dir,
        )
        os.close(tmp_fd)
        tmp_path = Path(tmp_name)
        try:
            shutil.copy2(source_pdf, tmp_path)
            if sha256_file(tmp_path) != digest:
                raise ValueError(f"Source PDF hash changed during archiving for {source_pdf.name}")
            os.replace(tmp_path, target)
        finally:
            tmp_path.unlink(missing_ok=True)
        return target


def classify_pdf(pdf_path: Path) -> dict:
    reader = PdfReader(pdf_path)
    counts = [len("".join((page.extract_text() or "").split())) for page in reader.pages]
    if not counts:
        raise ValueError("PDF contains 0 pages")
    low = [idx + 1 for idx, cnt in enumerate(counts) if cnt < 80]
    ratio = 1.0 - len(low) / len(counts)
    if ratio >= 0.9:
        return {
            "classification": "mostly_native_text",
            "pages": len(counts),
            "native_text_page_ratio": round(ratio, 4),
            "tier": "flash",
            "ocr_mode": "txt",
            "use_directml": False,
        }
    if ratio >= 0.5:
        return {
            "classification": "mixed",
            "pages": len(counts),
            "native_text_page_ratio": round(ratio, 4),
            "tier": "standard",
            "ocr_mode": "auto",
            "use_directml": True,
        }
    return {
        "classification": "mostly_scanned",
        "pages": len(counts),
        "native_text_page_ratio": round(ratio, 4),
        "tier": "standard",
        "ocr_mode": "ocr",
        "use_directml": True,
    }


def _runtime_executables(use_directml: bool) -> tuple[Path, Path, dict[str, str]]:
    env_name = (
        ".venv_mineru_dml"
        if (use_directml and (RUNTIME_ROOT / ".venv_mineru_dml" / "Scripts" / "mineru-kit.exe").is_file())
        else ".venv_mineru"
    )
    venv_scripts = RUNTIME_ROOT / env_name / "Scripts"
    py_exe = venv_scripts / "python.exe"
    mineru_exe = venv_scripts / "mineru-kit.exe"
    if not py_exe.is_file():
        py_exe = Path(sys.executable)
    if not mineru_exe.is_file():
        found = shutil.which("mineru-kit")
        if not found:
            raise RuntimeError(f"MinerU executable not found in {venv_scripts}. Run setup_env.ps1 first.")
        mineru_exe = Path(found)

    env = os.environ.copy()
    env["USERPROFILE"] = str(RUNTIME_ROOT)
    env["MINERU_HOME"] = str(RUNTIME_ROOT / ".mineru_home")
    env["HF_HOME"] = str(RUNTIME_ROOT / ".mineru_models")
    env["MODELSCOPE_CACHE"] = str(RUNTIME_ROOT / ".modelscope_cache")
    if use_directml and env_name == ".venv_mineru_dml":
        env["MINERU_MODEL_ONNX_DEVICE"] = "gpu"
    return py_exe, mineru_exe, env


def auto_repair_native_pages(pdf_path: Path, output_dir: Path, flagged_pages: list[int]) -> dict:
    """Automatically choose vector table reconstruction (tol=6 -> tol=3) or text fallback per flagged page."""
    pdf_text = PdfReader(pdf_path)
    pdf_visual = rmo.fitz.open(pdf_path)
    table_pages: set[int] = set()
    tight_pages: set[int] = set()
    source_text_pages: set[int] = set()
    try:
        for p in flagged_pages:
            raw_text = pdf_text.pages[p - 1].extract_text() or ""

            md6, t6 = rmo.reconstruct_table_page(pdf_visual[p - 1], tight=False)
            miss6 = rmo.find_missing_numbers_sign_aware(raw_text, md6)
            if t6 and not miss6:
                table_pages.add(p)
                continue

            md3, t3 = rmo.reconstruct_table_page(pdf_visual[p - 1], tight=True)
            miss3 = rmo.find_missing_numbers_sign_aware(raw_text, md3)
            if t3 and not miss3:
                table_pages.add(p)
                tight_pages.add(p)
                continue

            source_text_pages.add(p)
    finally:
        pdf_visual.close()

    report, _ = rmo.repair_document(
        pdf_path,
        output_dir,
        table_pages=table_pages,
        source_text_pages=source_text_pages,
        tight_table_pages=tight_pages,
    )
    return report


def _run_subprocess(cmd: list[str], *, env: dict[str, str], timeout: int, stage_label: str) -> subprocess.CompletedProcess[str]:
    try:
        return ppm.run_subprocess_with_tree_kill(
            cmd,
            env=env,
            timeout=timeout if timeout > 0 else None,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
    except subprocess.TimeoutExpired as exc:
        raise TimeoutError(f"{stage_label} timed out after {timeout}s") from exc


def convert_or_reuse_pdf(
    pdf_path: Path,
    dataset_root: Path = DEFAULT_DATASET_ROOT,
    *,
    original_filename: str | None = None,
    company_id: str | None = None,
    chunk_size: int = 50,
    parse_timeout: int = DEFAULT_PARSE_TIMEOUT_SECONDS,
    step_timeout: int = DEFAULT_STEP_TIMEOUT_SECONDS,
    progress_cb: Callable[[str, str], None] | None = None,
) -> dict:
    """Reuse existing validated dataset Markdown by SHA-256 or automatically convert and atomically publish a new PDF."""
    def emit(stage: str, msg: str) -> None:
        if progress_cb:
            progress_cb(stage, msg)

    dataset_root = dataset_root.resolve()
    pdf_path = pdf_path.resolve()
    if not pdf_path.is_file():
        raise FileNotFoundError(f"PDF not found: {pdf_path}")
    with pdf_path.open("rb") as f:
        header = f.read(5)
    if header != b"%PDF-":
        raise ValueError("Uploaded file is not a valid PDF (missing %PDF- header)")

    validated_company: str | None = None
    if company_id is not None and company_id.strip():
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", company_id.strip()):
            raise ValueError(f"Invalid company_id: {company_id!r}")
        validated_company = company_id.strip()

    emit("hashing", "正在计算文件 SHA-256 并检索已有数据集...")
    digest = sha256_file(pdf_path)
    existing = find_existing_by_sha256(digest, dataset_root, company_id=validated_company)
    if existing is not None:
        md_file = dataset_root / existing.markdown_rel_path
        emit("reused", f"命中已有数据集（{existing.company_id}），直接复用 {existing.markdown_name}")
        return {
            "status": "reused",
            "cache_hit": True,
            "sha256": existing.sha256,
            "company_id": existing.company_id,
            "source_pdf_name": existing.source_pdf_name,
            "markdown_name": existing.markdown_name,
            "markdown_rel_path": existing.markdown_rel_path,
            "parsed_dir_rel": existing.parsed_dir_rel,
            "pages": existing.pages,
            "tier": existing.tier,
            "ocr_mode": existing.ocr_mode,
            "markdown": md_file.read_text(encoding="utf-8"),
            "message": f"数据集已存在相同 PDF（{existing.company_id} / {existing.source_pdf_name}），直接复用已有 Markdown，未重复解析。",
        }

    # Not in dataset -> immutably archive original PDF with hash suffix and parse inside staging dir
    emit("classifying", "数据集未命中，正在检测 PDF 文字层与页数...")
    info = classify_pdf(pdf_path)
    display_name = original_filename or pdf_path.name
    safe_stem = sanitize_stem(display_name)
    if validated_company:
        group_dir = dataset_root / "data" / "Enterprise_Dataset" / validated_company
        group_label = validated_company
    else:
        group_label = f"{safe_stem}_{digest}"
        group_dir = dataset_root / "data" / "Uploaded_Documents" / group_label

    archived_pdf = archive_pdf_immutably(pdf_path, group_dir / "original", safe_stem, digest)

    dir_suffix = f"{info['tier']}_{info['ocr_mode']}" if info["ocr_mode"] == "ocr" else info["tier"]
    parsed_parent = group_dir / "parsed_chunked"
    parsed_parent.mkdir(parents=True, exist_ok=True)
    output_dir = parsed_parent / f"{safe_stem}_{digest}_{dir_suffix}"
    # Unique per-invocation staging directory so concurrent processes never delete each other's workspace
    staging_dir = Path(tempfile.mkdtemp(prefix=f".staging_{safe_stem}_{digest[:12]}_", dir=parsed_parent))

    py_exe, mineru_exe, env = _runtime_executables(bool(info["use_directml"]))
    needs_review_reasons: list[str] = []
    inner_timeout = max(1, parse_timeout - 120) if parse_timeout > 180 else max(1, parse_timeout - 5)

    try:
        emit(
            "parsing",
            f"正在使用 MinerU（{info['tier']} / {info['ocr_mode']}）分块解析 {info['pages']} 页 PDF...",
        )
        chunk_cmd = [
            str(py_exe),
            str(PROJECT_ROOT / "chunked_mineru.py"),
            str(archived_pdf),
            "--chunk-size", str(chunk_size),
            "--tier", str(info["tier"]),
            "--ocr-mode", str(info["ocr_mode"]),
            "--mineru", str(mineru_exe),
            "--timeout", str(inner_timeout),
            "--total-timeout", str(inner_timeout),
            "--output", str(staging_dir),
        ]
        proc = _run_subprocess(chunk_cmd, env=env, timeout=parse_timeout, stage_label="MinerU chunked parsing")
        if proc.returncode not in (0, 2):
            raise RuntimeError(f"MinerU chunked parsing failed (code {proc.returncode}): {proc.stderr or proc.stdout}")

        emit("auditing", "正在执行分块结构与数字完整性审计...")
        audit_cmd = [
            str(py_exe),
            str(PROJECT_ROOT / "audit_chunked_output.py"),
            str(archived_pdf),
            str(staging_dir),
        ]
        audit_proc = _run_subprocess(audit_cmd, env=env, timeout=step_timeout, stage_label="Initial audit")
        if audit_proc.returncode != 0:
            raise RuntimeError(f"Audit failed: {audit_proc.stderr or audit_proc.stdout}")
        audit_report = json.loads((staging_dir / "audit_report.json").read_text(encoding="utf-8"))

        confirmed_issues = audit_report.get("confirmed_content_issue_pages", [])
        if info["ocr_mode"] == "ocr":
            emit("cleaning", "正在执行扫描件 OCR 重复片段清洗...")
            clean_cmd = [
                str(py_exe),
                str(PROJECT_ROOT / "clean_ocr_repetitions.py"),
                str(staging_dir),
            ]
            clean_proc = _run_subprocess(clean_cmd, env=env, timeout=step_timeout, stage_label="OCR cleanup")
            if clean_proc.returncode != 0:
                raise RuntimeError(f"OCR cleanup failed: {clean_proc.stderr or clean_proc.stdout}")
        elif confirmed_issues:
            emit("repairing", f"检测到 {len(confirmed_issues)} 个候选缺漏页，正在自动重建表格/补回文字层...")
            auto_repair_native_pages(archived_pdf, staging_dir, confirmed_issues)

        emit("auditing", "正在对最终 Markdown 执行复核审计...")
        final_audit = _run_subprocess(audit_cmd, env=env, timeout=step_timeout, stage_label="Final audit")
        if final_audit.returncode != 0:
            raise RuntimeError(f"Final audit failed: {final_audit.stderr or final_audit.stdout}")
        final_audit_report = json.loads((staging_dir / "audit_report.json").read_text(encoding="utf-8"))
        if final_audit_report.get("structural_errors") or final_audit_report.get("broken_image_links"):
            raise RuntimeError(f"Final audit reported structural errors: {final_audit_report}")

        final_md_in_stage = select_final_markdown(staging_dir)
        if final_md_in_stage is None:
            raise RuntimeError(f"Final Markdown not found in {staging_dir}")

        # Unified QA check across ALL final Markdown types (combined / combined_repaired / combined_ocr_cleaned)
        needs_review_reasons.extend(_collect_deliverable_review_reasons(staging_dir, final_md_in_stage))

        publish_lock = parsed_parent / f".{output_dir.name}.lock"
        with _file_lock(publish_lock):
            if output_dir.exists():
                existing_manifest_path = output_dir / "merge_manifest.json"
                existing_hash = None
                if existing_manifest_path.is_file():
                    try:
                        existing_manifest = json.loads(existing_manifest_path.read_text(encoding="utf-8"))
                        existing_hash = _extract_verified_chunk_sha256(output_dir, existing_manifest)
                    except Exception:
                        existing_hash = None
                if existing_hash is not None and existing_hash != digest:
                    raise FileExistsError(f"Output directory hash conflict: {output_dir}")

                existing_md = select_final_markdown(output_dir)
                existing_valid = (
                    existing_hash == digest
                    and existing_md is not None
                    and _is_validated_deliverable(output_dir, existing_md)
                )
                if existing_valid:
                    # Keep the already-validated deliverable and discard duplicate staging work
                    needs_review_reasons = []
                    shutil.rmtree(staging_dir, ignore_errors=True)
                else:
                    # Existing directory failed validation (or was incomplete); atomically replace with fresh result
                    backup_dir = parsed_parent / f".replacing_{output_dir.name}_{os.getpid()}_{time.time_ns()}"
                    output_dir.rename(backup_dir)
                    try:
                        staging_dir.rename(output_dir)
                    except Exception:
                        if not output_dir.exists() and backup_dir.exists():
                            backup_dir.rename(output_dir)
                        raise
                    finally:
                        shutil.rmtree(backup_dir, ignore_errors=True)
            else:
                staging_dir.rename(output_dir)
    except Exception:
        shutil.rmtree(staging_dir, ignore_errors=True)
        raise

    invalidate_index_cache(dataset_root)
    final_md = select_final_markdown(output_dir)
    assert final_md is not None
    status = "needs_review" if needs_review_reasons else "converted"
    msg = (
        f"解析已完成但存在待人工复核项（{'; '.join(needs_review_reasons)}）。"
        if needs_review_reasons
        else f"已完成自动解析（{info['tier']}/{info['ocr_mode']}，共 {info['pages']} 页）并保存至数据集。"
    )
    emit("needs_review" if needs_review_reasons else "completed", msg)
    return {
        "status": status,
        "cache_hit": False,
        "sha256": digest,
        "company_id": group_label,
        "source_pdf_name": archived_pdf.name,
        "markdown_name": final_md.name,
        "markdown_rel_path": final_md.relative_to(dataset_root).as_posix(),
        "parsed_dir_rel": output_dir.relative_to(dataset_root).as_posix(),
        "pages": int(info["pages"]),
        "tier": str(info["tier"]),
        "ocr_mode": str(info["ocr_mode"]),
        "needs_review_reasons": needs_review_reasons,
        "markdown": final_md.read_text(encoding="utf-8"),
        "message": msg,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path, help="Path to PDF file")
    parser.add_argument("--dataset-root", type=Path, default=DEFAULT_DATASET_ROOT)
    parser.add_argument("--company", default=None, help="Optional target Enterprise_Dataset company ID (e.g. C005)")
    parser.add_argument("--chunk-size", type=int, default=50)
    parser.add_argument("--parse-timeout", type=int, default=DEFAULT_PARSE_TIMEOUT_SECONDS)
    args = parser.parse_args()

    result = convert_or_reuse_pdf(
        args.pdf,
        args.dataset_root.resolve(),
        company_id=args.company,
        chunk_size=args.chunk_size,
        parse_timeout=args.parse_timeout,
        progress_cb=lambda stage, msg: print(f"[{stage}] {msg}", file=sys.stderr, flush=True),
    )
    summary = {k: v for k, v in result.items() if k != "markdown"}
    summary["markdown_chars"] = len(result["markdown"])
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 2 if result["status"] == "needs_review" else 0


if __name__ == "__main__":
    raise SystemExit(main())
