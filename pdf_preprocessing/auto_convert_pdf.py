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
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
from typing import Callable

from pypdf import PdfReader

PROJECT_ROOT = Path(__file__).resolve().parent
RUNTIME_ROOT = PROJECT_ROOT.parent
DEFAULT_DATASET_ROOT = RUNTIME_ROOT / "dataset_files"
FINAL_MD_PRIORITY = ("combined_ocr_cleaned.md", "combined_repaired.md", "combined.md")
DEFAULT_PARSE_TIMEOUT_SECONDS = 1800
DEFAULT_STEP_TIMEOUT_SECONDS = 300

if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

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
_INDEX_CACHE: dict[Path, tuple[tuple[int, int], list[DatasetEntry]]] = {}


def invalidate_index_cache(dataset_root: Path | None = None) -> None:
    with _INDEX_CACHE_LOCK:
        if dataset_root is None:
            _INDEX_CACHE.clear()
        else:
            _INDEX_CACHE.pop(dataset_root.resolve(), None)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def select_final_markdown(parsed_dir: Path) -> Path | None:
    for name in FINAL_MD_PRIORITY:
        candidate = parsed_dir / name
        if candidate.is_file():
            return candidate
    return None


def _compute_dataset_signature(dataset_root: Path) -> tuple[int, int]:
    count = 0
    max_mtime_ns = 0
    for sub in ("Enterprise_Dataset", "Uploaded_Documents"):
        base = dataset_root / "data" / sub
        if not base.is_dir():
            continue
        for group_dir in base.iterdir():
            if not group_dir.is_dir():
                continue
            parsed_root = group_dir / "parsed_chunked"
            if not parsed_root.is_dir():
                continue
            try:
                st = parsed_root.stat()
                max_mtime_ns = max(max_mtime_ns, st.st_mtime_ns)
            except OSError:
                pass
            for pd in parsed_root.iterdir():
                if not pd.is_dir() or pd.name.startswith(".staging_"):
                    continue
                count += 1
                for fname in ("merge_manifest.json", "audit_report.json", "table_repair_report.json", *FINAL_MD_PRIORITY):
                    fp = pd / fname
                    if fp.is_file():
                        try:
                            max_mtime_ns = max(max_mtime_ns, fp.stat().st_mtime_ns)
                        except OSError:
                            pass
    return count, max_mtime_ns


def _extract_verified_chunk_sha256(parsed_dir: Path, manifest: dict) -> str | None:
    """Verify every chunk's parse_record.json exists and shares the exact same source_sha256."""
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
        if not digest:
            return None
        seen_hashes.add(digest)
    if len(seen_hashes) != 1:
        return None
    return next(iter(seen_hashes))


def _is_validated_deliverable(parsed_dir: Path, final_md: Path) -> bool:
    """Only allow deliverables that passed structural audit and (if repaired) repair QA into cache index."""
    audit_path = parsed_dir / "audit_report.json"
    if not audit_path.is_file():
        return False
    try:
        audit = json.loads(audit_path.read_text(encoding="utf-8"))
    except Exception:
        return False
    if audit.get("structural_errors") or audit.get("broken_image_links"):
        return False
    if audit.get("audited_markdown") and audit.get("audited_markdown") != final_md.name:
        return False

    if final_md.name == "combined_repaired.md":
        repair_path = parsed_dir / "table_repair_report.json"
        if not repair_path.is_file():
            return False
        try:
            rep = json.loads(repair_path.read_text(encoding="utf-8"))
        except Exception:
            return False
        if rep.get("status") != "pass" or rep.get("pages_with_remaining_number_gaps"):
            return False
    elif final_md.name == "combined.md":
        if audit.get("confirmed_content_issue_pages"):
            return False
    elif final_md.name == "combined_ocr_cleaned.md":
        ocr_path = parsed_dir / "ocr_repetition_cleanup_report.json"
        if ocr_path.is_file():
            try:
                ocr_rep = json.loads(ocr_path.read_text(encoding="utf-8"))
                if ocr_rep.get("status") != "pass":
                    return False
            except Exception:
                return False
    return True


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


def sanitize_stem(filename: str) -> str:
    stem = Path(filename).stem
    stem = re.sub(r"\s+", "", stem)
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", stem)
    stem = stem.strip("._")
    return stem[:64] or "uploaded_document"


def archive_pdf_immutably(
    source_pdf: Path, original_dir: Path, safe_stem: str, sha256_hex: str
) -> Path:
    """Archive a PDF using a content-hash-bound filename; never overwrite a different PDF."""
    original_dir.mkdir(parents=True, exist_ok=True)
    target = original_dir / f"{safe_stem}_{sha256_hex[:12]}.pdf"
    if target.exists():
        existing_hash = sha256_file(target)
        if existing_hash != sha256_hex:
            raise FileExistsError(
                f"Immutable archive conflict at {target.name}: existing hash {existing_hash[:12]} != {sha256_hex[:12]}"
            )
        return target
    tmp_target = original_dir / f".{target.name}.tmp"
    shutil.copy2(source_pdf, tmp_target)
    os.replace(tmp_target, target)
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
        return subprocess.run(
            cmd,
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout if timeout > 0 else None,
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
        group_label = f"{safe_stem}_{digest[:12]}"
        group_dir = dataset_root / "data" / "Uploaded_Documents" / group_label

    archived_pdf = archive_pdf_immutably(pdf_path, group_dir / "original", safe_stem, digest)

    dir_suffix = f"{info['tier']}_{info['ocr_mode']}" if info["ocr_mode"] == "ocr" else info["tier"]
    parsed_parent = group_dir / "parsed_chunked"
    parsed_parent.mkdir(parents=True, exist_ok=True)
    output_dir = parsed_parent / f"{safe_stem}_{digest[:12]}_{dir_suffix}"
    staging_dir = parsed_parent / f".staging_{safe_stem}_{digest[:12]}_{dir_suffix}"
    if staging_dir.exists():
        shutil.rmtree(staging_dir, ignore_errors=True)

    py_exe, mineru_exe, env = _runtime_executables(bool(info["use_directml"]))
    needs_review_reasons: list[str] = []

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
            "--timeout", str(parse_timeout),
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
            repair_report = auto_repair_native_pages(archived_pdf, staging_dir, confirmed_issues)
            if repair_report.get("status") != "pass" or repair_report.get("pages_with_remaining_number_gaps"):
                needs_review_reasons.append(
                    f"table_repair_status={repair_report.get('status')}, "
                    f"gaps={repair_report.get('pages_with_remaining_number_gaps')}"
                )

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
        if final_md_in_stage.name == "combined.md" and final_audit_report.get("confirmed_content_issue_pages"):
            needs_review_reasons.append(
                f"unrepaired_content_issue_pages={final_audit_report['confirmed_content_issue_pages']}"
            )

        if output_dir.exists():
            # Same hash-bound output dir already published concurrently -> verify hash match, never clobber different doc
            existing_manifest = json.loads((output_dir / "merge_manifest.json").read_text(encoding="utf-8"))
            existing_hash = _extract_verified_chunk_sha256(output_dir, existing_manifest)
            if existing_hash != digest:
                raise FileExistsError(f"Output directory hash conflict: {output_dir}")
            shutil.rmtree(staging_dir, ignore_errors=True)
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
