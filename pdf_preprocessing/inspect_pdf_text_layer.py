"""Inspect PDF text coverage without invoking MinerU or OCR."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from pypdf import PdfReader


def main() -> None:
    parser = argparse.ArgumentParser(description="Check whether a PDF has a usable text layer")
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    pdf = args.pdf.resolve()
    reader = PdfReader(pdf)
    counts = [len("".join((page.extract_text() or "").split())) for page in reader.pages]
    low = [index + 1 for index, count in enumerate(counts) if count < 80]
    empty = [index + 1 for index, count in enumerate(counts) if count == 0]
    ratio = 1 - len(low) / len(counts) if counts else 0
    if ratio >= 0.9:
        classification = "mostly_native_text"
        recommendation = {"tier": "flash", "ocr_mode": "txt",
                          "reason": "usable text layer on at least 90% of pages",
                          "exception_pages_for_review": low}
    elif ratio >= 0.5:
        classification = "mixed"
        recommendation = {"tier": "standard", "ocr_mode": "auto", "reason": "native and scanned/low-text pages are mixed"}
    else:
        classification = "mostly_scanned"
        recommendation = {"tier": "standard", "ocr_mode": "ocr", "reason": "most pages have little usable text"}
    default_dir = pdf.parent.parent / "derived" if pdf.parent.name.lower() == "original" else pdf.parent / "reports"
    output = args.output or default_dir / (pdf.stem + ".text_layer_report.json")
    source_ref = f"../original/{pdf.name}" if pdf.parent.name.lower() == "original" else pdf.name
    report = {"source_pdf": source_ref, "pages": len(counts),
              "classification": classification, "native_text_page_ratio": round(ratio, 4),
              "recommended_parse": recommendation, "pages_under_80_chars": low,
              "pages_without_text": empty, "text_chars_per_page": counts,
              "note": "Text length is a heuristic; visually inspect low-text pages and tables."}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"{classification}: {len(counts)} pages, {len(low)} under 80 chars, {len(empty)} empty; {output}")


if __name__ == "__main__":
    main()
