"""Build a page-aligned review copy using PDF text on flagged pages."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from pypdf import PdfReader


def main() -> None:
    parser = argparse.ArgumentParser(description="Create a review Markdown with PDF-text fallbacks")
    parser.add_argument("pdf", type=Path)
    parser.add_argument("result", type=Path)
    args = parser.parse_args()
    result = args.result.resolve()
    report = json.loads((result / "quality_report.json").read_text(encoding="utf-8"))
    structured = json.loads((result / "structured_content.json").read_text(encoding="utf-8"))
    pdf = PdfReader(args.pdf.resolve())
    flagged = {item["physical_page"] for item in report["findings"]}
    lines = ["# PDF 解析复核版", "",
             "<!-- 候选问题页采用原 PDF 文字层；其他页采用 MinerU Structured Content。原始 MinerU 产物未修改。 -->", ""]
    for page in structured["pages"]:
        number = page["page_idx"] + 1
        lines.extend([f"<!-- pdf_page={number}; page_idx={number - 1} -->", ""])
        if number in flagged:
            lines.extend([f"## PDF 物理页 {number}（原文字层回退；表格为线性文本）", "",
                          (pdf.pages[number - 1].extract_text() or "").strip(), ""])
            continue
        for block in page["blocks"]:
            content = str(block.get("content", "")).strip()
            if block.get("type") == "image" and block.get("image_source"):
                content = f"![PDF page {number}]({block['image_source']})"
            if not content:
                continue
            if block.get("type") in ("doc_title", "paragraph_title"):
                level = block.get("level", 2)
                content = "#" * max(1, min(6, int(level))) + " " + content
            lines.extend([content, ""])
    output = result / "markdown_hybrid_review.md"
    output.write_text("\n".join(lines), encoding="utf-8")
    print(f"Wrote {output}; PDF text fallback pages: {len(flagged)}")


if __name__ == "__main__":
    main()
