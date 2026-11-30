"""Build a clean Markdown copy by collapsing pathological OCR repetition runs.

MinerU occasionally repeats one long OCR fragment hundreds of times inside a
single text block.  This tool preserves the first occurrence, leaves ordinary
text, tables, and images untouched, and records every change for review.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import shutil
from urllib.parse import quote


def is_table_markup(text: str) -> bool:
    lowered = text.lower()
    if "<table" in lowered or "<tr" in lowered or "<td" in lowered:
        return True
    # Protect Markdown pipe tables (header/separator row or pipe-delimited rows)
    if re.search(r"^\s*\|(?:[^|\n]*\|){2,}\s*$", text, flags=re.MULTILINE):
        return True
    return False


def collapse_tandem_repetitions(
    text: str, min_unit: int = 12, min_repeats: int = 3, max_unit: int = 240
) -> tuple[str, list[dict[str, int]]]:
    """Collapse adjacent exact repeats (>= min_repeats), keeping one copy of each repeated unit."""
    if min_unit < 1:
        raise ValueError("min_unit must be >= 1")
    if min_repeats < 2:
        raise ValueError("min_repeats must be >= 2")
    if is_table_markup(text):
        return text, []

    result: list[str] = []
    findings: list[dict[str, int]] = []
    index = 0
    length = len(text)
    while index < length:
        limit = min(max_unit, (length - index) // min_repeats)
        unit_size = 0
        ch = text[index]
        for size in range(min_unit, limit + 1):
            # Fast single-character guard before slicing
            if text[index + size] != ch:
                continue
            unit = text[index:index + size]
            if all(text[index + k * size:index + (k + 1) * size] == unit for k in range(1, min_repeats)):
                unit_size = size
                break
        if not unit_size:
            result.append(ch)
            index += 1
            continue

        unit = text[index:index + unit_size]
        repeats = min_repeats
        while text[index + repeats * unit_size:index + (repeats + 1) * unit_size] == unit:
            repeats += 1
        result.append(unit)
        findings.append({"unit_characters": unit_size, "repetitions_removed": repeats - 1})
        index += repeats * unit_size
    return "".join(result), findings


def markdown_for_block(block: dict, image_prefix: str) -> str:
    content = str(block.get("content", "")).strip()
    if block.get("type") == "image" and block.get("image_source"):
        target = quote(f"{image_prefix}{Path(str(block['image_source'])).name}", safe="/")
        content = f"![image]({target})"
    if not content:
        return ""
    if block.get("type") in {"doc_title", "paragraph_title"}:
        level = max(1, min(6, int(block.get("level", 2))))
        content = "#" * level + " " + content
    return content


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("result", type=Path, help="MinerU chunked result directory")
    parser.add_argument("--min-unit", type=int, default=12)
    parser.add_argument("--min-repeats", type=int, default=3)
    parser.add_argument("--overwrite", action="store_true",
                        help="Allow overwriting an existing combined_ocr_cleaned.md (automatically backs up first)")
    parser.add_argument("--overwrite-proofread", action="store_true",
                        help="Explicitly allow overwriting a directory that has ocr_proofread_summary.md")
    args = parser.parse_args()
    if args.min_unit < 1:
        parser.error("--min-unit must be >= 1")
    if args.min_repeats < 2:
        parser.error("--min-repeats must be >= 2")

    root = args.result.resolve()
    markdown = root / "combined_ocr_cleaned.md"
    proofread_marker = root / "ocr_proofread_summary.md"
    if proofread_marker.is_file() and markdown.exists() and not args.overwrite_proofread:
        parser.error(
            f"Refusing to overwrite manually proofread {markdown.name} ({proofread_marker.name} exists). "
            "Pass --overwrite-proofread to force replacement."
        )
    if markdown.exists() and not (args.overwrite or args.overwrite_proofread):
        parser.error(
            f"Refusing to overwrite existing {markdown.name} (may contain manual proofreading). "
            "Pass --overwrite to replace it."
        )
    if markdown.exists():
        backup = root / "combined_ocr_cleaned.md.bak"
        shutil.copy2(markdown, backup)

    manifest = json.loads((root / "merge_manifest.json").read_text(encoding="utf-8"))
    output = ["# Cleaned OCR Markdown", "", "<!-- Consecutive duplicate OCR fragments were collapsed. -->", ""]
    repaired: list[dict] = []

    for item in manifest["chunks"]:
        start, _ = map(int, item["pages"].split("-"))
        folder = root / item["folder"]
        pages = json.loads((folder / "structured_content.json").read_text(encoding="utf-8"))["pages"]
        image_prefix = f"chunks/{folder.name}/images/"
        for offset, page in enumerate(pages):
            physical = start + offset
            output.extend([f"<!-- pdf_page={physical}; page_idx={physical - 1} -->", ""])
            for block_index, original in enumerate(page["blocks"]):
                block = dict(original)
                content = str(block.get("content", ""))
                if block.get("type") != "table":
                    cleaned, findings = collapse_tandem_repetitions(
                        content, min_unit=args.min_unit, min_repeats=args.min_repeats
                    )
                    if findings:
                        block["content"] = cleaned
                        repaired.append({
                            "physical_page": physical,
                            "block_index": block_index,
                            "characters_before": len(content),
                            "characters_after": len(cleaned),
                            "runs": findings,
                        })
                rendered = markdown_for_block(block, image_prefix)
                if rendered:
                    output.extend([rendered, ""])

    markdown.write_text("\n".join(output), encoding="utf-8")
    report = {
        "output": markdown.name,
        "changed_blocks": repaired,
        "status": "pass",
    }
    (root / "ocr_repetition_cleanup_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps({"output": markdown.name, "changed_blocks": len(repaired)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
