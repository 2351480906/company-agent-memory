"""Audit an existing chunked MinerU result without running MinerU."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path
from urllib.parse import unquote

from pypdf import PdfReader

MD_IMAGE_LINK = re.compile(r"!\[[^\]]*\]\(([^)]+)\)")
HTML_IMG_SRC = re.compile(r"""<img\b[^>]*\bsrc=["']([^"']+)["']""", re.IGNORECASE)
FINAL_MD_PRIORITY = ("combined_ocr_cleaned.md", "combined_repaired.md", "combined.md")


def file_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def select_final_markdown(root: Path) -> Path | None:
    for name in FINAL_MD_PRIORITY:
        candidate = root / name
        if candidate.is_file():
            return candidate
    return None


def find_broken_image_links(markdown_text: str, root: Path) -> list[str]:
    broken: list[str] = []
    for raw_target in MD_IMAGE_LINK.findall(markdown_text):
        target = raw_target.strip()
        # Angle-bracket wrapped destinations <path with spaces> are valid CommonMark;
        # bare destinations containing whitespace break CommonMark/GFM renderers.
        angle_wrapped = target.startswith("<") and target.endswith(">")
        if angle_wrapped:
            target = target[1:-1]
        elif any(ch.isspace() for ch in target):
            broken.append(f"unescaped_space:{raw_target}")
            continue
        clean = target.split("#", 1)[0].split("?", 1)[0]
        if clean.startswith(("http://", "https://", "data:")):
            continue
        resolved = unquote(clean)
        if not (root / resolved).is_file():
            broken.append(raw_target)

    for raw_src in HTML_IMG_SRC.findall(markdown_text):
        clean = raw_src.split("#", 1)[0].split("?", 1)[0]
        if clean.startswith(("http://", "https://", "data:")):
            continue
        resolved = unquote(clean)
        if not (root / resolved).is_file():
            broken.append(raw_src)
    return broken


def main() -> int:
    parser = argparse.ArgumentParser(description="Audit chunk coverage, records, links, and QA findings")
    parser.add_argument("pdf", type=Path)
    parser.add_argument("result", type=Path)
    parser.add_argument("--false-positive-pages", default="",
                        help="Visually confirmed false-positive physical pages, comma separated")
    args = parser.parse_args()
    pdf = args.pdf.resolve()
    root = args.result.resolve()
    ignored = {int(x.strip()) for x in args.false_positive_pages.split(",") if x.strip()}
    manifest = json.loads((root / "merge_manifest.json").read_text(encoding="utf-8"))
    quality = json.loads((root / "quality_report.json").read_text(encoding="utf-8"))
    expected_hash = file_hash(pdf)
    actual_pdf_pages = len(PdfReader(pdf).pages)
    errors: list[str] = []
    all_pages: list[int] = []
    page_data: list[tuple[int, list[dict], str]] = []

    if actual_pdf_pages != int(manifest["total_pages"]):
        errors.append(
            f"source PDF page count ({actual_pdf_pages}) != manifest total_pages ({manifest['total_pages']})"
        )

    for item in manifest["chunks"]:
        start, end = map(int, item["pages"].split("-"))
        folder = root / item["folder"]
        record = json.loads((folder / "parse_record.json").read_text(encoding="utf-8"))
        structured = json.loads((folder / "structured_content.json").read_text(encoding="utf-8"))
        pages = structured["pages"]
        if record.get("source_sha256") != expected_hash:
            errors.append(f"source hash mismatch: {folder.name}")
        if record.get("pages") != f"{start}-{end}":
            errors.append(f"page range mismatch: {folder.name}")
        if record.get("tier") != manifest["tier"] or record.get("ocr_mode") != manifest["ocr_mode"]:
            errors.append(f"parse mode mismatch: {folder.name}")
        if len(pages) != end - start + 1:
            errors.append(f"structured page count mismatch: {folder.name}")
        indices = [p.get("page_idx") for p in pages]
        original = list(range(start - 1, end))
        local = list(range(end - start + 1))
        if indices not in (original, local):
            errors.append(f"unexpected page_idx sequence: {folder.name}")
        for offset, page in enumerate(pages):
            physical = start + offset
            all_pages.append(physical)
            page_data.append((physical, page["blocks"], f"chunks/{folder.name}/images/"))

    expected_pages = list(range(1, actual_pdf_pages + 1))
    if all_pages != expected_pages:
        errors.append("chunks do not cover every physical page exactly once and in order")

    markdown_candidate = select_final_markdown(root)
    if markdown_candidate is None:
        errors.append("no combined Markdown file found")
        broken_links: list[str] = []
    else:
        combined = markdown_candidate.read_text(encoding="utf-8")
        broken_links = find_broken_image_links(combined, root)
        if broken_links:
            errors.append(f"{len(broken_links)} broken local Markdown image links in {markdown_candidate.name}")

    findings = quality["findings"]
    confirmed = [x for x in findings if x["physical_page"] not in ignored]
    false_positives = [x for x in findings if x["physical_page"] in ignored]
    boundary_pages = {n for pair in manifest.get("boundary_review_pages", []) for n in pair}
    boundary_findings = [x["physical_page"] for x in confirmed if x["physical_page"] in boundary_pages]

    source_ref = f"../../original/{pdf.name}" if (root.parent.parent / "original" / pdf.name).is_file() else pdf.name
    report = {
        "source_pdf": source_ref,
        "result_dir": root.name,
        "audited_markdown": markdown_candidate.name if markdown_candidate else None,
        "status": ("structural_errors" if errors else
                   "pass_with_content_fallbacks" if confirmed else "pass"),
        "structural_errors": errors,
        "chunks": len(manifest["chunks"]),
        "covered_pages": len(all_pages),
        "broken_image_links": broken_links,
        "confirmed_content_issue_pages": [x["physical_page"] for x in confirmed],
        "visually_confirmed_false_positive_pages": [x["physical_page"] for x in false_positives],
        "boundary_issue_pages": boundary_findings,
    }
    (root / "audit_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    flagged = {x["physical_page"] for x in confirmed}
    hybrid_source_path = root / "combined_hybrid_review.md"
    if hybrid_source_path.is_file():
        source_hybrid = hybrid_source_path.read_text(encoding="utf-8")
        fallback_sections = {}
        markers = list(re.finditer(r"<!-- pdf_page=(\d+); page_idx=\d+ -->", source_hybrid))
        for i, marker in enumerate(markers):
            number = int(marker.group(1))
            end = markers[i + 1].start() if i + 1 < len(markers) else len(source_hybrid)
            fallback_sections[number] = source_hybrid[marker.start():end].strip()

        verified = ["# PDF 解析核验版", "",
                    "<!-- 已确认缺漏页采用原 PDF 文字层；视觉确认的假警报保留 MinerU 内容。 -->", ""]
        for physical, blocks, prefix in page_data:
            if physical in flagged and physical in fallback_sections:
                verified += [fallback_sections[physical], ""]
                continue
            verified += [f"<!-- pdf_page={physical}; page_idx={physical - 1} -->", ""]
            for block in blocks:
                content = str(block.get("content", "")).strip()
                if block.get("type") == "image" and block.get("image_source"):
                    content = f"![PDF page {physical}]({prefix}{Path(str(block['image_source'])).name})"
                if content:
                    verified += [content, ""]
        (root / "combined_hybrid_verified.md").write_text("\n".join(verified), encoding="utf-8")

    confirmed_label = ", ".join(map(str, report["confirmed_content_issue_pages"])) or "无"
    fp_label = ", ".join(map(str, report["visually_confirmed_false_positive_pages"])) or "无"
    boundary_label = ", ".join(map(str, boundary_findings)) or "无"
    audited_label = markdown_candidate.name if markdown_candidate else "无"
    lines = [f"# {pdf.name} 分块解析审计（{manifest['tier']} / {manifest['ocr_mode']}）", "",
             f"- 结构检查：{'通过' if not errors else '未通过'}",
             f"- 审计对象：`{audited_label}`",
             f"- 分段：{len(manifest['chunks'])} 个；覆盖：{len(all_pages)} / {actual_pdf_pages} 页",
             f"- 失效图片链接：{len(broken_links)}",
             f"- 确认内容缺漏页：{confirmed_label}",
             f"- 视觉确认假警报页：{fp_label}",
             f"- 分段边界上的缺漏页：{boundary_label}", "",
             "原始分段产物未修改。若存在确认内容缺漏页，需按版式执行 `repair_mineru_output.py` 或人工视觉精校。", "",
             "## 已确认缺漏", ""]
    if confirmed:
        lines += ["| PDF 物理页 | 原解析缺少的数字 |", "| --- | --- |"]
        for item in confirmed:
            lines.append(f"| {item['physical_page']} | {'、'.join(item['missing_numbers']) or '文字/版面异常'} |")
    else:
        lines.append("无。")
    if false_positives:
        lines += ["", "## 假警报", ""]
        for item in false_positives:
            lines.append(f"- 第 {item['physical_page']} 页：PDF 文字层断行产生数字片段；视觉核对原页后排除。")
    if boundary_findings:
        boundary_note = (
            f"所有分段按物理页连续覆盖。第 {boundary_label} 页位于分段边界且存在确认缺漏，"
            "已纳入修复/核验范围；其他边界页未触发数字缺漏，但跨页表格在 Markdown 中仍可能分成两张表。"
        )
    else:
        boundary_note = (
            "所有分段按物理页连续覆盖，分段边界页未触发数字缺漏；"
            "如存在跨页表格，在 Markdown 中仍可能拆分为两张表。"
        )
    lines += ["", "## 分段边界", "", boundary_note]
    if errors:
        lines += ["", "## 结构错误", ""] + [f"- {x}" for x in errors]
    (root / "audit_summary.md").write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
