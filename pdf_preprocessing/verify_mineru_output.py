"""Fast, model-free QA of a MinerU result against the PDF text layer."""

from __future__ import annotations

import argparse
from collections import Counter
import json
import re
from pathlib import Path
from pypdf import PdfReader

NUMBERS = re.compile(
    r"(?<![\d,])[-−]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:[%％])?"
    r"|(?<!\d)[-−]?\d+\.\d{2,}(?:[%％])?"
)


def block_text(block: dict) -> str:
    return str(block.get("content", ""))


def main() -> int:
    parser = argparse.ArgumentParser(description="Compare parsed numbers with the original PDF text layer")
    parser.add_argument("pdf", type=Path)
    parser.add_argument("result", type=Path, help="Folder containing structured_content.json")
    parser.add_argument("--review-pages", default="", help="Extra physical pages to preserve as source-text fallbacks, comma separated")
    parser.add_argument("--strict", action="store_true", help="Return exit code 2 when any candidate issues remain")
    args = parser.parse_args()
    pdf = args.pdf.resolve()
    result = args.result.resolve()
    parsed = json.loads((result / "structured_content.json").read_text(encoding="utf-8"))
    source = PdfReader(pdf)
    pages = parsed["pages"]
    page_indices = [page.get("page_idx") for page in pages]
    if (not page_indices
            or any(not isinstance(index, int) or index < 0 or index >= len(source.pages) for index in page_indices)
            or page_indices != sorted(set(page_indices))):
        parser.error("Result pages must have unique, increasing original PDF page_idx values")
    full = page_indices == list(range(len(source.pages)))
    review = {int(value.strip()) for value in args.review_pages.split(",") if value.strip()}
    if any(number < 1 or number > len(source.pages) for number in review):
        parser.error("--review-pages contains a page outside the PDF")

    findings = []
    source_texts = {}
    for page in pages:
        index = page["page_idx"]
        text = source.pages[index].extract_text() or ""
        source_texts[index + 1] = text
        original_numbers = Counter(NUMBERS.findall(text))
        parsed_numbers = Counter(NUMBERS.findall("\n".join(map(block_text, page["blocks"]))))
        missing = list((original_numbers - parsed_numbers).elements())
        if missing or index + 1 in review:
            findings.append({"physical_page": index + 1, "page_idx": index,
                             "missing_numbers": missing, "manual_review": index + 1 in review})

    report = {
        "source_pdf": str(pdf), "result_dir": str(result),
        "pdf_pages": len(source.pages), "parsed_pages": len(pages),
        "is_full_document": full, "parsed_physical_pages": [index + 1 for index in page_indices],
        "method": "Multiset of decimal/comma-formatted numbers in PDF text layer vs structured page content; candidates require visual review",
        "findings": findings,
    }
    (result / "quality_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    lines = ["# 原 PDF 文本恢复层", "",
             "以下页面存在候选数字缺漏，或被指定为人工复核页。文本直接提取自原 PDF 文字层，用于对照与修复。",
             "原始 MinerU 文件保持不变。", ""]
    for finding in findings:
        number = finding["physical_page"]
        missing_label = "、".join(finding["missing_numbers"]) or "无；人工指定复核"
        lines += [f"## PDF 物理页 {number}（page_idx={number - 1}）", "",
                  "候选缺漏数字：" + missing_label, "",
                  "```text", source_texts[number].strip(), "```", ""]
    (result / "source_text_recovery.md").write_text("\n".join(lines), encoding="utf-8")
    print(f"Checked {len(pages)} pages; {len(findings)} pages need review. See {result / 'quality_report.json'}")
    return 2 if args.strict and findings else 0


if __name__ == "__main__":
    raise SystemExit(main())
