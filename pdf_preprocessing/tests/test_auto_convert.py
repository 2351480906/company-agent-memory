r"""Tests for automatic PDF deduplication index, immutable archiving, and FastAPI service hardening."""

from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from fastapi import HTTPException
from starlette.datastructures import UploadFile

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import auto_convert_pdf as acp
import pdf_ingest_server as srv


class TestAutoConvertAndIngestService(unittest.TestCase):
    def test_dataset_index_covers_all_25_normalized_documents(self) -> None:
        acp.invalidate_index_cache()
        entries = acp.build_dataset_index(acp.DEFAULT_DATASET_ROOT)
        self.assertEqual(len(entries), 25)
        companies = sorted({e.company_id for e in entries})
        self.assertEqual(companies, ["C001", "C002", "C003", "C004"])

    def test_convert_or_reuse_hits_cache_by_sha256_without_running_mineru(self) -> None:
        c2_007 = acp.DEFAULT_DATASET_ROOT / "data/Enterprise_Dataset/C002/original/C002_item_007.pdf"
        res = acp.convert_or_reuse_pdf(c2_007, acp.DEFAULT_DATASET_ROOT, company_id="C002")
        self.assertTrue(res["cache_hit"])
        self.assertEqual(res["status"], "reused")
        self.assertEqual(res["company_id"], "C002")
        self.assertEqual(res["markdown_name"], "combined_ocr_cleaned.md")
        self.assertIn("3,220.63万元", res["markdown"])
        self.assertIn("谭新红", res["markdown"])

    def test_company_scoped_dedup_isolates_companies(self) -> None:
        c3_003 = acp.DEFAULT_DATASET_ROOT / "data/Enterprise_Dataset/C003/original/C003_doc_003_二元酸项目投产公告.pdf"
        digest = acp.sha256_file(c3_003)
        self.assertIsNotNone(acp.find_existing_by_sha256(digest, acp.DEFAULT_DATASET_ROOT, company_id="C003"))
        self.assertIsNone(acp.find_existing_by_sha256(digest, acp.DEFAULT_DATASET_ROOT, company_id="C001"))

    def test_immutable_archive_prevents_same_name_overwrite(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            orig_dir = root / "original"
            pdf_2024 = root / "2024.pdf"
            pdf_2025 = root / "2025.pdf"
            pdf_2024.write_bytes(b"%PDF-1.4 content-2024")
            pdf_2025.write_bytes(b"%PDF-1.4 content-2025")
            h1 = acp.sha256_file(pdf_2024)
            h2 = acp.sha256_file(pdf_2025)

            p1 = acp.archive_pdf_immutably(pdf_2024, orig_dir, "年度报告", h1)
            p2 = acp.archive_pdf_immutably(pdf_2025, orig_dir, "年度报告", h2)
            self.assertNotEqual(p1, p2)
            self.assertEqual(p1.read_bytes(), b"%PDF-1.4 content-2024")
            self.assertEqual(p2.read_bytes(), b"%PDF-1.4 content-2025")

    def test_unvalidated_deliverable_excluded_from_index(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ds = Path(tmp)
            pd = ds / "data/Enterprise_Dataset/C099/parsed_chunked/doc_flash"
            chunk = pd / "chunks/doc__pages_1to1__flash_txt"
            chunk.mkdir(parents=True)
            (chunk / "parse_record.json").write_text(json.dumps({"source_sha256": "a" * 64}), encoding="utf-8")
            (pd / "merge_manifest.json").write_text(json.dumps({
                "source_pdf": "doc.pdf", "total_pages": 1, "tier": "flash", "ocr_mode": "txt",
                "chunks": [{"pages": "1-1", "folder": "chunks/doc__pages_1to1__flash_txt"}],
            }), encoding="utf-8")
            (pd / "combined.md").write_text("# Doc\n", encoding="utf-8")
            # Missing audit_report.json -> must NOT be indexed
            self.assertEqual(acp.build_dataset_index(ds, use_cache=False), [])
            # Failed structural audit -> must NOT be indexed
            (pd / "audit_report.json").write_text(json.dumps({
                "audited_markdown": "combined.md",
                "structural_errors": ["broken"],
                "broken_image_links": [],
                "confirmed_content_issue_pages": [],
            }), encoding="utf-8")
            self.assertEqual(acp.build_dataset_index(ds, use_cache=False), [])

    def test_server_bind_config_and_queue_limits_and_ttl(self) -> None:
        srv.validate_bind_config("127.0.0.1", None)
        with self.assertRaises(RuntimeError):
            srv.validate_bind_config("0.0.0.0", None)
        with self.assertRaises(RuntimeError):
            srv.validate_bind_config("0.0.0.0", "short")
        srv.validate_bind_config("0.0.0.0", "0123456789abcdef")

        # Streaming size limit rejects oversized upload with 413
        with mock.patch.object(srv, "MAX_UPLOAD_BYTES", 32):
            oversized = UploadFile(file=io.BytesIO(b"%PDF-1.4 " + b"x" * 100), filename="big.pdf")
            with self.assertRaises(HTTPException) as exc:
                srv.upload_pdf(file=oversized, company_id=None)
            self.assertEqual(exc.exception.status_code, 413)

        # Bounded queue returns 429 when full; expired terminal jobs are pruned
        with srv._JOBS_LOCK:
            orig_jobs = dict(srv._JOBS)
            srv._JOBS.clear()
            for i in range(srv.MAX_PENDING_JOBS):
                srv._JOBS[f"pending_{i}"] = {"status": "queued", "updated_at": time.time()}
            srv._JOBS["old_done"] = {"status": "completed", "updated_at": time.time() - srv.JOB_TTL_SECONDS - 10}
        try:
            novel_pdf = UploadFile(file=io.BytesIO(b"%PDF-1.4 novel-unique-bytes-queue-test"), filename="new.pdf")
            with self.assertRaises(HTTPException) as qfull:
                srv.upload_pdf(file=novel_pdf, company_id=None)
            self.assertEqual(qfull.exception.status_code, 429)
            with srv._JOBS_LOCK:
                self.assertNotIn("old_done", srv._JOBS)
        finally:
            with srv._JOBS_LOCK:
                srv._JOBS.clear()
                srv._JOBS.update(orig_jobs)

    def test_background_job_distinguishes_timeout_and_needs_review(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            t1 = Path(tmp) / "t1.pdf"
            t2 = Path(tmp) / "t2.pdf"
            t1.write_bytes(b"%PDF-1.4 timeout")
            t2.write_bytes(b"%PDF-1.4 review")
            with srv._JOBS_LOCK:
                srv._JOBS["j_timeout"] = {"job_id": "j_timeout", "status": "queued", "updated_at": time.time()}
                srv._JOBS["j_review"] = {"job_id": "j_review", "status": "queued", "updated_at": time.time()}
            try:
                with mock.patch.object(acp, "convert_or_reuse_pdf", side_effect=TimeoutError("MinerU timed out")):
                    srv._run_background_conversion("j_timeout", t1, "t1.pdf", None)
                self.assertEqual(srv.get_job("j_timeout")["status"], "timeout")
                self.assertFalse(t1.exists())

                with mock.patch.object(acp, "convert_or_reuse_pdf", return_value={"status": "needs_review", "message": "review needed"}):
                    srv._run_background_conversion("j_review", t2, "t2.pdf", None)
                self.assertEqual(srv.get_job("j_review")["status"], "needs_review")
                self.assertFalse(t2.exists())
            finally:
                with srv._JOBS_LOCK:
                    srv._JOBS.pop("j_timeout", None)
                    srv._JOBS.pop("j_review", None)

    def test_fastapi_routes_upload_dedup_and_security(self) -> None:
        route_paths = {getattr(r, "path", "") for r in srv.app.routes}
        self.assertTrue(
            {"/api/pdf/health", "/api/pdf/index", "/api/pdf/upload", "/api/pdf/jobs/{job_id}", "/api/pdf/markdown"}
            <= route_paths
        )

        health = srv.health()
        self.assertEqual(health["status"], "ok")
        self.assertEqual(health["indexed_count"], 25)

        idx = srv.list_index()
        self.assertEqual(idx["count"], 25)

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

        with self.assertRaises(HTTPException) as bad_ext:
            srv.upload_pdf(file=UploadFile(file=io.BytesIO(b"hello"), filename="notes.txt"), company_id=None)
        self.assertEqual(bad_ext.exception.status_code, 400)

        with self.assertRaises(HTTPException) as fake_pdf:
            srv.upload_pdf(file=UploadFile(file=io.BytesIO(b"not a pdf"), filename="fake.pdf"), company_id=None)
        self.assertEqual(fake_pdf.exception.status_code, 400)

        with self.assertRaises(HTTPException) as trav:
            srv.read_markdown(path="../PROJECT_HANDOVER.md")
        self.assertEqual(trav.exception.status_code, 404)


if __name__ == "__main__":
    unittest.main()
