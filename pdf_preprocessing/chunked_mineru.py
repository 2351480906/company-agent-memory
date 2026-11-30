"""Run MinerU on PDF page ranges and merge Markdown without changing the PDF."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
from urllib.parse import quote

from collections import Counter
from pypdf import PdfReader
from parse_pdfs_mineru import parse_one, sha256
from verify_mineru_output import NUMBERS


def ranges(total: int, size: int):
    for start in range(1, total + 1, size):
        yield start, min(total, start + size - 1)


def result_name(pdf: Path, start: int, end: int, tier: str, ocr_mode: str) -> str:
    return f"{pdf.stem}__pages_{start}to{end}__{tier}_{ocr_mode}"


def merge(pdf: Path, root: Path, sections: list[tuple[int, int]], tier: str, ocr_mode: str) -> tuple[Path, list[dict]]:
    chunks = root / "chunks"
    source_ref = f"../../original/{pdf.name}" if (root.parent.parent / "original" / pdf.name).is_file() else pdf.name
    combined = [f"<!-- source_pdf: {pdf.name}; physical_pages: {sections[0][0]}-{sections[-1][1]} -->", ""]
    manifest = {"source_pdf": source_ref, "tier": tier, "ocr_mode": ocr_mode,
                "total_pages": sections[-1][1], "chunks": [],
                "boundary_review_pages": [[sections[i][1], sections[i + 1][0]]
                                          for i in range(len(sections) - 1)]}
    source = PdfReader(pdf)
    source_hash = sha256(pdf)
    findings = []
    review_pages: list[tuple[int, list[dict], str, str]] = []
    for start, end in sections:
        name = result_name(pdf, start, end, tier, ocr_mode)
        folder = chunks / name
        record = json.loads((folder / "parse_record.json").read_text(encoding="utf-8"))
        if record.get("pages") != f"{start}-{end}" or record.get("tier") != tier:
            raise ValueError(f"Chunk configuration mismatch: {folder}")
        if record.get("source_sha256") != source_hash or record.get("ocr_mode") != ocr_mode:
            raise ValueError(f"Chunk source/ocr_mode mismatch: {folder}")
        pages = json.loads((folder / "structured_content.json").read_text(encoding="utf-8"))["pages"]
        if len(pages) != end - start + 1:
            raise ValueError(f"Chunk page count mismatch: {folder}")
        indices = [page.get("page_idx") for page in pages]
        if indices not in (list(range(start - 1, end)), list(range(end - start + 1))):
            raise ValueError(f"Unexpected page_idx values: {folder}")
        prefix = f"chunks/{name}/images/"
        quoted_prefix = quote(prefix, safe="/")
        for offset, page in enumerate(pages):
            physical = start + offset
            original = source.pages[physical - 1].extract_text() or ""
            parsed_text = "\n".join(str(block.get("content", "")) for block in page["blocks"])
            missing = list((Counter(NUMBERS.findall(original)) - Counter(NUMBERS.findall(parsed_text))).elements())
            if missing or not original.strip():
                findings.append({"physical_page": physical, "missing_numbers": missing,
                                 "pdf_text_layer_empty": not original.strip()})
            review_pages.append((physical, page["blocks"], original, quoted_prefix))
        md = (folder / "markdown.md").read_text(encoding="utf-8")
        md = re.sub(r"(?<![A-Za-z0-9_:/-])(?:\./)?images/", lambda _: quoted_prefix, md)
        combined += [f"<!-- pdf_pages: {start}-{end}; tier: {tier}; ocr_mode: {ocr_mode} -->", "", md, ""]
        manifest["chunks"].append({"pages": f"{start}-{end}", "folder": str(folder.relative_to(root)),
                                   "page_idx_convention": "original" if indices[0] == start - 1 else "local"})
    root.mkdir(parents=True, exist_ok=True)
    output = root / "combined.md"
    staged = root / "combined.md.tmp"
    staged.write_text("\n".join(combined), encoding="utf-8")
    os.replace(staged, output)
    (root / "merge_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    (root / "quality_report.json").write_text(json.dumps(
        {"source_pdf": source_ref, "total_pages": sections[-1][1], "findings": findings},
        ensure_ascii=False, indent=2), encoding="utf-8")
    flagged = {item["physical_page"] for item in findings}
    hybrid = ["# PDF 解析复核版", "",
              "<!-- 候选问题页采用原 PDF 文字层；其他页采用 MinerU 结构化内容。 -->", ""]
    for physical, blocks, original, image_prefix in review_pages:
        hybrid += [f"<!-- pdf_page={physical}; page_idx={physical - 1} -->", ""]
        if physical in flagged:
            hybrid += [f"## PDF 物理页 {physical}（原文字层回退；表格为线性文本）", "", original.strip(), ""]
            continue
        for block in blocks:
            content = str(block.get("content", "")).strip()
            if block.get("type") == "image" and block.get("image_source"):
                img_name = quote(Path(str(block["image_source"])).name, safe="")
                content = f"![PDF page {physical}]({image_prefix}{img_name})"
            if content:
                hybrid += [content, ""]
    (root / "combined_hybrid_review.md").write_text("\n".join(hybrid), encoding="utf-8")
    return output, findings


def main() -> int:
    parser = argparse.ArgumentParser(description="Sequential page-range parsing and Markdown merge")
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--chunk-size", type=int, default=50)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--tier", choices=("flash", "basic", "standard", "advanced"), default="flash")
    parser.add_argument("--ocr-mode", choices=("auto", "txt", "ocr"), default="txt")
    parser.add_argument("--mineru", default="mineru-kit")
    parser.add_argument("--model-source", choices=("huggingface", "modelscope", "local"), default=None)
    parser.add_argument("--timeout", type=int, default=1800, help="Per-chunk MinerU timeout in seconds")
    parser.add_argument("--total-timeout", type=int, default=0, help="Optional total wall-clock budget in seconds across all chunks (0 = unlimited)")
    parser.add_argument("--merge-only", action="store_true", help="Rebuild combined.md from existing chunks; does not run MinerU")
    args = parser.parse_args()
    pdf = args.pdf.resolve()
    if not pdf.is_file() or pdf.suffix.lower() != ".pdf":
        parser.error("Input must be a PDF")
    if args.chunk_size < 1:
        parser.error("--chunk-size must be positive")
    if not args.merge_only and shutil.which(args.mineru) is None and not Path(args.mineru).is_file():
        parser.error(f"MinerU executable not found: {args.mineru}")
    total = len(PdfReader(pdf).pages)
    sections = list(ranges(total, args.chunk_size))
    root = (args.output or (pdf.parent.parent / "parsed_chunked" / pdf.stem)).resolve()
    if not args.merge_only:
        import time
        deadline = (time.monotonic() + args.total_timeout) if args.total_timeout > 0 else None
        for start, end in sections:
            chunk_timeout = args.timeout
            if deadline is not None:
                remaining = int(deadline - time.monotonic())
                if remaining <= 0:
                    raise TimeoutError(f"Total chunked parsing budget ({args.total_timeout}s) exhausted before pages {start}-{end}")
                chunk_timeout = min(chunk_timeout, remaining) if chunk_timeout > 0 else remaining
            print(parse_one(pdf, root / "chunks", args.mineru, args.tier,
                            args.model_source, f"{start}-{end}", args.ocr_mode,
                            timeout=chunk_timeout), flush=True)
    output, findings = merge(pdf, root, sections, args.tier, args.ocr_mode)
    print(f"Merged {len(sections)} chunks: {output}; review pages: {len(findings)}")
    return 2 if findings else 0


if __name__ == "__main__":
    raise SystemExit(main())
