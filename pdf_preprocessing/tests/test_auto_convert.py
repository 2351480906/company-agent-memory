r"""Tests for automatic PDF deduplication index and FastAPI upload/reuse service."""

from __future__ import annotations

import io
import json
import sys
import unittest
from pathlib import Path

from fastapi import HTTPException
from starlette.datastructures import UploadFile

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import auto_convert_pdf as acp
import pdf_ingest_server as srv


class TestAutoConvertAndIngestService(unittest.TestCase):
    def test_dataset_index_covers_all_25_normalized_documents(self) -> None:
        entries = acp.build_dataset_index(acp.DEFAULT_DATASET_ROOT)
        self.assertEqual(len(entries), 25)
        companies = sorted({e.company_id for e in entries})
        self.assertEqual(companies, ["C001", "C002", "C003", "C004"])

    def test_convert_or_reuse_hits_cache_by_sha256_without_running_mineru(self) -> None:
        c2_007 = acp.DEFAULT_DATASET_ROOT / "data/Enterprise_Dataset/C002/original/C002_item_007.pdf"
        res = acp.convert_or_reuse_pdf(c2_007, acp.DEFAULT_DATASET_ROOT)
        self.assertTrue(res["cache_hit"])
        self.assertEqual(res["status"], "reused")
        self.assertEqual(res["company_id"], "C002")
        self.assertEqual(res["markdown_name"], "combined_ocr_cleaned.md")
        self.assertIn("3,220.63万元", res["markdown"])
        self.assertIn("谭新红", res["markdown"])

    def test_fastapi_routes_upload_dedup_and_security(self) -> None:
        # Verify FastAPI app exposes all expected routes
        route_paths = {getattr(r, "path", "") for r in srv.app.routes}
        self.assertTrue({"/api/pdf/health", "/api/pdf/index", "/api/pdf/upload", "/api/pdf/jobs/{job_id}", "/api/pdf/markdown"} <= route_paths)

        health = srv.health()
        self.assertEqual(health["status"], "ok")
        self.assertEqual(health["indexed_count"], 25)

        idx = srv.list_index()
        self.assertEqual(idx["count"], 25)

        # Upload an existing PDF under an arbitrary filename -> must reuse by SHA-256
        sample_pdf = acp.DEFAULT_DATASET_ROOT / "data/Enterprise_Dataset/C003/original/C003_doc_003_二元酸项目投产公告.pdf"
        upload = UploadFile(file=io.BytesIO(sample_pdf.read_bytes()), filename="user_renamed_copy.pdf")
        resp = srv.upload_pdf(file=upload, company_id=None)
        self.assertEqual(resp.status_code, 200)
        body = json.loads(resp.body.decode("utf-8"))
        self.assertTrue(body["cache_hit"])
        self.assertEqual(body["status"], "reused")
        self.assertEqual(body["company_id"], "C003")
        self.assertEqual(body["pages"], 1)
        self.assertIn("二元酸", body["markdown"])

        # Reject non-PDF extension and fake PDF bytes
        with self.assertRaises(HTTPException) as bad_ext:
            srv.upload_pdf(file=UploadFile(file=io.BytesIO(b"hello"), filename="notes.txt"), company_id=None)
        self.assertEqual(bad_ext.exception.status_code, 400)

        with self.assertRaises(HTTPException) as fake_pdf:
            srv.upload_pdf(file=UploadFile(file=io.BytesIO(b"not a pdf"), filename="fake.pdf"), company_id=None)
        self.assertEqual(fake_pdf.exception.status_code, 400)

        # Reject path traversal on /api/pdf/markdown
        with self.assertRaises(HTTPException) as trav:
            srv.read_markdown(path="../PROJECT_HANDOVER.md")
        self.assertEqual(trav.exception.status_code, 404)


if __name__ == "__main__":
    unittest.main()
