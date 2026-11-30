"""Automatic PDF -> Markdown pipeline with SHA-256 dataset deduplication.

Checks whether an uploaded/local PDF already has a parsed Markdown deliverable
in dataset_files/ (matched strictly by SHA-256 byte hash). If found, reuses it
immediately without invoking MinerU; otherwise runs classification, chunked
MinerU parsing, auditing, and automatic table/text repair or OCR cleanup.
"""

from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import asdict, dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from typing import Callable

from pypdf import PdfReader

PROJECT_ROOT = Path(__file__).resolve().parent
RUNTIME_ROOT = PROJECT_ROOT.parent
DEFAULT_DATASET_ROOT = RUNTIME_ROOT / "dataset_files"
FINAL_MD_PRIORITY = ("combined_ocr_cleaned.md", "combined_repaired.md", "combined.md")

if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import repair_mineru_output as rmo
from verify_mineru_output import NUMBERS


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


def _extract_parsed_dir_sha256(parsed_dir: Path, company_dir: Path, source_pdf_name: str) -> str | None:
    manifest_path = parsed_dir / "merge_manifest.json"
    if manifest_path.is_file():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            for item in manifest.get("chunks", []):
                rec_path = parsed_dir / item["folder"] / "parse_record.json"
                if rec_path.is_file():
                    rec = json.loads(rec_path.read_text(encoding="utf-8"))
                    if rec.get("source_sha256"):
                        return str(rec["source_sha256"]).lower()
        except Exception:
            pass
    orig_pdf = company_dir / "original" / source_pdf_name
    if orig_pdf.is_file():
        return sha256_file(orig_pdf).lower()
    return None


def build_dataset_index(dataset_root: Path = DEFAULT_DATASET_ROOT) -> list[DatasetEntry]:
    """Scan Enterprise_Dataset and Uploaded_Documents for completed PDF -> MD entries."""
    entries: list[DatasetEntry] = []
    search_roots = [
        dataset_root / "data" / "Enterprise_Dataset",
        dataset_root / "data" / "Uploaded_Documents",
    ]
    for base in search_roots:
        if not base.is_dir():
            continue
        for group_dir in sorted(p for p in base.iterdir() if p.is_dir()):
            parsed_root = group_dir / "parsed_chunked"
            if not parsed_root.is_dir():
                continue
            for pd in sorted(p for p in parsed_root.iterdir() if p.is_dir()):
                final_md = select_final_markdown(pd)
                manifest_path = pd / "merge_manifest.json"
                if final_md is None or not manifest_path.is_file():
                    continue
                try:
                    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                except Exception:
                    continue
                source_name = Path(str(manifest.get("source_pdf", ""))).name
                digest = _extract_parsed_dir_sha256(pd, group_dir, source_name)
                if not digest:
                    continue
                entries.append(
                    DatasetEntry(
                        sha256=digest,
                        company_id=group_dir.name,
                        source_pdf_name=source_name or pd.name,
                        parsed_dir_rel=pd.relative_to(dataset_root).as_posix(),
                        markdown_rel_path=final_md.relative_to(dataset_root).as_posix(),
                        markdown_name=final_md.name,
                        pages=int(manifest.get("total_pages", 0)),
                        tier=str(manifest.get("tier", "")),
                        ocr_mode=str(manifest.get("ocr_mode", "")),
                    )
                )
    return entries


def find_existing_by_sha256(
    sha256_hex: str, dataset_root: Path = DEFAULT_DATASET_ROOT
) -> DatasetEntry | None:
    target = sha256_hex.lower().strip()
    for entry in build_dataset_index(dataset_root):
        if entry.sha256 == target:
            return entry
    return None


def sanitize_stem(filename: str) -> str:
    stem = Path(filename).stem
    stem = re.sub(r"\s+", "", stem)
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", stem)
    stem = stem.strip("._")
    return stem[:80] or "uploaded_document"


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
    env_name = ".venv_mineru_dml" if (use_directml and (RUNTIME_ROOT / ".venv_mineru_dml" / "Scripts" / "mineru-kit.exe").is_file()) else ".venv_mineru"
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
            src = rmo.unwrap_wrapped_numbers(pdf_text.pages[p - 1].extract_text() or "")
            orig_mags = Counter(n.lstrip("-−") for n in NUMBERS.findall(src))

            md6, t6 = rmo.reconstruct_table_page(pdf_visual[p - 1], tight=False)
            miss6 = list((orig_mags - Counter(n.lstrip("-−") for n in NUMBERS.findall(md6))).elements())
            if t6 and not miss6:
                table_pages.add(p)
                continue

            md3, t3 = rmo.reconstruct_table_page(pdf_visual[p - 1], tight=True)
            miss3 = list((orig_mags - Counter(n.lstrip("-−") for n in NUMBERS.findall(md3))).elements())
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


def convert_or_reuse_pdf(
    pdf_path: Path,
    dataset_root: Path = DEFAULT_DATASET_ROOT,
    *,
    original_filename: str | None = None,
    company_id: str | None = None,
    chunk_size: int = 50,
    progress_cb: Callable[[str, str], None] | None = None,
) -> dict:
    """Reuse existing dataset Markdown by SHA-256 or automatically convert and save a new PDF."""
    def emit(stage: str, msg: str) -> None:
        if progress_cb:
            progress_cb(stage, msg)

    pdf_path = pdf_path.resolve()
    if not pdf_path.is_file():
        raise FileNotFoundError(f"PDF not found: {pdf_path}")
    with pdf_path.open("rb") as f:
        header = f.read(5)
    if header != b"%PDF-":
        raise ValueError("Uploaded file is not a valid PDF (missing %PDF- header)")

    emit("hashing", "正在计算文件 SHA-256 并检索已有数据集...")
    digest = sha256_file(pdf_path)
    existing = find_existing_by_sha256(digest, dataset_root)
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

    # Not in dataset -> archive original PDF and run full automated pipeline
    emit("classifying", "数据集未命中，正在检测 PDF 文字层与页数...")
    info = classify_pdf(pdf_path)
    display_name = original_filename or pdf_path.name
    safe_stem = sanitize_stem(display_name)
    if company_id and re.fullmatch(r"[A-Za-z0-9_-]{1,32}", company_id):
        group_dir = dataset_root / "data" / "Enterprise_Dataset" / company_id
        archived_pdf = group_dir / "original" / f"{safe_stem}.pdf"
        group_label = company_id
    else:
        group_label = f"{safe_stem}_{digest[:8]}"
        group_dir = dataset_root / "data" / "Uploaded_Documents" / group_label
        archived_pdf = group_dir / "original" / f"{safe_stem}.pdf"

    archived_pdf.parent.mkdir(parents=True, exist_ok=True)
    if archived_pdf.resolve() != pdf_path:
        shutil.copy2(pdf_path, archived_pdf)

    dir_suffix = f"{info['tier']}_{info['ocr_mode']}" if info["ocr_mode"] == "ocr" else info["tier"]
    output_dir = group_dir / "parsed_chunked" / f"{safe_stem}_{dir_suffix}"
    py_exe, mineru_exe, env = _runtime_executables(bool(info["use_directml"]))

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
        "--output", str(output_dir),
    ]
    proc = subprocess.run(chunk_cmd, env=env, capture_output=True, text=True)
    if proc.returncode not in (0, 2):
        raise RuntimeError(f"MinerU chunked parsing failed (code {proc.returncode}): {proc.stderr or proc.stdout}")

    emit("auditing", "正在执行分块结构与数字完整性审计...")
    audit_cmd = [
        str(py_exe),
        str(PROJECT_ROOT / "audit_chunked_output.py"),
        str(archived_pdf),
        str(output_dir),
    ]
    audit_proc = subprocess.run(audit_cmd, env=env, capture_output=True, text=True)
    if audit_proc.returncode != 0:
        raise RuntimeError(f"Audit failed: {audit_proc.stderr or audit_proc.stdout}")
    audit_report = json.loads((output_dir / "audit_report.json").read_text(encoding="utf-8"))

    confirmed_issues = audit_report.get("confirmed_content_issue_pages", [])
    if info["ocr_mode"] == "ocr":
        emit("cleaning", "正在执行扫描件 OCR 重复片段清洗...")
        clean_cmd = [
            str(py_exe),
            str(PROJECT_ROOT / "clean_ocr_repetitions.py"),
            str(output_dir),
            "--overwrite",
        ]
        clean_proc = subprocess.run(clean_cmd, env=env, capture_output=True, text=True)
        if clean_proc.returncode != 0:
            raise RuntimeError(f"OCR cleanup failed: {clean_proc.stderr or clean_proc.stdout}")
    elif confirmed_issues:
        emit("repairing", f"检测到 {len(confirmed_issues)} 个候选缺漏页，正在自动重建表格/补回文字层...")
        auto_repair_native_pages(archived_pdf, output_dir, confirmed_issues)

    # Re-run final audit against the newly selected final Markdown
    emit("auditing", "正在对最终 Markdown 执行复核审计...")
    final_audit = subprocess.run(audit_cmd, env=env, capture_output=True, text=True)
    if final_audit.returncode != 0:
        raise RuntimeError(f"Final audit failed: {final_audit.stderr or final_audit.stdout}")

    final_md = select_final_markdown(output_dir)
    if final_md is None:
        raise RuntimeError(f"Final Markdown not found in {output_dir}")

    emit("completed", f"解析完成并已保存：{final_md.name}")
    return {
        "status": "converted",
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
        "markdown": final_md.read_text(encoding="utf-8"),
        "message": f"已完成自动解析（{info['tier']}/{info['ocr_mode']}，共 {info['pages']} 页）并保存至数据集。",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path, help="Path to PDF file")
    parser.add_argument("--dataset-root", type=Path, default=DEFAULT_DATASET_ROOT)
    parser.add_argument("--company", default=None, help="Optional target Enterprise_Dataset company ID (e.g. C005)")
    parser.add_argument("--chunk-size", type=int, default=50)
    args = parser.parse_args()

    result = convert_or_reuse_pdf(
        args.pdf,
        args.dataset_root.resolve(),
        company_id=args.company,
        chunk_size=args.chunk_size,
        progress_cb=lambda stage, msg: print(f"[{stage}] {msg}", file=sys.stderr, flush=True),
    )
    summary = {k: v for k, v in result.items() if k != "markdown"}
    summary["markdown_chars"] = len(result["markdown"])
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
