r"""Unit tests for core PDF preprocessing, repair, OCR cleanup, and audit logic.

Run from pdf_preprocessing/:
    ..\.venv_mineru\Scripts\python.exe -m unittest discover -s tests -v
"""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import audit_chunked_output as aco
import clean_ocr_repetitions as cor
import parse_pdfs_mineru as ppm
import repair_mineru_output as rmo
from verify_mineru_output import NUMBERS


class TestRepairMineruOutput(unittest.TestCase):
    def test_parse_page_set_commas_and_ranges(self) -> None:
        self.assertEqual(rmo.parse_page_set(""), set())
        self.assertEqual(rmo.parse_page_set("17, 19-21, 92"), {17, 19, 20, 21, 92})
        with self.assertRaises(ValueError):
            rmo.parse_page_set("10-5")

    def test_unwrap_wrapped_numbers_rejoins_split_values(self) -> None:
        self.assertEqual(rmo.unwrap_wrapped_numbers("137,\n169,\n230.\n00"), "137,169,230.00")
        self.assertEqual(rmo.unwrap_wrapped_numbers("1,212,231,90\n3.77"), "1,212,231,903.77")
        self.assertEqual(rmo.unwrap_wrapped_numbers("1,00\n9,72\n9,72\n1.28"), "1,009,729,721.28")
        self.assertEqual(rmo.unwrap_wrapped_numbers("267,979,623\n.32"), "267,979,623.32")
        self.assertEqual(rmo.unwrap_wrapped_numbers("13,376,124.5\n0"), "13,376,124.50")
        self.assertEqual(rmo.unwrap_wrapped_numbers("94.23\n%"), "94.23%")
        # Leading minus only joins when explicitly enabled for a lone negative cell
        self.assertEqual(
            rmo.unwrap_wrapped_numbers("-\n474,714.51", join_leading_minus=True),
            "-474,714.51",
        )

    def test_unwrap_wrapped_numbers_does_not_merge_adjacent_numbers(self) -> None:
        # Adjacent complete 2-decimal values must remain separate
        self.assertEqual(
            rmo.unwrap_wrapped_numbers("913,344,961.96\n2,154,130.00"),
            "913,344,961.96\n2,154,130.00",
        )
        # Adjacent 1-decimal value followed by another value (C004 p.92 regression case)
        self.assertEqual(
            rmo.unwrap_wrapped_numbers("16,013.2\n12,063.99"),
            "16,013.2\n12,063.99",
        )
        # Years, plain integers, multi-decimal ratios, units, and empty-cell dashes must never merge
        self.assertEqual(rmo.unwrap_wrapped_numbers("2025\n12,345.67"), "2025\n12,345.67")
        self.assertEqual(rmo.unwrap_wrapped_numbers("100\n50.00"), "100\n50.00")
        self.assertEqual(rmo.unwrap_wrapped_numbers("0.1234\n56.78"), "0.1234\n56.78")
        self.assertEqual(rmo.unwrap_wrapped_numbers("1.5\n2人"), "1.5\n2人")
        self.assertEqual(rmo.unwrap_wrapped_numbers("-\n1,234.56"), "-\n1,234.56")
        self.assertEqual(rmo.unwrap_wrapped_numbers("12,345\n67,890"), "12,345\n67,890")
        self.assertEqual(rmo.unwrap_wrapped_numbers("2024\n2025"), "2024\n2025")

    def test_clean_cell_escapes_pipe_and_avoids_false_merges(self) -> None:
        self.assertEqual(rmo.clean_cell("A|B  12.3 4"), r"A\|B 12.34")
        self.assertEqual(rmo.clean_cell("- 1,000.00"), "-1,000.00")
        self.assertEqual(rmo.clean_cell("2024 - 2025"), "2024 - 2025")
        self.assertEqual(rmo.clean_cell("12.5 3.6"), "12.5 3.6")
        self.assertEqual(rmo.clean_cell("12.5 3,000.00"), "12.5 3,000.00")
        self.assertEqual(rmo.clean_cell(None), "")

    def test_repair_split_numeric_cells(self) -> None:
        rows = [
            ["项目", "29,079,400.5", "0 /"],
            ["其他", "29,079,400.5", "0"],
            ["账龄", "12.5", "1 年以内"],
            ["相邻单数字", "12.5", "3"],
            ["合计", "100.00", "无"],
        ]
        self.assertEqual(
            rmo.repair_split_numeric_cells(rows),
            [
                ["项目", "29,079,400.50", "/"],
                ["其他", "29,079,400.50", ""],
                ["账龄", "12.5", "1 年以内"],
                ["相邻单数字", "12.5", "3"],
                ["合计", "100.00", "无"],
            ],
        )
        # With explicit raw PDF text, non-comma split only merges if merged value exists & left does not
        self.assertEqual(
            rmo.repair_split_numeric_cells([["指标", "12.5", "3"]], source_text="指标 12.5 3"),
            [["指标", "12.5", "3"]],
        )
        self.assertEqual(
            rmo.repair_split_numeric_cells([["指标", "12.5", "3"]], source_text="指标 12.53"),
            [["指标", "12.53", ""]],
        )
        # Row-scoped evidence: a matching figure on ANOTHER row must NOT trigger a false merge in row 0
        self.assertEqual(
            rmo.repair_split_numeric_cells(
                [
                    ["行A", "29,079,400.5", "3"],
                    ["行B", "29,079,400.5", "3"],
                ],
                row_texts=[
                    "行A 29,079,400.5 3",
                    "行B 29,079,400.53",
                ],
            ),
            [
                ["行A", "29,079,400.5", "3"],
                ["行B", "29,079,400.53", ""],
            ],
        )

    def test_block_markdown_preserves_headings_and_url_encodes_spaces(self) -> None:
        blocks = [
            {"type": "doc_title", "level": 1, "content": "2025年年度报告"},
            {"type": "paragraph_title", "level": 2, "content": "第一节 重要提示"},
            {"type": "image", "image_source": "images/page 15.jpg"},
        ]
        rendered = rmo.block_markdown(blocks, 15, "chunks/C004_doc_001_2025 年报告/images/")
        self.assertIn("# 2025年年度报告", rendered)
        self.assertIn("## 第一节 重要提示", rendered)
        self.assertIn(
            "![PDF page 15](chunks/C004_doc_001_2025%20%E5%B9%B4%E6%8A%A5%E5%91%8A/images/page%2015.jpg)",
            rendered,
        )

    def test_table_markdown_drops_empty_rows_and_spacer_columns(self) -> None:
        rows = [
            ["", "", "", ""],
            ["项目", "", "金额", ""],
            ["模具", "", "556,900,978.54", ""],
        ]
        md = rmo.table_markdown(rows)
        self.assertEqual(
            md,
            "| 列1 | 列2 |\n"
            "| --- | --- |\n"
            "| 项目 | 金额 |\n"
            "| 模具 | 556,900,978.54 |",
        )
        self.assertEqual(rmo.table_markdown([["", None], [None, ""]]), "")

    def test_sign_aware_number_comparison_catches_sign_loss(self) -> None:
        # Intact negative in pypdf turning positive in repaired markdown MUST be flagged
        self.assertEqual(
            rmo.find_missing_numbers_sign_aware("亏损 -123,456.78 元", "| 亏损 | 123,456.78 |"),
            ["-123,456.78"],
        )
        # Detached minus on its own line in pypdf matching intact negative in PyMuPDF is tolerated
        self.assertEqual(
            rmo.find_missing_numbers_sign_aware("-\n474,714.51", "| -474,714.51 |"),
            [],
        )
        # Detached minus on ONE token must NOT excuse flipping a DIFFERENT positive token on the same page
        self.assertEqual(
            rmo.find_missing_numbers_sign_aware(
                "-\n474,714.51\n盈利 123.45",
                "| -474,714.51 | -123.45 |",
            ),
            ["123.45"],
        )

    def test_subprocess_tree_kill_on_timeout_kills_orphaned_grandchild(self) -> None:
        import os
        import time

        def _is_pid_alive(pid: int) -> bool:
            if os.name == "nt":
                import ctypes
                from ctypes import wintypes
                PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
                STILL_ACTIVE = 259
                kernel32 = ctypes.windll.kernel32
                kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
                kernel32.OpenProcess.restype = wintypes.HANDLE
                kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
                kernel32.GetExitCodeProcess.restype = wintypes.BOOL
                kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
                kernel32.CloseHandle.restype = wintypes.BOOL
                handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
                if not handle:
                    return False
                try:
                    code = wintypes.DWORD()
                    if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                        return False
                    return code.value == STILL_ACTIVE
                finally:
                    kernel32.CloseHandle(handle)
            try:
                os.kill(pid, 0)
                return True
            except OSError:
                return False

        with tempfile.TemporaryDirectory() as tmp:
            pid_file = Path(tmp) / "grandchild.pid"
            # Parent spawns a grandchild that inherits stdout and sleeps 30s, then parent exits immediately.
            parent_code = (
                "import os, subprocess, sys; "
                "from pathlib import Path; "
                f"p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)']); "
                f"Path({str(pid_file)!r}).write_text(str(p.pid), encoding='utf-8'); "
                "os._exit(0)"
            )
            with self.assertRaises(subprocess.TimeoutExpired):
                ppm.run_subprocess_with_tree_kill([sys.executable, "-c", parent_code], timeout=1)
            self.assertTrue(pid_file.is_file(), "Grandchild PID file should have been written before timeout")
            grandchild_pid = int(pid_file.read_text(encoding="utf-8").strip())
            # Allow a brief kernel teardown window, then assert the orphaned grandchild is truly dead
            deadline = time.monotonic() + 3.0
            while _is_pid_alive(grandchild_pid) and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertFalse(_is_pid_alive(grandchild_pid), f"Orphaned grandchild {grandchild_pid} survived timeout")

    def test_windows_job_object_failures_are_fail_closed(self) -> None:
        import os
        from unittest import mock

        if os.name != "nt":
            self.skipTest("Windows Job Object fail-closed test only runs on Windows")

        # 1) Job Object creation failure must raise OSError BEFORE spawning subprocess.Popen
        with mock.patch.object(ppm, "_create_windows_kill_on_close_job", return_value=None), \
             mock.patch.object(subprocess, "Popen") as mock_popen:
            with self.assertRaises(OSError):
                ppm.run_subprocess_with_tree_kill([sys.executable, "-c", "print('never')"], timeout=5)
            mock_popen.assert_not_called()

        # 2) AssignProcessToJobObject failure must:
        #    (a) NEVER resume suspended threads,
        #    (b) invoke _terminate_process_tree() and actually terminate the suspended child process,
        #    (c) explicitly close the created Job Object handle via kernel32.CloseHandle().
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.windll.kernel32
        orig_create_job = ppm._create_windows_kill_on_close_job
        orig_popen = subprocess.Popen
        orig_close_handle = kernel32.CloseHandle
        orig_close_handle.argtypes = [wintypes.HANDLE]
        orig_close_handle.restype = wintypes.BOOL

        created_jobs: list[int] = []
        spawned_procs: list[subprocess.Popen] = []

        def _capture_job():
            h = orig_create_job()
            if h is not None:
                created_jobs.append(int(h))
            return h

        def _capture_popen(*args, **kwargs):
            p = orig_popen(*args, **kwargs)
            spawned_procs.append(p)
            return p

        with mock.patch.object(ppm, "_create_windows_kill_on_close_job", side_effect=_capture_job), \
             mock.patch.object(subprocess, "Popen", side_effect=_capture_popen), \
             mock.patch.object(kernel32, "AssignProcessToJobObject", return_value=0), \
             mock.patch.object(ppm, "_resume_suspended_process_threads") as mock_resume, \
             mock.patch.object(ppm, "_terminate_process_tree", wraps=ppm._terminate_process_tree) as spy_term, \
             mock.patch.object(kernel32, "CloseHandle", wraps=orig_close_handle) as spy_close:
            with self.assertRaises(OSError):
                ppm.run_subprocess_with_tree_kill([sys.executable, "-c", "print('never')"], timeout=5)
            mock_resume.assert_not_called()
            spy_term.assert_called_once()
            terminated_proc = spy_term.call_args.args[0]
            self.assertIs(terminated_proc, spawned_procs[0])
            self.assertIsNotNone(terminated_proc.poll(), "Suspended child process must have terminated")
            self.assertEqual(len(created_jobs), 1)
            closed_handles = [int(call.args[0]) for call in spy_close.call_args_list if call.args]
            self.assertIn(created_jobs[0], closed_handles, "Job Object handle must be closed via CloseHandle()")

    def test_prepare_pdf_job_emits_portable_relative_command(self) -> None:
        import fitz

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "company_dir"
            orig = root / "original"
            orig.mkdir(parents=True)
            pdf = orig / "sample.pdf"
            doc = fitz.open()
            page = doc.new_page()
            page.insert_text((72, 72), "Sample native text " * 15)
            doc.save(pdf)
            doc.close()

            proc = subprocess.run(
                [sys.executable, str(PROJECT_ROOT / "prepare_pdf_job.py"), str(pdf)],
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(proc.returncode, 0)
            job_json = json.loads((root / "derived" / "sample.mineru_job.json").read_text(encoding="utf-8"))
            self.assertNotIn(str(root), job_json["recommended_command"])
            self.assertIn("original/sample.pdf", job_json["recommended_command"])
            self.assertEqual(job_json["recommended_args"]["input_path"], "original/sample.pdf")

            # Custom --output-dir outside base_dir must resolve accurately rather than fabricating parsed_chunked/<name>
            external_out = Path(tmp) / "custom_out"
            proc2 = subprocess.run(
                [
                    sys.executable,
                    str(PROJECT_ROOT / "prepare_pdf_job.py"),
                    str(pdf),
                    "--output-dir",
                    str(external_out),
                ],
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(proc2.returncode, 0)
            job_json2 = json.loads((root / "derived" / "sample.mineru_job.json").read_text(encoding="utf-8"))
            self.assertEqual(job_json2["output_dir"], "../custom_out")
            self.assertEqual((root / job_json2["output_dir"]).resolve(), external_out.resolve())


class TestCleanOcrRepetitions(unittest.TestCase):
    def test_collapses_pathological_repeats_and_respects_min_repeats(self) -> None:
        unit = "ABCDEFGHIJKL"
        text_3x = unit * 3 + "Z" * 40
        cleaned, findings = cor.collapse_tandem_repetitions(text_3x, min_unit=12, min_repeats=5)
        self.assertEqual(cleaned, text_3x)
        self.assertEqual(findings, [])

        text_50x = "前文。" + ("截至本报告日，三个资金监管账户已被冻结；" * 50) + "后文。"
        cleaned2, findings2 = cor.collapse_tandem_repetitions(text_50x)
        self.assertEqual(cleaned2, "前文。截至本报告日，三个资金监管账户已被冻结；后文。")
        self.assertEqual(findings2[0]["repetitions_removed"], 49)

        with self.assertRaises(ValueError):
            cor.collapse_tandem_repetitions("abc", min_unit=0)
        with self.assertRaises(ValueError):
            cor.collapse_tandem_repetitions("abc", min_repeats=1)

    def test_protects_html_tables_from_cell_deletion(self) -> None:
        html_nums = "<tr><td>0.00</td><td>0.00</td><td>0.00</td><td>0.00</td></tr>"
        html_empty = "<tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>"
        md_pipe = "| 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |"
        self.assertEqual(cor.collapse_tandem_repetitions(html_nums), (html_nums, []))
        self.assertEqual(cor.collapse_tandem_repetitions(html_empty), (html_empty, []))
        self.assertEqual(cor.collapse_tandem_repetitions(md_pipe), (md_pipe, []))

    def test_refuses_to_overwrite_proofread_ocr_copy(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "combined_ocr_cleaned.md").write_text("# Proofread\n", encoding="utf-8")
            (root / "ocr_proofread_summary.md").write_text("# Proofread log\n", encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, str(PROJECT_ROOT / "clean_ocr_repetitions.py"), str(root), "--overwrite"],
                capture_output=True, text=True, check=False,
            )
            self.assertNotEqual(proc.returncode, 0)
            self.assertEqual((root / "combined_ocr_cleaned.md").read_text(encoding="utf-8"), "# Proofread\n")

    def test_markdown_for_block_headings_and_url_encoded_images(self) -> None:
        self.assertEqual(
            cor.markdown_for_block({"type": "paragraph_title", "level": 9, "content": "标题"}, "chunks/c1/images/"),
            "###### 标题",
        )
        self.assertEqual(
            cor.markdown_for_block({"type": "image", "image_source": "images/fig 1.jpg"}, "chunks/c 1/images/"),
            "![image](chunks/c%201/images/fig%201.jpg)",
        )


class TestParsePdfsMineruSecurity(unittest.TestCase):
    def test_safe_extract_rejects_traversal_windows_drive_and_symlinks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for label, member in [
                ("traversal", "../escape.txt"),
                ("posix_abs", "/etc/passwd"),
                ("win_drive", "C:/Windows/evil.txt"),
            ]:
                archive = root / f"{label}.zip"
                with zipfile.ZipFile(archive, "w") as zf:
                    zf.writestr(member, "boom")
                with self.assertRaises(ValueError, msg=f"Failed to reject {label}"):
                    ppm.safe_extract(archive, root / f"out_{label}")

            bad_sym = root / "sym.zip"
            with zipfile.ZipFile(bad_sym, "w") as zf:
                info = zipfile.ZipInfo("link.txt")
                info.external_attr = 0o120777 << 16
                zf.writestr(info, "/etc/passwd")
            with self.assertRaises(ValueError):
                ppm.safe_extract(bad_sym, root / "out_sym")

            bomb = root / "bomb.zip"
            with zipfile.ZipFile(bomb, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("huge.txt", "0" * (2 * 1024 * 1024))
            with self.assertRaises(ValueError):
                ppm.safe_extract(bomb, root / "out_bomb", max_total_bytes=1024 * 1024)
            with self.assertRaises(ValueError):
                ppm.safe_extract(bomb, root / "out_bomb_ratio", max_ratio=20.0)

    def test_find_payload_validates_required_files(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            payload = root / "sub"
            payload.mkdir()
            (payload / "markdown.md").write_text("# OK\n", encoding="utf-8")
            (payload / "middle_json.json").write_text("{}", encoding="utf-8")
            (payload / "structured_content.json").write_text('{"pages": []}', encoding="utf-8")
            self.assertEqual(ppm.find_payload(root), payload)

            (payload / "markdown.md").write_text("   \n", encoding="utf-8")
            with self.assertRaises(ValueError):
                ppm.find_payload(root)


class TestNumbersRegex(unittest.TestCase):
    def test_matches_financial_numbers_and_ignores_plain_years(self) -> None:
        sample = "2025年度营业收入1,286,452,425.85元，同比增加32.65%，亏损-474,714.51元，共17页。"
        self.assertEqual(NUMBERS.findall(sample), ["1,286,452,425.85", "32.65%", "-474,714.51"])


class TestAuditChunkedOutput(unittest.TestCase):
    def _create_mock_result(
        self,
        root: Path,
        *,
        broken_image: bool = False,
        unescaped_space_image: bool = False,
        encoded_space_image: bool = False,
        finding_pages: list[int] | None = None,
        manifest_total_pages: int = 2,
    ) -> tuple[Path, Path]:
        pdf_path = root / "sample doc.pdf"
        doc = rmo.fitz.open()
        for idx in range(2):
            page = doc.new_page()
            page.insert_text((72, 72), f"Sample page {idx + 1} amount 1,234.56")
        doc.save(str(pdf_path))
        doc.close()

        sha = hashlib.sha256(pdf_path.read_bytes()).hexdigest()
        res_dir = root / "sample doc_flash"
        chunk_name = "sample doc__pages_1to2__flash_txt"
        chunk_dir = res_dir / "chunks" / chunk_name
        (chunk_dir / "images").mkdir(parents=True)
        (chunk_dir / "images" / "ok.png").write_bytes(b"png")

        (chunk_dir / "parse_record.json").write_text(json.dumps({
            "source_sha256": sha,
            "pages": "1-2",
            "tier": "flash",
            "ocr_mode": "txt",
        }), encoding="utf-8")
        (chunk_dir / "structured_content.json").write_text(json.dumps({
            "pages": [
                {"page_idx": 0, "blocks": [{"type": "text", "content": "Sample page 1 amount 1,234.56"}]},
                {"page_idx": 1, "blocks": [{"type": "text", "content": "Sample page 2 amount 1,234.56"}]},
            ]
        }), encoding="utf-8")
        (res_dir / "merge_manifest.json").write_text(json.dumps({
            "source_pdf": pdf_path.name,
            "tier": "flash",
            "ocr_mode": "txt",
            "total_pages": manifest_total_pages,
            "chunks": [{"pages": "1-2", "folder": f"chunks/{chunk_name}", "page_idx_convention": "original"}],
            "boundary_review_pages": [],
        }), encoding="utf-8")
        findings = [{"physical_page": p, "missing_numbers": ["9,999.99"]} for p in (finding_pages or [])]
        (res_dir / "quality_report.json").write_text(json.dumps({
            "source_pdf": pdf_path.name,
            "total_pages": manifest_total_pages,
            "findings": findings,
        }), encoding="utf-8")

        if unescaped_space_image:
            img_target = f"chunks/{chunk_name}/images/ok.png"
        elif encoded_space_image:
            img_target = "chunks/sample%20doc__pages_1to2__flash_txt/images/ok.png"
        elif broken_image:
            img_target = "chunks/sample%20doc__pages_1to2__flash_txt/images/missing.png"
        else:
            img_target = "chunks/sample%20doc__pages_1to2__flash_txt/images/ok.png"
        (res_dir / "combined.md").write_text(f"# Sample\n\n[normal link](ref)\n\n![img]({img_target})\n", encoding="utf-8")
        return pdf_path, res_dir

    def test_audit_pass_priority_and_encoded_space_links(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pdf_path, res_dir = self._create_mock_result(Path(tmp), encoded_space_image=True)
            # Put a broken image in combined.md, but a valid combined_repaired.md — priority must audit combined_repaired.md
            (res_dir / "combined.md").write_text("![bad](chunks/missing.png)\n", encoding="utf-8")
            (res_dir / "combined_repaired.md").write_text(
                "# Repaired\n\n![ok](chunks/sample%20doc__pages_1to2__flash_txt/images/ok.png)\n",
                encoding="utf-8",
            )
            proc = subprocess.run(
                [sys.executable, str(PROJECT_ROOT / "audit_chunked_output.py"), str(pdf_path), str(res_dir)],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            report = json.loads((res_dir / "audit_report.json").read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "pass")
            self.assertEqual(report["audited_markdown"], "combined_repaired.md")
            self.assertEqual(report["covered_pages"], 2)
            summary = (res_dir / "audit_summary.md").read_text(encoding="utf-8")
            self.assertIn("sample doc.pdf", summary)
            self.assertNotIn("C001 Flash", summary)
            self.assertNotIn("第 300 页", summary)

    def test_audit_rejects_unescaped_spaces_and_missing_images(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pdf_path, res_dir = self._create_mock_result(Path(tmp), unescaped_space_image=True)
            proc = subprocess.run(
                [sys.executable, str(PROJECT_ROOT / "audit_chunked_output.py"), str(pdf_path), str(res_dir)],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(proc.returncode, 1)
            report = json.loads((res_dir / "audit_report.json").read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "structural_errors")
            self.assertTrue(any("unescaped_space:" in x for x in report["broken_image_links"]))

    def test_audit_detects_source_pdf_page_count_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pdf_path, res_dir = self._create_mock_result(Path(tmp), manifest_total_pages=1)
            proc = subprocess.run(
                [sys.executable, str(PROJECT_ROOT / "audit_chunked_output.py"), str(pdf_path), str(res_dir)],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(proc.returncode, 1)
            report = json.loads((res_dir / "audit_report.json").read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "structural_errors")
            self.assertTrue(any("page count" in e for e in report["structural_errors"]))

    def test_audit_false_positive_filtering(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pdf_path, res_dir = self._create_mock_result(Path(tmp), finding_pages=[2])
            proc = subprocess.run(
                [
                    sys.executable, str(PROJECT_ROOT / "audit_chunked_output.py"),
                    str(pdf_path), str(res_dir), "--false-positive-pages", "2",
                ],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            report = json.loads((res_dir / "audit_report.json").read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "pass")
            self.assertEqual(report["confirmed_content_issue_pages"], [])
            self.assertEqual(report["visually_confirmed_false_positive_pages"], [2])


if __name__ == "__main__":
    unittest.main()
