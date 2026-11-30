"""Local FastAPI server for automatic PDF upload -> dataset dedup / MinerU Markdown conversion.

Architectural boundary:
  This service is strictly a local PDF preprocessing & deduplication utility.
  It does NOT modify SQLite memory tables and does NOT perform Memory Extraction
  or Memory Update. It listens on 127.0.0.1 by default; binding a non-loopback
  host requires an explicit PDF_SERVICE_TOKEN (>= 16 chars).
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
import hashlib
import hmac
import os
from pathlib import Path
import re
import tempfile
import threading
import time
import uuid

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

import auto_convert_pdf as acp

MAX_UPLOAD_BYTES = 100 * 1024 * 1024  # 100 MB
UPLOAD_CHUNK_BYTES = 64 * 1024
MAX_CONCURRENT_UPLOADS = 4
MAX_PENDING_JOBS = 10
JOB_TTL_SECONDS = 3600
MAX_JOB_HISTORY = 200
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
ALLOWED_ORIGINS = {
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:4173",
    "http://localhost:4173",
}
TERMINAL_STATUSES = {"completed", "failed", "timeout", "needs_review"}

DATASET_ROOT = Path(os.environ.get("PDF_DATASET_ROOT", str(acp.DEFAULT_DATASET_ROOT))).resolve()


def validate_bind_config(host: str, token: str | None) -> None:
    normalized = host.strip().lower()
    if normalized not in LOOPBACK_HOSTS:
        if not token or len(token.strip()) < 16:
            raise RuntimeError(
                f"Refusing to bind non-loopback host '{host}' without PDF_SERVICE_TOKEN (>= 16 characters)."
            )


def _authorize_request(request: Request) -> None:
    origin = request.headers.get("origin")
    if origin and origin not in ALLOWED_ORIGINS:
        raise HTTPException(status_code=403, detail=f"禁止的请求来源：{origin}")
    configured_token = os.environ.get("PDF_SERVICE_TOKEN", "").strip()
    if configured_token:
        auth = request.headers.get("authorization", "")
        expected = f"Bearer {configured_token}"
        if not hmac.compare_digest(auth, expected):
            raise HTTPException(status_code=401, detail="缺少或无效的访问令牌。")


app = FastAPI(title="PDF Auto-Ingest & Deduplication Service", version="1.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=sorted(ALLOWED_ORIGINS),
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

_UPLOAD_SEMAPHORE = threading.Semaphore(MAX_CONCURRENT_UPLOADS)
_JOBS_LOCK = threading.Lock()
_JOBS: dict[str, dict] = {}
_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pdf-ingest")


def _prune_jobs_locked(now: float | None = None) -> None:
    ts = time.time() if now is None else now
    expired = [
        jid for jid, job in _JOBS.items()
        if job.get("status") in TERMINAL_STATUSES and (ts - float(job.get("updated_at", ts))) > JOB_TTL_SECONDS
    ]
    for jid in expired:
        _JOBS.pop(jid, None)
    if len(_JOBS) > MAX_JOB_HISTORY:
        finished = sorted(
            ((float(job.get("updated_at", 0)), jid) for jid, job in _JOBS.items() if job.get("status") in TERMINAL_STATUSES)
        )
        for _, jid in finished[: max(0, len(_JOBS) - MAX_JOB_HISTORY)]:
            _JOBS.pop(jid, None)


def _pending_job_count_locked() -> int:
    return sum(1 for job in _JOBS.values() if job.get("status") in {"queued", "processing"})


def _update_job(job_id: str, **updates: object) -> None:
    with _JOBS_LOCK:
        if job_id in _JOBS:
            _JOBS[job_id].update(updates)
            _JOBS[job_id]["updated_at"] = time.time()
            _prune_jobs_locked()


def _stream_upload_to_tempfile(file: UploadFile, max_bytes: int = MAX_UPLOAD_BYTES) -> tuple[Path, str, int]:
    """Stream upload directly to a temp file while validating %PDF- header, size limit, and SHA-256."""
    tmp_dir = Path(tempfile.gettempdir()) / "pdf_ingest_uploads"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    staged_pdf = tmp_dir / f"{uuid.uuid4().hex[:12]}.pdf"
    hasher = hashlib.sha256()
    total = 0
    first_chunk = True
    try:
        with staged_pdf.open("wb") as out:
            while True:
                chunk = file.file.read(UPLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                if first_chunk:
                    first_chunk = False
                    if not chunk.startswith(b"%PDF-"):
                        raise HTTPException(status_code=400, detail="文件内容不是有效的 PDF（缺少 %PDF- 文件头）。")
                total += len(chunk)
                if total > max_bytes:
                    raise HTTPException(status_code=413, detail="PDF 文件大小不能超过 100 MB。")
                hasher.update(chunk)
                out.write(chunk)
        if total == 0:
            raise HTTPException(status_code=400, detail="上传文件为空。")
        return staged_pdf, hasher.hexdigest(), total
    except Exception:
        staged_pdf.unlink(missing_ok=True)
        raise


def _run_background_conversion(
    job_id: str,
    temp_pdf: Path,
    original_filename: str,
    company_id: str | None,
) -> None:
    try:
        _update_job(job_id, status="processing", stage="starting", message="已进入解析槽位，开始处理...")
        result = acp.convert_or_reuse_pdf(
            temp_pdf,
            DATASET_ROOT,
            original_filename=original_filename,
            company_id=company_id,
            progress_cb=lambda stage, msg: _update_job(
                job_id, status="processing", stage=stage, message=msg
            ),
        )
        final_status = "needs_review" if result.get("status") == "needs_review" else "completed"
        _update_job(
            job_id,
            status=final_status,
            stage=final_status,
            message=result["message"],
            result=result,
        )
    except TimeoutError as exc:
        _update_job(
            job_id,
            status="timeout",
            stage="timeout",
            error=str(exc),
            message=f"PDF 解析超时：{exc}",
        )
    except Exception as exc:
        _update_job(
            job_id,
            status="failed",
            stage="failed",
            error=str(exc),
            message=f"PDF 解析失败：{exc}",
        )
    finally:
        try:
            temp_pdf.unlink(missing_ok=True)
        except OSError:
            pass


@app.get("/api/pdf/health", dependencies=[Depends(_authorize_request)])
def health() -> dict:
    entries = acp.build_dataset_index(DATASET_ROOT)
    with _JOBS_LOCK:
        _prune_jobs_locked()
        pending = _pending_job_count_locked()
    return {
        "status": "ok",
        "dataset_root": DATASET_ROOT.name,
        "indexed_count": len(entries),
        "pending_jobs": pending,
        "max_pending_jobs": MAX_PENDING_JOBS,
    }


@app.get("/api/pdf/index", dependencies=[Depends(_authorize_request)])
def list_index() -> dict:
    entries = acp.build_dataset_index(DATASET_ROOT)
    return {
        "count": len(entries),
        "items": [asdict(entry) for entry in entries],
    }


@app.post("/api/pdf/upload", dependencies=[Depends(_authorize_request)])
def upload_pdf(
    file: UploadFile = File(...),
    company_id: str | None = Form(default=None),
) -> JSONResponse:
    filename = file.filename or "upload.pdf"
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="仅支持上传 .pdf 文件。")

    validated_company: str | None = None
    if company_id is not None and company_id.strip():
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", company_id.strip()):
            raise HTTPException(status_code=400, detail="非法的 company_id 参数。")
        validated_company = company_id.strip()

    if not _UPLOAD_SEMAPHORE.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="当前并发上传请求过多，请稍后重试。")

    staged_pdf: Path | None = None
    handed_off = False
    try:
        staged_pdf, digest, _ = _stream_upload_to_tempfile(file, max_bytes=MAX_UPLOAD_BYTES)
        existing = acp.find_existing_by_sha256(digest, DATASET_ROOT, company_id=validated_company)
        if existing is not None:
            md_file = DATASET_ROOT / existing.markdown_rel_path
            payload = {
                "status": "reused",
                "cache_hit": True,
                "sha256": existing.sha256,
                "company_id": existing.company_id,
                "source_pdf_name": existing.source_pdf_name,
                "uploaded_filename": filename,
                "markdown_name": existing.markdown_name,
                "markdown_rel_path": existing.markdown_rel_path,
                "parsed_dir_rel": existing.parsed_dir_rel,
                "pages": existing.pages,
                "tier": existing.tier,
                "ocr_mode": existing.ocr_mode,
                "markdown": md_file.read_text(encoding="utf-8"),
                "message": f"命中已有数据集（{existing.company_id} / {existing.source_pdf_name}），直接复用已有 Markdown，无需重复解析。",
            }
            return JSONResponse(status_code=200, content=payload)

        job_id = uuid.uuid4().hex[:12]
        with _JOBS_LOCK:
            _prune_jobs_locked()
            if _pending_job_count_locked() >= MAX_PENDING_JOBS:
                raise HTTPException(
                    status_code=429,
                    detail=f"后台解析队列已满（上限 {MAX_PENDING_JOBS}），请等待当前任务完成后重试。",
                )
            _JOBS[job_id] = {
                "job_id": job_id,
                "status": "queued",
                "stage": "queued",
                "sha256": digest,
                "uploaded_filename": filename,
                "company_id": validated_company,
                "message": "数据集未命中，已加入后台自动解析队列...",
                "created_at": time.time(),
                "updated_at": time.time(),
            }

        _EXECUTOR.submit(_run_background_conversion, job_id, staged_pdf, filename, validated_company)
        handed_off = True

        return JSONResponse(
            status_code=202,
            content={
                "status": "processing",
                "cache_hit": False,
                "job_id": job_id,
                "sha256": digest,
                "uploaded_filename": filename,
                "message": "数据集未命中，正在后台自动解析 PDF 为 Markdown...",
            },
        )
    finally:
        if staged_pdf is not None and not handed_off:
            staged_pdf.unlink(missing_ok=True)
        _UPLOAD_SEMAPHORE.release()


@app.get("/api/pdf/jobs/{job_id}", dependencies=[Depends(_authorize_request)])
def get_job(job_id: str) -> dict:
    with _JOBS_LOCK:
        _prune_jobs_locked()
        job = _JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail=f"未找到任务：{job_id}")
        return dict(job)


@app.get("/api/pdf/markdown", dependencies=[Depends(_authorize_request)])
def read_markdown(path: str = Query(..., description="Relative path under dataset_files/data/")) -> dict:
    data_root = (DATASET_ROOT / "data").resolve()
    candidate = (DATASET_ROOT / path).resolve()
    if not candidate.is_relative_to(data_root) or candidate.suffix.lower() != ".md" or not candidate.is_file():
        raise HTTPException(status_code=404, detail="指定的 Markdown 文件不存在或越界。")
    return {
        "markdown_rel_path": candidate.relative_to(DATASET_ROOT).as_posix(),
        "markdown": candidate.read_text(encoding="utf-8"),
    }


if __name__ == "__main__":
    import uvicorn

    host = os.environ.get("PDF_SERVICE_HOST", "127.0.0.1")
    port = int(os.environ.get("PDF_SERVICE_PORT", "8765"))
    validate_bind_config(host, os.environ.get("PDF_SERVICE_TOKEN"))
    uvicorn.run(app, host=host, port=port)
