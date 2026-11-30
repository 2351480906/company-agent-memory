"""Inspect a PDF and print a reusable MinerU command without running MinerU."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path


def ps_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def main() -> int:
    parser = argparse.ArgumentParser(description="Classify a PDF and prepare the recommended local command")
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--chunk-size", type=int, default=50)
    parser.add_argument("--output-dir", type=Path)
    args = parser.parse_args()
    pdf = args.pdf.resolve()
    base_dir = pdf.parent.parent if pdf.parent.name.lower() == "original" else pdf.parent
    report = base_dir / "derived" / f"{pdf.stem}.text_layer_report.json"
    subprocess.run([sys.executable, str(Path(__file__).with_name("inspect_pdf_text_layer.py")),
                    str(pdf), "--output", str(report)], check=True)
    data = json.loads(report.read_text(encoding="utf-8"))
    rec = data["recommended_parse"]
    is_scanned = rec["tier"] == "standard" and rec["ocr_mode"] == "ocr"
    dir_suffix = f"{rec['tier']}_{rec['ocr_mode']}" if is_scanned else rec["tier"]
    output = (args.output_dir or (base_dir / "parsed_chunked" / f"{pdf.stem}_{dir_suffix}")).resolve()
    dml_flag = " -UseDirectML" if is_scanned else ""
    command = (
        "powershell -NoProfile -ExecutionPolicy Bypass -File .\\run_mineru_chunked.ps1 `\n"
        f"  -InputPath {ps_quote(str(pdf))} `\n"
        f"  -ChunkSize {args.chunk_size} -Tier {rec['tier']} -OcrMode {rec['ocr_mode']}{dml_flag} `\n"
        f"  -OutputDir {ps_quote(str(output))}"
    )
    source_ref = f"../original/{pdf.name}" if pdf.parent.name.lower() == "original" else pdf.name
    job = {"source_pdf": source_ref, "classification_report": report.name,
           "classification": data["classification"], "recommended_command": command,
           "note": "Command is prepared only; MinerU was not run."}
    job_path = report.with_name(pdf.stem + ".mineru_job.json")
    job_path.write_text(json.dumps(job, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\nRecommended command (MinerU has NOT been run):\n")
    print(command)
    print(f"\nJob record: {job_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
