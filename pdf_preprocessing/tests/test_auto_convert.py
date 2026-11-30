r"""Standalone unit tests + optional real-dataset integration tests for auto_convert_pdf & pdf_ingest_server.

Standalone unit tests run with ZERO dependency on the external `dataset_files/` branch,
using synthetic temporary PDFs, manifests, audit reports, two-process concurrency checks,
and real HTTP requests through FastAPI's `TestClient` (ASGI middleware + Depends auth).
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import auto_convert_pdf as acp
import pdf_ingest_server as srv


def _make_minimal_pdf_bytes(text: str = "Synthetic Test PDF") -> bytes:
    import fitz

    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


def _create_synthetic_deliverable(
    dataset_root: Path,
    *,
    company_id: str = "C099",
    stem: str = "sample_report",
    pdf_bytes: bytes | None = None,
    final_md_name: str = "combined.md",
    md_text: str = "# Synthetic Report\n\nContent 12,345.67\n",
    audit_report: dict | None = None,
    table_repair_report: dict | None = None,
    ocr_report: dict | None = None,
    with_ocr_proofread: bool = False,
) -> tuple[Path, Path, str]:
    """Create a complete synthetic Enterprise_Dataset entry for standalone unit tests."""
    raw = pdf_bytes if pdf_bytes is not None else _make_minimal_pdf_bytes(f"Report {company_id} {stem}")
    digest = hashlib.sha256(raw).hexdigest()

    group_dir = dataset_root / "data" / "Enterprise_Dataset" / company_id
    orig_dir = group_dir / "original"
    orig_dir.mkdir(parents=True, exist_ok=True)
    orig_pdf = orig_dir / f"{stem}_{digest}.pdf"
    orig_pdf.write_bytes(raw)

    pd = group_dir / "parsed_chunked" / f"{stem}_{digest}_flash"
    chunk = pd / "chunks" / f"{stem}__pages_1to1__flash_txt"
    chunk.mkdir(parents=True, exist_ok=True)
    (chunk / "parse_record.json").write_text(
        json.dumps({"source_pdf": orig_pdf.name, "source_sha256": digest}),
        encoding="utf-8",
    )
    (pd / "merge_manifest.json").write_text(
        json.dumps({
            "source_pdf": f"../../original/{orig_pdf.name}",
            "total_pages": 1,
            "tier": "flash",
            "ocr_mode": "ocr" if final_md_name == "combined_ocr_cleaned.md" else "txt",
            "chunks": [{"pages": "1-1", "folder": f"chunks/{chunk.name}"}],
        }),
        encoding="utf-8",
    )
    (pd / final_md_name).write_text(md_text, encoding="utf-8")

    if audit_report is not None:
        (pd / "audit_report.json").write_text(json.dumps(audit_report), encoding="utf-8")
    else:
        (pd / "audit_report.json").write_text(
            json.dumps({
                "audited_markdown": final_md_name,
                "structural_errors": [],
                "broken_image_links": [],
                "confirmed_content_issue_pages": [],
            }),
            encoding="utf-8",
        )
    if table_repair_report is not None:
        (pd / "table_repair_report.json").write_text(json.dumps(table_repair_report), encoding="utf-8")
    if ocr_report is not None:
        (pd / "ocr_repetition_cleanup_report.json").write_text(json.dumps(ocr_report), encoding="utf-8")
    if with_ocr_proofread:
        (pd / "ocr_proofread_summary.md").write_text("# Proofread OK\n", encoding="utf-8")
    return orig_pdf, pd, digest


def _real_dataset_root() -> Path:
    return Path(os.environ.get("PDF_DATASET_ROOT", str(acp.DEFAULT_DATASET_ROOT))).resolve()


def _real_dataset_available() -> bool:
    root = _real_dataset_root()
    return (root / "data" / "Enterprise_Dataset" / "C001").is_dir()


class TestAutoConvertAndIngestUnit(unittest.TestCase):
    """100% standalone unit tests — require no external dataset_files/ checkout."""

    def test_immutable_archive_uses_full_sha256_and_prevents_overwrite(self) -> None:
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
            self.assertEqual(p1.name, f"年度报告_{h1}.pdf")
            self.assertEqual(p2.name, f"年度报告_{h2}.pdf")
            self.assertEqual(p1.read_bytes(), b"%PDF-1.4 content-2024")
            self.assertEqual(p2.read_bytes(), b"%PDF-1.4 content-2025")
            # Rejects truncated hashes
            with self.assertRaises(ValueError):
                acp.archive_pdf_immutably(pdf_2024, orig_dir, "年度报告", h1[:12])

    def test_two_independent_processes_archive_same_pdf_concurrently(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            orig_dir = root / "original"
            src_pdf = root / "concurrent.pdf"
            src_pdf.write_bytes(_make_minimal_pdf_bytes("Concurrent archive test") * 50)
            digest = acp.sha256_file(src_pdf)

            worker = (
                "import sys; from pathlib import Path; "
                f"sys.path.insert(0, {str(PROJECT_ROOT)!r}); "
                "import auto_convert_pdf as acp; "
                f"out = acp.archive_pdf_immutably(Path({str(src_pdf)!r}), Path({str(orig_dir)!r}), 'doc', {digest!r}); "
                "print(out.name)"
            )
            p1 = subprocess.Popen([sys.executable, "-c", worker], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            p2 = subprocess.Popen([sys.executable, "-c", worker], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            o1, e1 = p1.communicate(timeout=30)
            o2, e2 = p2.communicate(timeout=30)
            self.assertEqual(p1.returncode, 0, msg=e1)
            self.assertEqual(p2.returncode, 0, msg=e2)
            self.assertEqual(o1.strip(), f"doc_{digest}.pdf")
            self.assertEqual(o2.strip(), f"doc_{digest}.pdf")
            # No stray temp files remain
            self.assertEqual(list(orig_dir.glob("*.tmp")), [])
            self.assertEqual(acp.sha256_file(orig_dir / f"doc_{digest}.pdf"), digest)

    def test_index_cache_invalidation_source_hash_check_and_company_scope(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ds = Path(tmp)
            orig_bytes = _make_minimal_pdf_bytes("Report C010 original AAAA")
            orig_pdf, pd, digest = _create_synthetic_deliverable(
                ds, company_id="C010", stem="report", pdf_bytes=orig_bytes
            )
            acp.invalidate_index_cache(ds)

            # Validated deliverable indexed and company-scoped
            entries = acp.build_dataset_index(ds, use_cache=True)
            self.assertEqual(len(entries), 1)
            self.assertIsNotNone(acp.find_existing_by_sha256(digest, ds, company_id="C010"))
            self.assertIsNone(acp.find_existing_by_sha256(digest, ds, company_id="C099"))

            # Adversarial R3-01 test 1: replace parse_record.json with SAME SIZE & RESTORED mtime
            rec = next((pd / "chunks").iterdir()) / "parse_record.json"
            orig_rec_text = rec.read_text(encoding="utf-8")
            rec_st = rec.stat()
            tampered_rec_text = orig_rec_text.replace(digest, "f" * 64)
            self.assertEqual(len(tampered_rec_text.encode("utf-8")), rec_st.st_size)
            rec.write_text(tampered_rec_text, encoding="utf-8")
            os.utime(rec, ns=(rec_st.st_atime_ns, rec_st.st_mtime_ns))
            self.assertEqual(acp.build_dataset_index(ds, use_cache=True), [])

            # Restore parse_record.json
            rec.write_text(orig_rec_text, encoding="utf-8")
            self.assertEqual(len(acp.build_dataset_index(ds, use_cache=True)), 1)

            # Adversarial R3-01 test 2: replace archived PDF with SAME BYTE LENGTH & RESTORED nanosecond mtime
            pdf_st = orig_pdf.stat()
            same_size_tampered = bytearray(orig_bytes)
            same_size_tampered[-1] = (same_size_tampered[-1] + 1) % 256
            self.assertEqual(len(same_size_tampered), pdf_st.st_size)
            orig_pdf.write_bytes(bytes(same_size_tampered))
            os.utime(orig_pdf, ns=(pdf_st.st_atime_ns, pdf_st.st_mtime_ns))
            self.assertEqual(orig_pdf.stat().st_size, pdf_st.st_size)
            self.assertEqual(orig_pdf.stat().st_mtime_ns, pdf_st.st_mtime_ns)
            self.assertEqual(acp.build_dataset_index(ds, use_cache=True), [])

    def test_unified_qa_gate_across_all_final_markdown_types(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ds = Path(tmp)
            # 1) combined_repaired.md with an UNCOVERED confirmed_content_issue_page -> excluded
            _, pd_rep, _ = _create_synthetic_deliverable(
                ds,
                company_id="C020",
                stem="repaired_gap",
                final_md_name="combined_repaired.md",
                audit_report={
                    "audited_markdown": "combined_repaired.md",
                    "structural_errors": [],
                    "broken_image_links": [],
                    "confirmed_content_issue_pages": [2, 5],
                },
                table_repair_report={
                    "status": "pass",
                    "pages_with_remaining_number_gaps": [],
                    "repaired_pages": [{"physical_page": 2, "missing_numbers_after_repair": []}],
                },
            )
            reasons = acp._collect_deliverable_review_reasons(pd_rep, pd_rep / "combined_repaired.md")
            self.assertTrue(any("uncovered_content_issue_pages=[5]" in r for r in reasons))
            self.assertFalse(acp._is_validated_deliverable(pd_rep, pd_rep / "combined_repaired.md"))

            # 2) combined_ocr_cleaned.md WITHOUT ocr_repetition_cleanup_report.json -> excluded
            _, pd_ocr, _ = _create_synthetic_deliverable(
                ds,
                company_id="C021",
                stem="ocr_no_report",
                final_md_name="combined_ocr_cleaned.md",
                audit_report={
                    "audited_markdown": "combined_ocr_cleaned.md",
                    "structural_errors": [],
                    "broken_image_links": [],
                    "confirmed_content_issue_pages": [1],
                },
            )
            reasons_ocr = acp._collect_deliverable_review_reasons(pd_ocr, pd_ocr / "combined_ocr_cleaned.md")
            self.assertIn("missing_ocr_cleanup_report", reasons_ocr)
            self.assertTrue(any("ocr_pages_require_visual_proofread" in r for r in reasons_ocr))
            self.assertFalse(acp._is_validated_deliverable(pd_ocr, pd_ocr / "combined_ocr_cleaned.md"))

            # Adding passing OCR report + visual proofread summary makes it validated
            (pd_ocr / "ocr_repetition_cleanup_report.json").write_text(json.dumps({"status": "pass"}), encoding="utf-8")
            (pd_ocr / "ocr_proofread_summary.md").write_text("# Proofread\n", encoding="utf-8")
            self.assertTrue(acp._is_validated_deliverable(pd_ocr, pd_ocr / "combined_ocr_cleaned.md"))

    def test_existing_invalid_output_dir_is_replaced_not_reused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ds = Path(tmp)
            pdf_bytes = _make_minimal_pdf_bytes("Replacement test " * 20)
            src_pdf = Path(tmp) / "input.pdf"
            src_pdf.write_bytes(pdf_bytes)
            digest = hashlib.sha256(pdf_bytes).hexdigest()

            # Pre-create an INVALID output_dir with the SAME full-hash name & matching chunk hash
            group_dir = ds / "data" / "Enterprise_Dataset" / "C030"
            archived = acp.archive_pdf_immutably(src_pdf, group_dir / "original", "input", digest)
            out_dir = group_dir / "parsed_chunked" / f"input_{digest}_flash"
            bad_chunk = out_dir / "chunks" / "c1"
            bad_chunk.mkdir(parents=True)
            (bad_chunk / "parse_record.json").write_text(json.dumps({"source_sha256": digest}), encoding="utf-8")
            (out_dir / "merge_manifest.json").write_text(
                json.dumps({"source_pdf": f"../../original/{archived.name}", "total_pages": 1, "chunks": [{"folder": "chunks/c1"}]}),
                encoding="utf-8",
            )
            (out_dir / "combined.md").write_text("STALE BROKEN MD", encoding="utf-8")
            (out_dir / "audit_report.json").write_text(
                json.dumps({
                    "audited_markdown": "combined.md",
                    "structural_errors": [],
                    "broken_image_links": [],
                    "confirmed_content_issue_pages": [1],
                }),
                encoding="utf-8",
            )

            def fake_subprocess(cmd, *, env, timeout, stage_label):
                if stage_label == "MinerU chunked parsing":
                    stage = Path(cmd[cmd.index("--output") + 1])
                    ch = stage / "chunks" / "c1"
                    ch.mkdir(parents=True, exist_ok=True)
                    (ch / "parse_record.json").write_text(json.dumps({"source_sha256": digest}), encoding="utf-8")
                    (stage / "merge_manifest.json").write_text(
                        json.dumps({"source_pdf": f"../../original/{archived.name}", "total_pages": 1, "tier": "flash", "ocr_mode": "txt", "chunks": [{"folder": "chunks/c1"}]}),
                        encoding="utf-8",
                    )
                    (stage / "combined.md").write_text("FRESH VALID MD", encoding="utf-8")
                elif "audit" in stage_label.lower():
                    stage = Path(cmd[-1])
                    (stage / "audit_report.json").write_text(
                        json.dumps({
                            "audited_markdown": "combined.md",
                            "structural_errors": [],
                            "broken_image_links": [],
                            "confirmed_content_issue_pages": [],
                        }),
                        encoding="utf-8",
                    )
                return subprocess.CompletedProcess(cmd, 0, "", "")

            with mock.patch.object(acp, "_runtime_executables", return_value=(Path(sys.executable), Path("mineru-kit"), os.environ.copy())), \
                 mock.patch.object(acp, "_run_subprocess", side_effect=fake_subprocess):
                res = acp.convert_or_reuse_pdf(src_pdf, ds, original_filename="input.pdf", company_id="C030")

            self.assertEqual(res["status"], "converted")
            self.assertEqual(res["markdown"], "FRESH VALID MD")
            published_dir = ds / res["parsed_dir_rel"]
            self.assertTrue(published_dir.is_dir())
            self.assertEqual((published_dir / "combined.md").read_text(encoding="utf-8"), "FRESH VALID MD")
            self.assertFalse(out_dir.exists())

    def test_runtime_init_failure_leaves_zero_staging_residue_and_publish_failure_preserves_existing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ds = Path(tmp)
            pdf_bytes = _make_minimal_pdf_bytes("Staging safety test " * 20)
            src_pdf = Path(tmp) / "safety.pdf"
            src_pdf.write_bytes(pdf_bytes)
            digest = hashlib.sha256(pdf_bytes).hexdigest()

            # R3-03: _runtime_executables() failing must leave ZERO .staging_* directories
            with mock.patch.object(acp, "_runtime_executables", side_effect=RuntimeError("mineru missing")):
                with self.assertRaises(RuntimeError):
                    acp.convert_or_reuse_pdf(src_pdf, ds, original_filename="safety.pdf", company_id="C031")
            parsed_parent = ds / "data" / "Enterprise_Dataset" / "C031" / "parsed_chunked"
            self.assertEqual(list(parsed_parent.glob(".staging_*")), [])

            # R3-02: if atomic revision rename fails, pre-existing directory MUST stay intact (zero data loss)
            group_dir = ds / "data" / "Enterprise_Dataset" / "C031"
            archived = acp.archive_pdf_immutably(src_pdf, group_dir / "original", "safety", digest)
            existing_dir = parsed_parent / f"safety_{digest}_flash"
            existing_chunk = existing_dir / "chunks" / "c1"
            existing_chunk.mkdir(parents=True)
            (existing_chunk / "parse_record.json").write_text(json.dumps({"source_sha256": digest}), encoding="utf-8")
            (existing_dir / "merge_manifest.json").write_text(
                json.dumps({"source_pdf": f"../../original/{archived.name}", "total_pages": 1, "chunks": [{"folder": "chunks/c1"}]}),
                encoding="utf-8",
            )
            (existing_dir / "combined.md").write_text("PREVIOUS COPY", encoding="utf-8")
            (existing_dir / "audit_report.json").write_text(
                json.dumps({
                    "audited_markdown": "combined.md",
                    "structural_errors": [],
                    "broken_image_links": [],
                    "confirmed_content_issue_pages": [1],
                }),
                encoding="utf-8",
            )

            def fake_sub(cmd, *, env, timeout, stage_label):
                if stage_label == "MinerU chunked parsing":
                    stage = Path(cmd[cmd.index("--output") + 1])
                    ch = stage / "chunks" / "c1"
                    ch.mkdir(parents=True, exist_ok=True)
                    (ch / "parse_record.json").write_text(json.dumps({"source_sha256": digest}), encoding="utf-8")
                    (stage / "merge_manifest.json").write_text(
                        json.dumps({"source_pdf": f"../../original/{archived.name}", "total_pages": 1, "chunks": [{"folder": "chunks/c1"}]}),
                        encoding="utf-8",
                    )
                    (stage / "combined.md").write_text("NEW COPY", encoding="utf-8")
                elif "audit" in stage_label.lower():
                    stage = Path(cmd[-1])
                    (stage / "audit_report.json").write_text(
                        json.dumps({
                            "audited_markdown": "combined.md",
                            "structural_errors": [],
                            "broken_image_links": [],
                            "confirmed_content_issue_pages": [],
                        }),
                        encoding="utf-8",
                    )
                return subprocess.CompletedProcess(cmd, 0, "", "")

            with mock.patch.object(acp, "_runtime_executables", return_value=(Path(sys.executable), Path("mineru-kit"), os.environ.copy())), \
                 mock.patch.object(acp, "_run_subprocess", side_effect=fake_sub), \
                 mock.patch.object(Path, "rename", side_effect=OSError("simulated disk error")):
                with self.assertRaises(OSError):
                    acp.convert_or_reuse_pdf(src_pdf, ds, original_filename="safety.pdf", company_id="C031")

            self.assertTrue(existing_dir.is_dir())
            self.assertEqual((existing_dir / "combined.md").read_text(encoding="utf-8"), "PREVIOUS COPY")
            self.assertEqual(list(parsed_parent.glob(".staging_*")), [])

    def test_http_auth_origin_host_guard_and_asgi_upload_limits_via_testclient(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ds = Path(tmp)
            orig_pdf, _, digest = _create_synthetic_deliverable(
                ds, company_id="C050", stem="cached_doc", md_text="# Cached Synthetic MD\n"
            )
            acp.invalidate_index_cache(ds)

            with mock.patch.object(srv, "DATASET_ROOT", ds), \
                 mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("PDF_SERVICE_TOKEN", None)
                client = TestClient(srv.app)

                # 1) Loopback health passes
                r_ok = client.get("/api/pdf/health")
                self.assertEqual(r_ok.status_code, 200)
                self.assertEqual(r_ok.json()["indexed_count"], 1)

                # 2) Disallowed Origin rejected -> 403; custom PDF_ALLOWED_ORIGINS allowed -> 200
                r_bad_origin = client.get("/api/pdf/health", headers={"Origin": "https://evil.example"})
                self.assertEqual(r_bad_origin.status_code, 403)
                with mock.patch.dict(os.environ, {"PDF_ALLOWED_ORIGINS": "http://localhost:5174"}):
                    self.assertEqual(
                        client.get("/api/pdf/health", headers={"Origin": "http://localhost:5174"}).status_code,
                        200,
                    )
                    self.assertEqual(
                        client.get("/api/pdf/health", headers={"Origin": "http://localhost:5999"}).status_code,
                        403,
                    )

                # 3) Non-loopback Host, empty Host, or non-loopback client IP without token rejected -> 403
                r_bad_host = client.get("/api/pdf/health", headers={"Host": "192.168.1.99:8765"})
                self.assertEqual(r_bad_host.status_code, 403)
                r_empty_host = client.get("/api/pdf/health", headers={"Host": ""})
                self.assertEqual(r_empty_host.status_code, 403)
                remote_client = TestClient(srv.app, client=("203.0.113.10", 54321))
                self.assertEqual(remote_client.get("/api/pdf/health").status_code, 403)

                # 4) Strong Bearer token enforcement via real HTTP headers
                with mock.patch.dict(os.environ, {"PDF_SERVICE_TOKEN": "0123456789abcdef_secret"}):
                    self.assertEqual(client.get("/api/pdf/health").status_code, 401)
                    self.assertEqual(
                        client.get("/api/pdf/health", headers={"Authorization": "Bearer wrong"}).status_code,
                        401,
                    )
                    self.assertEqual(
                        client.get("/api/pdf/health", headers={"Authorization": "Bearer 0123456789abcdef_secret"}).status_code,
                        200,
                    )

                # 5) ASGI UploadGuardMiddleware rejects oversized upload BEFORE multipart parsing:
                #    both with Content-Length AND with chunked streaming (no Content-Length header) -> 413
                with mock.patch.object(srv, "MAX_UPLOAD_BYTES", 32), \
                     mock.patch.object(srv, "MAX_MULTIPART_OVERHEAD_BYTES", 32):
                    r_413 = client.post(
                        "/api/pdf/upload",
                        files={"file": ("big.pdf", b"%PDF-1.4 " + b"x" * 200, "application/pdf")},
                    )
                    self.assertEqual(r_413.status_code, 413)

                    def _chunked_stream():
                        yield b"--bound\r\nContent-Disposition: form-data; name=\"file\"; filename=\"stream.pdf\"\r\n\r\n"
                        for _ in range(10):
                            yield b"%PDF-1.4 " + b"y" * 64
                        yield b"\r\n--bound--\r\n"

                    r_chunked_413 = client.post(
                        "/api/pdf/upload",
                        headers={"Content-Type": "multipart/form-data; boundary=bound"},
                        content=_chunked_stream(),
                    )
                    self.assertEqual(r_chunked_413.status_code, 413)

                # 6) ASGI UploadGuardMiddleware rejects concurrent saturation BEFORE multipart parsing (429)
                with mock.patch.object(srv, "_UPLOAD_SEMAPHORE", srv.threading.Semaphore(0)):
                    r_429 = client.post(
                        "/api/pdf/upload",
                        files={"file": ("ok.pdf", orig_pdf.read_bytes(), "application/pdf")},
                    )
                    self.assertEqual(r_429.status_code, 429)

                # 7) Real HTTP cache hit (200) with company_id + non-PDF rejection (400) + markdown path traversal (404)
                r_hit = client.post(
                    "/api/pdf/upload",
                    data={"company_id": "C050"},
                    files={"file": ("renamed.pdf", orig_pdf.read_bytes(), "application/pdf")},
                )
                self.assertEqual(r_hit.status_code, 200)
                body = r_hit.json()
                self.assertTrue(body["cache_hit"])
                self.assertEqual(body["sha256"], digest)
                self.assertIn("Cached Synthetic MD", body["markdown"])

                r_md = client.get("/api/pdf/markdown", params={"path": body["markdown_rel_path"]})
                self.assertEqual(r_md.status_code, 200)
                self.assertIn("Cached Synthetic MD", r_md.json()["markdown"])
                self.assertEqual(client.get("/api/pdf/markdown", params={"path": "../README.md"}).status_code, 404)

                r_bad_ext = client.post(
                    "/api/pdf/upload",
                    files={"file": ("notes.txt", b"hello", "text/plain")},
                )
                self.assertEqual(r_bad_ext.status_code, 400)

                r_fake_pdf = client.post(
                    "/api/pdf/upload",
                    files={"file": ("fake.pdf", b"not a pdf", "application/pdf")},
                )
                self.assertEqual(r_fake_pdf.status_code, 400)

    def test_background_job_decouples_markdown_payload_and_respects_queue_and_ttl(self) -> None:
        srv.validate_bind_config("127.0.0.1", None)
        with self.assertRaises(RuntimeError):
            srv.validate_bind_config("0.0.0.0", None)
        with self.assertRaises(RuntimeError):
            srv.validate_bind_config("0.0.0.0", "short")
        srv.validate_bind_config("0.0.0.0", "0123456789abcdef")

        with tempfile.TemporaryDirectory() as tmp:
            t1 = Path(tmp) / "t1.pdf"
            t2 = Path(tmp) / "t2.pdf"
            t3 = Path(tmp) / "t3.pdf"
            t1.write_bytes(b"%PDF-1.4 timeout")
            t2.write_bytes(b"%PDF-1.4 review")
            t3.write_bytes(b"%PDF-1.4 completed")
            with srv._JOBS_LOCK:
                orig_jobs = dict(srv._JOBS)
                srv._JOBS.clear()
                srv._JOBS["j_timeout"] = {"job_id": "j_timeout", "status": "queued", "updated_at": time.time()}
                srv._JOBS["j_review"] = {"job_id": "j_review", "status": "queued", "updated_at": time.time()}
                srv._JOBS["j_done"] = {"job_id": "j_done", "status": "queued", "updated_at": time.time()}
                srv._JOBS["old_done"] = {"status": "completed", "updated_at": time.time() - srv.JOB_TTL_SECONDS - 10}
            try:
                with mock.patch.object(acp, "convert_or_reuse_pdf", side_effect=TimeoutError("MinerU timed out")):
                    srv._run_background_conversion("j_timeout", t1, "t1.pdf", None)
                self.assertEqual(srv.get_job("j_timeout")["status"], "timeout")
                self.assertFalse(t1.exists())

                with mock.patch.object(
                    acp,
                    "convert_or_reuse_pdf",
                    return_value={
                        "status": "needs_review",
                        "markdown": "# Huge Markdown Body",
                        "markdown_rel_path": "data/Uploaded_Documents/x/combined.md",
                        "message": "review needed",
                    },
                ):
                    srv._run_background_conversion("j_review", t2, "t2.pdf", None)
                review_job = srv.get_job("j_review")
                self.assertEqual(review_job["status"], "needs_review")
                # Job dict must NOT retain full Markdown text in memory (M-03)
                self.assertNotIn("markdown", review_job["result"])
                self.assertEqual(review_job["result"]["markdown_rel_path"], "data/Uploaded_Documents/x/combined.md")
                self.assertGreater(review_job["result"]["markdown_bytes"], 0)
                self.assertFalse(t2.exists())

                with mock.patch.object(
                    acp,
                    "convert_or_reuse_pdf",
                    return_value={
                        "status": "converted",
                        "markdown": "# Done Markdown",
                        "markdown_rel_path": "data/Uploaded_Documents/y/combined.md",
                        "message": "done",
                    },
                ):
                    srv._run_background_conversion("j_done", t3, "t3.pdf", None)
                done_job = srv.get_job("j_done")
                self.assertEqual(done_job["status"], "completed")
                self.assertNotIn("markdown", done_job["result"])
                self.assertNotIn("old_done", srv._JOBS)

                # Bounded queue returns 429 when full
                with srv._JOBS_LOCK:
                    srv._JOBS.clear()
                    for i in range(srv.MAX_PENDING_JOBS):
                        srv._JOBS[f"pending_{i}"] = {"status": "queued", "updated_at": time.time()}
                with mock.patch.object(srv, "DATASET_ROOT", Path(tmp)):
                    client = TestClient(srv.app)
                    r_qfull = client.post(
                        "/api/pdf/upload",
                        files={"file": ("new.pdf", b"%PDF-1.4 unique-queue-test", "application/pdf")},
                    )
                    self.assertEqual(r_qfull.status_code, 429)
            finally:
                with srv._JOBS_LOCK:
                    srv._JOBS.clear()
                    srv._JOBS.update(orig_jobs)


@unittest.skipUnless(
    _real_dataset_available(),
    "Real Enterprise_Dataset not present (run with dataset branch checked out or set PDF_DATASET_ROOT)",
)
class TestRealDatasetIntegration(unittest.TestCase):
    """Optional integration tests verifying the 25 normalized enterprise documents."""

    def test_dataset_index_covers_all_25_normalized_documents(self) -> None:
        ds = _real_dataset_root()
        acp.invalidate_index_cache(ds)
        entries = acp.build_dataset_index(ds)
        self.assertEqual(len(entries), 25)
        self.assertEqual(sorted({e.company_id for e in entries}), ["C001", "C002", "C003", "C004"])

    def test_convert_or_reuse_hits_real_c002_ocr_proofread_cache(self) -> None:
        ds = _real_dataset_root()
        c2_007 = ds / "data/Enterprise_Dataset/C002/original/C002_item_007.pdf"
        res = acp.convert_or_reuse_pdf(c2_007, ds, company_id="C002")
        self.assertTrue(res["cache_hit"])
        self.assertEqual(res["status"], "reused")
        self.assertEqual(res["company_id"], "C002")
        self.assertEqual(res["markdown_name"], "combined_ocr_cleaned.md")
        self.assertIn("3,220.63万元", res["markdown"])


if __name__ == "__main__":
    unittest.main()
