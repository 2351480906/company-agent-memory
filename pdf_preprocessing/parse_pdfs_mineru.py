"""Reusable MinerU 4.x PDF -> Markdown archive pipeline (Python 3.12+)."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath, PureWindowsPath


REQUIRED = {"markdown.md", "middle_json.json", "structured_content.json"}
MAX_ZIP_FILES = 5000
MAX_ZIP_SINGLE_BYTES = 100 * 1024 * 1024
MAX_ZIP_TOTAL_BYTES = 500 * 1024 * 1024
MAX_ZIP_RATIO = 100.0
DEFAULT_PARSE_TIMEOUT_SECONDS = 1800


def _create_windows_kill_on_close_job():
    """Create a Windows Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE so all
    descendant processes (even if the direct parent exits early) are terminated reliably."""
    import ctypes
    from ctypes import wintypes

    class _IO_COUNTERS(ctypes.Structure):
        _fields_ = [
            ("ReadOperationCount", ctypes.c_uint64),
            ("WriteOperationCount", ctypes.c_uint64),
            ("OtherOperationCount", ctypes.c_uint64),
            ("ReadTransferCount", ctypes.c_uint64),
            ("WriteTransferCount", ctypes.c_uint64),
            ("OtherTransferCount", ctypes.c_uint64),
        ]

    class _JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class _JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("BasicLimitInformation", _JOBOBJECT_BASIC_LIMIT_INFORMATION),
            ("IoInfo", _IO_COUNTERS),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    kernel32 = ctypes.windll.kernel32
    kernel32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    kernel32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel32.SetInformationJobObject.restype = wintypes.BOOL
    kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel32.AssignProcessToJobObject.restype = wintypes.BOOL
    kernel32.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
    kernel32.TerminateJobObject.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL

    job = kernel32.CreateJobObjectW(None, None)
    if not job:
        return None
    info = _JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
    JobObjectExtendedLimitInformation = 9
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not kernel32.SetInformationJobObject(job, JobObjectExtendedLimitInformation, ctypes.byref(info), ctypes.sizeof(info)):
        kernel32.CloseHandle(job)
        return None
    return job


def _resume_suspended_process_threads(pid: int) -> int:
    """Resume all suspended threads belonging to `pid` using documented kernel32 Toolhelp APIs."""
    import ctypes
    from ctypes import wintypes

    TH32CS_SNAPTHREAD = 0x00000004
    THREAD_SUSPEND_RESUME = 0x0002
    INVALID_HANDLE_VALUE = wintypes.HANDLE(-1).value

    class _THREADENTRY32(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("cntUsage", wintypes.DWORD),
            ("th32ThreadID", wintypes.DWORD),
            ("th32OwnerProcessID", wintypes.DWORD),
            ("tpBasePri", wintypes.LONG),
            ("tpDeltaPri", wintypes.LONG),
            ("dwFlags", wintypes.DWORD),
        ]

    kernel32 = ctypes.windll.kernel32
    kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel32.Thread32First.argtypes = [wintypes.HANDLE, ctypes.POINTER(_THREADENTRY32)]
    kernel32.Thread32First.restype = wintypes.BOOL
    kernel32.Thread32Next.argtypes = [wintypes.HANDLE, ctypes.POINTER(_THREADENTRY32)]
    kernel32.Thread32Next.restype = wintypes.BOOL
    kernel32.OpenThread.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenThread.restype = wintypes.HANDLE
    kernel32.ResumeThread.argtypes = [wintypes.HANDLE]
    kernel32.ResumeThread.restype = wintypes.DWORD
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL

    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)
    if not snap or snap == INVALID_HANDLE_VALUE:
        raise OSError("CreateToolhelp32Snapshot failed while resuming suspended process")
    resumed = 0
    try:
        entry = _THREADENTRY32()
        entry.dwSize = ctypes.sizeof(_THREADENTRY32)
        ok = kernel32.Thread32First(snap, ctypes.byref(entry))
        while ok:
            if entry.th32OwnerProcessID == pid:
                hthread = kernel32.OpenThread(THREAD_SUSPEND_RESUME, False, entry.th32ThreadID)
                if hthread:
                    try:
                        prev_count = kernel32.ResumeThread(hthread)
                        if prev_count != 0xFFFFFFFF:
                            resumed += 1
                    finally:
                        kernel32.CloseHandle(hthread)
            entry.dwSize = ctypes.sizeof(_THREADENTRY32)
            ok = kernel32.Thread32Next(snap, ctypes.byref(entry))
    finally:
        kernel32.CloseHandle(snap)
    return resumed


def _terminate_process_tree(proc: subprocess.Popen, *, job_handle=None) -> None:
    """Unconditionally terminate a subprocess and ALL descendant processes, even if
    the direct parent already exited while grandchildren still hold stdio pipes open."""
    if os.name == "nt":
        if job_handle is not None:
            try:
                import ctypes
                from ctypes import wintypes
                kernel32 = ctypes.windll.kernel32
                kernel32.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
                kernel32.TerminateJobObject.restype = wintypes.BOOL
                kernel32.TerminateJobObject(job_handle, 1)
            except Exception:
                pass
        try:
            subprocess.run(
                ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=15,
                check=False,
            )
        except Exception:
            pass
    else:
        # start_new_session=True sets pgid == proc.pid; kill the entire group even if leader exited
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except Exception:
            pass
    try:
        proc.kill()
    except Exception:
        pass
    for pipe in (proc.stdout, proc.stderr, proc.stdin):
        if pipe is not None:
            try:
                pipe.close()
            except Exception:
                pass
    try:
        proc.wait(timeout=10)
    except Exception:
        pass


def run_subprocess_with_tree_kill(
    command: list[str],
    *,
    env: dict[str, str] | None = None,
    timeout: int | float | None = None,
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text: bool = True,
) -> subprocess.CompletedProcess:
    """Run a subprocess in an isolated Job Object (Windows, bound BEFORE first instruction via
    CREATE_SUSPENDED) or session (POSIX) and unconditionally terminate the entire tree on timeout."""
    CREATE_SUSPENDED = 0x00000004
    popen_kwargs: dict = {
        "env": env,
        "stdout": stdout,
        "stderr": stderr,
        "text": text,
    }
    job_handle = None
    if os.name == "nt":
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) | CREATE_SUSPENDED
        job_handle = _create_windows_kill_on_close_job()
        if not job_handle:
            raise OSError("Failed to create or configure Windows Job Object; refusing to launch unprotected subprocess.")
        popen_kwargs["creationflags"] = flags
    else:
        popen_kwargs["start_new_session"] = True

    try:
        proc = subprocess.Popen(command, **popen_kwargs)
    except Exception:
        if os.name == "nt" and job_handle is not None:
            import ctypes
            from ctypes import wintypes
            kernel32 = ctypes.windll.kernel32
            kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            kernel32.CloseHandle.restype = wintypes.BOOL
            try:
                kernel32.CloseHandle(job_handle)
            except Exception:
                pass
        raise

    if os.name == "nt":
        import ctypes
        from ctypes import wintypes
        kernel32 = ctypes.windll.kernel32
        kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        kernel32.AssignProcessToJobObject.restype = wintypes.BOOL
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL
        try:
            assigned = kernel32.AssignProcessToJobObject(job_handle, wintypes.HANDLE(int(proc._handle)))
            if not assigned:
                raise OSError(f"AssignProcessToJobObject failed for suspended child process {proc.pid}; refusing to resume.")
            resumed = _resume_suspended_process_threads(proc.pid)
            if resumed == 0:
                raise OSError(f"Failed to resume suspended child process {proc.pid}")
        except Exception:
            _terminate_process_tree(proc, job_handle=job_handle)
            try:
                kernel32.CloseHandle(job_handle)
            except Exception:
                pass
            raise

    effective_timeout = timeout if (timeout is not None and timeout > 0) else None
    try:
        out, err = proc.communicate(timeout=effective_timeout)
    except subprocess.TimeoutExpired:
        _terminate_process_tree(proc, job_handle=job_handle)
        raise
    finally:
        if os.name == "nt" and job_handle is not None:
            try:
                import ctypes
                from ctypes import wintypes
                kernel32 = ctypes.windll.kernel32
                kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
                kernel32.CloseHandle.restype = wintypes.BOOL
                kernel32.CloseHandle(job_handle)
            except Exception:
                pass
    return subprocess.CompletedProcess(command, proc.returncode, out, err)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def safe_extract(
    archive: Path,
    destination: Path,
    *,
    max_files: int = MAX_ZIP_FILES,
    max_single_bytes: int = MAX_ZIP_SINGLE_BYTES,
    max_total_bytes: int = MAX_ZIP_TOTAL_BYTES,
    max_ratio: float = MAX_ZIP_RATIO,
) -> None:
    dest_root = destination.resolve()
    with zipfile.ZipFile(archive) as zf:
        members = zf.infolist()
        if len(members) > max_files:
            raise ValueError(f"ZIP contains too many entries ({len(members)} > {max_files})")
        total_uncompressed = 0
        for member in members:
            raw_name = member.filename
            win_path = PureWindowsPath(raw_name)
            name = PurePosixPath(raw_name.replace("\\", "/"))
            if (
                win_path.drive
                or win_path.is_absolute()
                or name.is_absolute()
                or ".." in name.parts
                or not name.parts
            ):
                raise ValueError(f"Unsafe ZIP member: {raw_name}")
            if (member.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError(f"ZIP symlink is not allowed: {raw_name}")
            if member.file_size > max_single_bytes:
                raise ValueError(f"ZIP entry exceeds single-file limit: {raw_name} ({member.file_size} bytes)")
            total_uncompressed += member.file_size
            if total_uncompressed > max_total_bytes:
                raise ValueError(f"ZIP total uncompressed size exceeds limit ({total_uncompressed} > {max_total_bytes})")
            if member.file_size > 1024 * 1024:
                if member.compress_size == 0 or (member.file_size / member.compress_size) > max_ratio:
                    raise ValueError(f"Suspicious ZIP compression ratio for entry: {raw_name}")
            target = (dest_root / Path(*name.parts)).resolve()
            if not target.is_relative_to(dest_root):
                raise ValueError(f"Unsafe ZIP extraction target: {raw_name}")
        zf.extractall(dest_root)


def find_payload(root: Path) -> Path:
    candidates = [p.parent for p in root.rglob("markdown.md") if p.is_file()]
    valid = [p for p in candidates if all((p / n).is_file() for n in REQUIRED)]
    if len(valid) != 1:
        raise ValueError(f"Expected one complete MinerU payload, found {len(valid)}")
    payload = valid[0]
    if not (payload / "markdown.md").read_text(encoding="utf-8").strip():
        raise ValueError("Markdown is empty")
    for name in REQUIRED - {"markdown.md"}:
        json.loads((payload / name).read_text(encoding="utf-8"))
    return payload


def parse_one(pdf: Path, output: Path, mineru: str, tier: str, model_source: str | None,
              pages: str, ocr_mode: str, timeout: int = DEFAULT_PARSE_TIMEOUT_SECONDS) -> str:
    suffix = "" if pages == "all" else ("__pages_" + pages.replace(",", "_").replace("-", "to")
                                            + "__" + tier + "_" + ocr_mode)
    target = output / (pdf.stem + suffix)
    if target.exists():
        # Existing chunks checked out from Git may omit middle_json.json; require markdown + structured_content.
        if not ((target / "markdown.md").is_file() and (target / "structured_content.json").is_file()):
            raise ValueError(f"Existing result is missing markdown.md or structured_content.json: {target}")
        if not (target / "markdown.md").read_text(encoding="utf-8").strip():
            raise ValueError(f"Existing markdown.md is empty: {target}")
        json.loads((target / "structured_content.json").read_text(encoding="utf-8"))
        record_path = target / "parse_record.json"
        if not record_path.is_file():
            raise ValueError(f"Existing result has no parse_record.json: {target}")
        record = json.loads(record_path.read_text(encoding="utf-8"))
        if (
            record.get("source_sha256") != sha256(pdf)
            or record.get("pages", "all") != pages
            or record.get("tier") != tier
            or record.get("ocr_mode") != ocr_mode
        ):
            raise ValueError(f"Existing result does not match source PDF/pages/tier/ocr_mode: {target}")
        return f"SKIP {pdf.name}: {target} already exists"
    output.mkdir(parents=True, exist_ok=True)
    started = datetime.now(timezone.utc).isoformat()
    with tempfile.TemporaryDirectory(prefix="mineru_", dir=output) as tmp:
        work = Path(tmp)
        raw = work / "raw"
        raw.mkdir()
        command = [mineru, "parse", str(pdf), "-o", str(raw), "--format", "zip",
                   "--tier", tier, "--pages", pages, "--ocr-mode", ocr_mode]
        env = os.environ.copy()
        if model_source:
            env["MINERU_MODEL_SOURCE"] = model_source
        log = work / "mineru.log"
        try:
            with log.open("w", encoding="utf-8") as stream:
                result = run_subprocess_with_tree_kill(
                    command,
                    stdout=stream,
                    stderr=subprocess.STDOUT,
                    env=env,
                    timeout=timeout if timeout > 0 else None,
                    text=True,
                )
        except subprocess.TimeoutExpired as exc:
            failure = output / f"{pdf.stem}.timeout.log"
            if log.is_file():
                shutil.copy2(log, failure)
            raise TimeoutError(f"MinerU timed out after {timeout}s on {pdf.name}; see {failure}") from exc
        if result.returncode:
            failure = output / f"{pdf.stem}.failed.log"
            shutil.copy2(log, failure)
            raise RuntimeError(f"MinerU exited {result.returncode}; see {failure}")
        archives = list(raw.rglob("*.zip"))
        if len(archives) != 1:
            raise ValueError(f"Expected one ZIP for {pdf.name}, found {len(archives)}")
        extracted = work / "extracted"
        extracted.mkdir()
        safe_extract(archives[0], extracted)
        payload = find_payload(extracted)
        staged = work / "staged"
        shutil.copytree(payload, staged)
        shutil.copy2(archives[0], staged / "mineru_result.zip")
        shutil.copy2(log, staged / "mineru.log")
        record = {
            "source_pdf": pdf.name,
            "source_sha256": sha256(pdf),
            "tier": tier,
            "pages": pages,
            "ocr_mode": ocr_mode,
            "model_source": model_source or os.environ.get("MINERU_MODEL_SOURCE", "default"),
            "started_at_utc": started,
            "completed_at_utc": datetime.now(timezone.utc).isoformat(),
            "command": [Path(mineru).name, "parse", pdf.name, "--format", "zip",
                        "--tier", tier, "--pages", pages, "--ocr-mode", ocr_mode],
        }
        (staged / "parse_record.json").write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        staged.rename(target)
    return f"OK {pdf.name} -> {target / 'markdown.md'}"


def main() -> int:
    parser = argparse.ArgumentParser(description="Parse PDF files with MinerU 4.x and preserve full ZIP evidence")
    parser.add_argument("input", type=Path, help="One PDF or a directory containing PDFs")
    parser.add_argument("--output", type=Path, help="Parsed output directory (default: sibling parsed/)")
    parser.add_argument("--tier", choices=("flash", "basic", "standard", "advanced"), default="basic")
    parser.add_argument("--pages", default="all", help="PDF pages, e.g. 49,197 or 246-250; default all")
    parser.add_argument("--ocr-mode", choices=("auto", "txt", "ocr"), default="auto")
    parser.add_argument("--mineru", default="mineru-kit", help="Path to mineru-kit executable")
    parser.add_argument("--model-source", choices=("huggingface", "modelscope", "local"))
    parser.add_argument("--timeout", type=int, default=DEFAULT_PARSE_TIMEOUT_SECONDS,
                        help="Subprocess timeout in seconds (0 disables timeout)")
    parser.add_argument("--all", action="store_true", help="Required to process multiple PDFs")
    args = parser.parse_args()
    source = args.input.resolve()
    if source.is_file() and source.suffix.lower() == ".pdf":
        files = [source]
        default_output = source.parent.parent / "parsed" if source.parent.name.lower() == "original" else source.parent / "parsed"
    elif source.is_dir():
        files = sorted(p for p in source.iterdir() if p.is_file() and p.suffix.lower() == ".pdf")
        default_output = source.parent / "parsed" if source.name.lower() == "original" else source / "parsed"
    else:
        parser.error("Input must be a PDF or a directory")
    if not files:
        parser.error("No PDF files found")
    if len(files) > 1 and not args.all:
        parser.error(f"Found {len(files)} PDFs; pass one PDF for a pilot or add --all")
    if args.pages != "all" and len(files) != 1:
        parser.error("--pages is only supported with a single PDF in this wrapper")
    if args.pages != "all" and not re.fullmatch(r"[0-9rR,\-]+", args.pages):
        parser.error("Invalid --pages syntax; use numbers, ranges, commas or rN")
    if shutil.which(args.mineru) is None and not Path(args.mineru).is_file():
        parser.error(f"MinerU executable not found: {args.mineru}")
    output = (args.output or default_output).resolve()
    failures = 0
    for pdf in files:
        try:
            print(parse_one(pdf, output, args.mineru, args.tier, args.model_source,
                            args.pages, args.ocr_mode, timeout=args.timeout), flush=True)
        except Exception as exc:
            failures += 1
            print(f"FAIL {pdf.name}: {exc}", file=sys.stderr, flush=True)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
