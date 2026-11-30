"""C001 prospectus example wrapper around the generic repair_mineru_output tool.

For general PDFs, call ..\repair_mineru_output.py directly with explicit
--table-pages and --source-text-pages arguments.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

PROJECT = Path(__file__).resolve().parent.parent
if str(PROJECT) not in sys.path:
    sys.path.insert(0, str(PROJECT))

from repair_mineru_output import parse_page_set, repair_document

C001_DEFAULT_NOTE_PAGES = {81, 235, 326}
C001_DEFAULT_TABLE_PAGES = {291, 292, 296, 300, 304, 310, 313, 331, 333}
C001_DEFAULT_TIGHT_PAGES = {313}


def main() -> int:
    parser = argparse.ArgumentParser(
        description="C001 prospectus repair example (delegates to repair_mineru_output.py)"
    )
    parser.add_argument("pdf", type=Path)
    parser.add_argument("result", type=Path)
    parser.add_argument("--table-pages", default=None,
                        help="Physical PDF pages whose vector tables should be reconstructed")
    parser.add_argument("--source-text-pages", default=None,
                        help="Physical PDF pages replaced with native PDF text")
    parser.add_argument("--tight-table-pages", default=None,
                        help="Subset of --table-pages using tighter tolerance (3 instead of 6)")
    args = parser.parse_args()

    using_defaults = args.table_pages is None and args.source_text_pages is None
    if using_defaults:
        print(
            "Note: using C001 prospectus default pages. For other PDFs, call repair_mineru_output.py "
            "with explicit --table-pages / --source-text-pages.",
            file=sys.stderr,
        )
        table_pages = set(C001_DEFAULT_TABLE_PAGES)
        source_text_pages = set(C001_DEFAULT_NOTE_PAGES)
        tight_pages = set(C001_DEFAULT_TIGHT_PAGES)
    else:
        table_pages = parse_page_set(args.table_pages or "")
        source_text_pages = parse_page_set(args.source_text_pages or "")
        tight_pages = parse_page_set(args.tight_table_pages or "")

    report, exit_code = repair_document(
        args.pdf.resolve(),
        args.result.resolve(),
        table_pages=table_pages,
        source_text_pages=source_text_pages,
        tight_table_pages=tight_pages,
    )
    print(json.dumps({
        "output": report["output"],
        "status": report["status"],
        "remaining_pages": [x["physical_page"] for x in report["pages_with_remaining_number_gaps"]],
    }, ensure_ascii=False))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
