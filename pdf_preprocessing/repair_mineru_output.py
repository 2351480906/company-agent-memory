"""Repair confirmed MinerU omissions using native PDF text and vector table geometry."""

from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import sys
from urllib.parse import quote

PROJECT = Path(__file__).resolve().parent
RUNTIME_ROOT = PROJECT.parent

try:
    import fitz  # PyMuPDF installed in the active environment
except ImportError:
    vendored = RUNTIME_ROOT / "_pdf_tools"
    if vendored.is_dir():
        sys.path.insert(0, str(vendored))
    import fitz  # type: ignore

from pypdf import PdfReader
from verify_mineru_output import NUMBERS


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def parse_page_set(value: str) -> set[int]:
    pages: set[int] = set()
    for raw in value.split(","):
        token = raw.strip()
        if not token:
            continue
        if "-" in token:
            parts = token.split("-", 1)
            start, end = int(parts[0].strip()), int(parts[1].strip())
            if start > end:
                raise ValueError(f"Invalid page range: {token}")
            pages.update(range(start, end + 1))
        else:
            pages.add(int(token))
    return pages


def _join_leading_comma_group(match: re.Match[str]) -> str:
    prefix, lead, tail = match.group(1), match.group(2), match.group(3)
    lead_digits = lead.lstrip("-−")
    tail_digits = tail.rstrip(",")
    if len(lead_digits) + len(tail_digits) <= 3:
        return f"{prefix}{lead}{tail}"
    return match.group(0)


def unwrap_wrapped_numbers(text: str, *, join_leading_minus: bool = False) -> str:
    """Rejoin single numbers split across lines in narrow PDF cells without merging adjacent values."""
    if join_leading_minus:
        # Only join a minus sign on its own line when the entire cell is a lone negative number.
        stripped = text.strip()
        if re.fullmatch(r"[-−]\s*\n+\s*\d[\d,.\n]*[%％]?", stripped):
            text = re.sub(r"^(\s*[-−])\s*\n+\s*(?=\d)", r"\1", text)
    prev = None
    while prev != text:
        prev = text
        # 1. Line ends with comma or decimal point right before a digit
        text = re.sub(r"(?<=[,.])\s*\n+\s*(?=\d)", "", text)
        # 2. Next line starts with comma, decimal point, or percent sign
        text = re.sub(r"(?<=\d)\s*\n+\s*(?=[,.%％])", "", text)
        # 3. Single decimal digit wrapped before the final decimal digit (never absorb e.g. '2人')
        text = re.sub(r"(?<=\d\.\d)\s*\n+\s*(?=\d(?:\s|$|[%％]))", "", text)
        # 4. Incomplete 3-digit comma group wrapped across lines (e.g. 1,212,231,90\n3.77)
        text = re.sub(r"(?<=,\d)\s*\n+\s*(?=\d{2}(?:[,.%％]|\s|$))", "", text)
        text = re.sub(r"(?<=,\d{2})\s*\n+\s*(?=\d(?:[,.%％]|\s|$))", "", text)
        # 5. Wrapped leading 1-2 digits before comma group (e.g. 13\n7,169 -> 137,169; never 2025\n12,345)
        text = re.sub(
            r"(^|[\s\u4e00-\u9fff])([-−]?\d{1,2})\s*\n+\s*(\d{1,2},)",
            _join_leading_comma_group,
            text,
            flags=re.MULTILINE,
        )
    return text


def clean_cell(value: object) -> str:
    text = "" if value is None else str(value)
    text = unwrap_wrapped_numbers(text, join_leading_minus=True)
    # Very narrow PDF cells can split the last decimal digit onto a second line;
    # require whitespace/end/percent after the final digit so '12.5 3.6' is never merged.
    text = re.sub(r"(?<=\d\.\d)\s+(?=\d(?:\s|$|[%％]))", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    # Join space after leading minus sign only when the entire cell is a lone negative number.
    if re.fullmatch(r"[-−]\s+\d[\d,.]*[%％]?", text):
        text = re.sub(r"^([-−])\s+", r"\1", text)
    return text.replace("|", "\\|")


def table_markdown(rows: list[list[object]]) -> str:
    width = max((len(row) for row in rows), default=0)
    if not width:
        return ""
    cleaned_rows = [
        [clean_cell(value) for value in row] + [""] * (width - len(row))
        for row in rows
    ]
    # Drop completely empty rows and completely empty spacer columns (e.g. PDF double-border artifacts)
    cleaned_rows = [row for row in cleaned_rows if any(cell for cell in row)]
    if not cleaned_rows:
        return ""
    keep_cols = [col for col in range(width) if any(row[col] for row in cleaned_rows)]
    if not keep_cols:
        return ""
    compact_rows = [[row[col] for col in keep_cols] for row in cleaned_rows]
    compact_width = len(keep_cols)
    output = ["| " + " | ".join(f"列{i + 1}" for i in range(compact_width)) + " |",
              "| " + " | ".join("---" for _ in range(compact_width)) + " |"]
    for row in compact_rows:
        output.append("| " + " | ".join(row) + " |")
    return "\n".join(output)


def repair_split_numeric_cells(
    rows: list[list[object]],
    *,
    source_text: str | None = None,
    row_texts: list[str] | None = None,
) -> list[list[object]]:
    """Repair a narrow-column PDF extraction artifact where the 2nd decimal digit of a
    comma-grouped monetary figure spills into the next cell, without falsely merging
    ordinary adjacent numbers like ['12.5', '3'].

    When `row_texts` is provided (per-row horizontal band text from PyMuPDF word coords),
    verification is strictly scoped to that specific table row rather than the whole page."""
    normalized_page = unwrap_wrapped_numbers(source_text) if source_text else None
    normalized_rows = [unwrap_wrapped_numbers(t) for t in row_texts] if row_texts is not None else None
    repaired = []
    for row_idx, original in enumerate(rows):
        row = list(original)
        row_evidence = (
            normalized_rows[row_idx]
            if (normalized_rows is not None and row_idx < len(normalized_rows))
            else normalized_page
        )
        for index in range(len(row) - 1):
            left = "" if row[index] is None else str(row[index]).strip()
            right = "" if row[index + 1] is None else str(row[index + 1]).strip()
            comma_match = re.fullmatch(r"([-−]?\d{1,3}(?:,\d{3})+\.\d)", left)
            plain_match = None if comma_match else re.fullmatch(r"([-−]?\d+\.\d)", left)
            match = comma_match or plain_match
            if not match:
                continue

            lone_digit = re.fullmatch(r"(\d)", right)
            continuation = None if lone_digit else re.fullmatch(r"(\d)\s+([-−]?\d[\d,.%％]*|/|—|-)", right)
            if not lone_digit and not continuation:
                continue

            spilled_digit = lone_digit.group(1) if lone_digit else continuation.group(1)
            candidate_merged = match.group(1) + spilled_digit

            if plain_match is not None:
                if row_evidence is None:
                    continue
                has_merged = bool(re.search(rf"(?<!\d){re.escape(candidate_merged)}(?!\d)", row_evidence))
                has_left = bool(re.search(rf"(?<!\d){re.escape(left)}(?!\d)", row_evidence))
                if not (has_merged and not has_left):
                    continue
            elif row_evidence is not None:
                # Require the merged monetary figure to exist in THIS row's text band
                # and the unmerged 1-decimal form NOT to appear standalone in this row.
                has_merged = bool(re.search(rf"(?<!\d){re.escape(candidate_merged)}(?!\d)", row_evidence))
                has_left = bool(re.search(rf"(?<!\d){re.escape(left)}(?!\d)", row_evidence))
                if not (has_merged and not has_left):
                    continue

            row[index] = candidate_merged
            row[index + 1] = "" if lone_digit else continuation.group(2)
        repaired.append(row)
    return repaired


def overlaps(rect: fitz.Rect, bbox: tuple[float, float, float, float]) -> bool:
    intersection = rect & fitz.Rect(bbox)
    intersection_area = max(0.0, intersection.width) * max(0.0, intersection.height)
    rect_area = max(0.0, rect.width) * max(0.0, rect.height)
    return not intersection.is_empty and intersection_area > rect_area * 0.25


def _find_page_tables(page: fitz.Page, *, tight: bool = False) -> tuple[list, str]:
    tolerance = 3 if tight else 6
    finder = page.find_tables(snap_tolerance=tolerance, join_tolerance=tolerance)
    if finder.tables:
        return sorted(finder.tables, key=lambda t: (t.bbox[1], t.bbox[0])), ("lines_tight" if tight else "lines")

    # Fallback for borderless / horizontal-rule-only financial tables (no vertical rules)
    finder = page.find_tables(
        vertical_strategy="text", horizontal_strategy="lines", snap_tolerance=6,
    )
    if finder.tables:
        return sorted(finder.tables, key=lambda t: (t.bbox[1], t.bbox[0])), "hlines_vtext"
    return [], "none"


def reconstruct_table_page(
    page: fitz.Page, tolerance: int = 6, *, tight: bool | None = None
) -> tuple[str, list[dict]]:
    use_tight = (tolerance <= 3) if tight is None else tight
    tables, strategy = _find_page_tables(page, tight=use_tight)
    elements: list[tuple[float, float, str]] = []
    for block in page.get_text("blocks", sort=True):
        rect = fitz.Rect(block[:4])
        text = str(block[4]).strip()
        if not text or rect.y0 < 45 or rect.y1 > page.rect.height - 35:
            continue
        if any(overlaps(rect, table.bbox) for table in tables):
            continue
        elements.append((round(rect.y0, 1), round(rect.x0, 1), re.sub(r"\n+", "\n", text)))
    page_words = page.get_text("words") or []
    table_info = []
    table_num = 0
    for table in tables:
        raw_rows = table.extract()
        row_texts: list[str] = []
        tx0, _, tx1, _ = table.bbox
        table_rows_meta = getattr(table, "rows", None) or []
        for idx in range(len(raw_rows)):
            if idx < len(table_rows_meta) and getattr(table_rows_meta[idx], "bbox", None):
                _, ry0, _, ry1 = table_rows_meta[idx].bbox
                words_in_row = [
                    w[4]
                    for w in page_words
                    if ((w[1] + w[3]) * 0.5) >= (ry0 - 2.0)
                    and ((w[1] + w[3]) * 0.5) <= (ry1 + 2.0)
                    and w[2] >= (tx0 - 5.0)
                    and w[0] <= (tx1 + 5.0)
                ]
                row_texts.append(" ".join(words_in_row))
            else:
                row_texts.append("")
        rows = repair_split_numeric_cells(raw_rows, row_texts=row_texts)
        markdown = table_markdown(rows)
        if not markdown:
            continue
        table_num += 1
        elements.append((round(table.bbox[1], 1), round(table.bbox[0], 1), f"### 表格 {table_num}\n\n{markdown}"))
        table_info.append({
            "table": table_num,
            "strategy": strategy,
            "rows": table.row_count,
            "columns": table.col_count,
            "bbox": [round(x, 2) for x in table.bbox],
        })
    elements.sort(key=lambda item: (item[0], item[1]))
    return "\n\n".join(text for _, _, text in elements), table_info


def block_markdown(blocks: list[dict], physical: int, image_prefix: str) -> str:
    lines = []
    for block in blocks:
        content = str(block.get("content", "")).strip()
        if block.get("type") == "image" and block.get("image_source"):
            target = quote(f"{image_prefix}{Path(str(block['image_source'])).name}", safe="/")
            content = f"![PDF page {physical}]({target})"
        if not content:
            continue
        if block.get("type") in {"doc_title", "paragraph_title"}:
            level = max(1, min(6, int(block.get("level", 2))))
            content = "#" * level + " " + content
        lines.append(content)
    return "\n\n".join(lines)


def find_missing_numbers_sign_aware(raw_pypdf_text: str, repaired_markdown: str) -> list[str]:
    """Compare financial numbers while preserving signs; only tolerate a sign mismatch
    for specific numeric tokens directly preceded by a detached minus-only line in raw pypdf text."""
    source = unwrap_wrapped_numbers(raw_pypdf_text)
    orig_signed = Counter(n.replace("−", "-") for n in NUMBERS.findall(source))
    rep_signed = Counter(n.replace("−", "-") for n in NUMBERS.findall(repaired_markdown))
    exact_missing = orig_signed - rep_signed
    if not exact_missing:
        return []

    # pypdf sometimes emits a narrow-column minus on its own line immediately above a specific
    # number (e.g. "-\n474,714.51"). Match per exact token & count rather than page-wide.
    detached_minus_tokens: Counter[str] = Counter()
    for match in re.finditer(
        r"(?:^|\n)\s*[-−–—]\s*\n\s*(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+\.\d+)(?!\d)",
        source,
    ):
        detached_minus_tokens[match.group(1)] += 1
    if not detached_minus_tokens:
        return list(exact_missing.elements())

    # Allow an unsigned token from pypdf to match an extra negative token in repaired_markdown
    # ONLY up to the number of times that exact token followed a detached minus line.
    rep_extra_neg = Counter(
        k[1:] for k, c in (rep_signed - orig_signed).items() if k.startswith("-") for _ in range(c)
    )
    remaining: list[str] = []
    for token, count in exact_missing.items():
        if not token.startswith("-") and rep_extra_neg[token] > 0 and detached_minus_tokens[token] > 0:
            matched = min(count, rep_extra_neg[token], detached_minus_tokens[token])
            rep_extra_neg[token] -= matched
            detached_minus_tokens[token] -= matched
            remaining.extend([token] * (count - matched))
        else:
            remaining.extend([token] * count)
    return remaining


def repair_document(
    pdf_path: Path,
    root: Path,
    table_pages: set[int],
    source_text_pages: set[int],
    tight_table_pages: set[int] | None = None,
) -> tuple[dict, int]:
    tight_pages = tight_table_pages or set()
    manifest = json.loads((root / "merge_manifest.json").read_text(encoding="utf-8"))
    total_pages = int(manifest["total_pages"])

    requested = table_pages | source_text_pages | tight_pages
    out_of_range = sorted(p for p in requested if p < 1 or p > total_pages)
    if out_of_range:
        raise ValueError(f"Page numbers out of range (1..{total_pages}): {out_of_range}")
    overlap = sorted(table_pages & source_text_pages)
    if overlap:
        raise ValueError(f"Pages cannot be in both --table-pages and --source-text-pages: {overlap}")
    invalid_tight = sorted(tight_pages - table_pages)
    if invalid_tight:
        raise ValueError(f"--tight-table-pages must be a subset of --table-pages: {invalid_tight}")

    pdf_text = PdfReader(pdf_path)
    if len(pdf_text.pages) != total_pages:
        raise ValueError(f"PDF page count ({len(pdf_text.pages)}) does not match manifest ({total_pages})")
    expected_sha = file_sha256(pdf_path)

    pdf_visual = fitz.open(pdf_path)
    try:
        page_data: dict[int, tuple[list[dict], str]] = {}
        for item in manifest["chunks"]:
            start, _ = map(int, item["pages"].split("-"))
            folder = root / item["folder"]
            record = json.loads((folder / "parse_record.json").read_text(encoding="utf-8"))
            if record.get("source_sha256") != expected_sha:
                raise ValueError(f"Source PDF SHA-256 mismatch for chunk: {folder.name}")
            pages = json.loads((folder / "structured_content.json").read_text(encoding="utf-8"))["pages"]
            prefix = f"chunks/{folder.name}/images/"
            for offset, page in enumerate(pages):
                page_data[start + offset] = (page["blocks"], prefix)

        output = ["# PDF 解析最终修复版", "",
                  "<!-- 已知注释缺漏按原 PDF 补回；复杂财务表格按 PDF 矢量边框重新抽取。 -->", ""]
        report_pages = []
        failures = []
        for physical in range(1, total_pages + 1):
            blocks, prefix = page_data[physical]
            output += [f"<!-- pdf_page={physical}; page_idx={physical - 1} -->", ""]
            if physical in table_pages:
                content, tables = reconstruct_table_page(
                    pdf_visual[physical - 1], tight=(physical in tight_pages)
                )
                method = "vector_table_reconstruction"
            else:
                content = block_markdown(blocks, physical, prefix)
                tables = []
                method = "mineru"
                if physical in source_text_pages:
                    content = unwrap_wrapped_numbers(pdf_text.pages[physical - 1].extract_text() or "").strip()
                    method = "native_pdf_text_fallback"
            output += [content, ""]
            if physical in source_text_pages | table_pages:
                raw_page_text = pdf_text.pages[physical - 1].extract_text() or ""
                missing = find_missing_numbers_sign_aware(raw_page_text, content)
                zero_tables = (physical in table_pages) and (len(tables) == 0)
                entry = {
                    "physical_page": physical,
                    "method": method,
                    "tables": tables,
                    "missing_numbers_after_repair": missing,
                }
                if zero_tables:
                    entry["tables_not_found"] = True
                report_pages.append(entry)
                if missing or zero_tables:
                    fail_item: dict[str, object] = {"physical_page": physical, "missing_numbers": missing}
                    if zero_tables:
                        fail_item["reason"] = "no_tables_detected"
                    failures.append(fail_item)
    finally:
        pdf_visual.close()

    final_md = root / "combined_repaired.md"
    final_md.write_text("\n".join(output), encoding="utf-8")
    source_ref = f"../../original/{pdf_path.name}" if (root.parent.parent / "original" / pdf_path.name).is_file() else pdf_path.name
    report = {
        "source_pdf": source_ref,
        "output": final_md.name,
        "repaired_pages": report_pages,
        "pages_with_remaining_number_gaps": failures,
        "status": "pass" if not failures else "needs_review",
    }
    (root / "table_repair_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    summary = ["# 表格与注释修复报告", "",
               f"状态：{'通过' if not failures else '仍需复核'}", "",
               "- 原 PDF 文字层回退页：" + (", ".join(map(str, sorted(source_text_pages))) or "无"),
               "- 矢量表格重建页：" + (", ".join(map(str, sorted(table_pages))) or "无"),
               f"- 修复后仍存在差异或未检出表格的页面：{', '.join(str(x['physical_page']) for x in failures) or '无'}", "",
               "复杂表格使用通用列名（列1、列2……），原表的多层表头作为前几行保留；空单元格表示原 PDF 中的合并单元格。"]
    (root / "table_repair_summary.md").write_text("\n".join(summary), encoding="utf-8")
    return report, (2 if failures else 0)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Repair confirmed note and table omissions in a chunked MinerU result"
    )
    parser.add_argument("pdf", type=Path, help="Original PDF file")
    parser.add_argument("result", type=Path, help="Chunked MinerU output directory containing merge_manifest.json")
    parser.add_argument("--table-pages", default="",
                        help="Physical PDF pages (comma/range, e.g. 89,138 or 291-292) for vector table reconstruction")
    parser.add_argument("--source-text-pages", default="",
                        help="Physical PDF pages (comma/range) replaced with native PDF text fallback")
    parser.add_argument("--tight-table-pages", default="",
                        help="Subset of --table-pages using tighter PyMuPDF row tolerance")
    args = parser.parse_args()

    table_pages = parse_page_set(args.table_pages)
    source_text_pages = parse_page_set(args.source_text_pages)
    tight_table_pages = parse_page_set(args.tight_table_pages)
    if not table_pages and not source_text_pages:
        parser.error("At least one of --table-pages or --source-text-pages must be specified")

    report, exit_code = repair_document(
        args.pdf.resolve(),
        args.result.resolve(),
        table_pages=table_pages,
        source_text_pages=source_text_pages,
        tight_table_pages=tight_table_pages,
    )
    print(json.dumps({
        "output": report["output"],
        "status": report["status"],
        "remaining_pages": [x["physical_page"] for x in report["pages_with_remaining_number_gaps"]],
    }, ensure_ascii=False))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
