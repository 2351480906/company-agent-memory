"""Local FastAPI server for automatic PDF upload -> dataset dedup / MinerU Markdown conversion.

Designed to connect with the company-agent-memory React + Vite frontend
(proxied at /api/pdf -> http://127.0.0.1:8765).
"""

from __future__ import annotations

from dataclasses import asdict
import os
from pathlib import Path
import tempfile
import threading
import time
import uuid

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

import auto_convert_pdf as acp

MAX_UPLOAD_BYTES = 100 * 1024 * 1024  # 100 MB
DATASET_ROOT = Path(os.environ.get("PDF_DATASET_ROOT", str(acp.DEFAULT_DATASET_ROOT))).resolve()

app = FastAPI(title="PDF Auto-Ingest & Deduplication Service", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "http://127.0.0.1:4173",
        "http://localhost:4173",
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

_PARSE_LOCK = threading.Lock()
_JOBS_LOCK = threading.Lock()
_JOBS: dict[str, dict] = {}


def _update_job(job_id: str, **updates: object) -> None:
    with _JOBS_LOCK:
        if job_id in _JOBS:
            _JOBS[job_id].update(updates)
            _JOBS[job_id]["updated_at"] = time.time()


def _run_background_conversion(
    job_id: str,
    temp_pdf: Path,
    original_filename: str,
    company_id: str | None,
) -> None:
    try:
        _update_job(job_id, status="queued", stage="queued", message="排队等待 MinerU 解析槽位...")
        with _PARSE_LOCK:
            result = acp.convert_or_reuse_pdf(
                temp_pdf,
                DATASET_ROOT,
                original_filename=original_filename,
                company_id=company_id,
                progress_cb=lambda stage, msg: _update_job(
                    job_id, status="processing", stage=stage, message=msg
                ),
            )
        _update_job(
            job_id,
            status="completed",
            stage="completed",
            message=result["message"],
            result=result,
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


@app.get("/api/pdf/health")
def health() -> dict:
    entries = acp.build_dataset_index(DATASET_ROOT)
    return {
        "status": "ok",
        "dataset_root": DATASET_ROOT.name,
        "indexed_count": len(entries),
    }


@app.get("/api/pdf/index")
def list_index() -> dict:
    entries = acp.build_dataset_index(DATASET_ROOT)
    return {
        "count": len(entries),
        "items": [asdict(entry) for entry in entries],
    }


@app.post("/api/pdf/upload")
def upload_pdf(
    file: UploadFile = File(...),
    company_id: str | None = Form(default=None),
) -> JSONResponse:
    filename = file.filename or "upload.pdf"
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="仅支持上传 .pdf 文件。")

    raw = file.file.read(MAX_UPLOAD_BYTES + 1)
    if not raw:
        raise HTTPException(status_code=400, detail="上传文件为空。")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="PDF 文件大小不能超过 100 MB。")
    if not raw.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="文件内容不是有效的 PDF（缺少 %PDF- 文件头）。")

    digest = acp.sha256_bytes(raw)
    existing = acp.find_existing_by_sha256(digest, DATASET_ROOT)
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

    # Cache miss -> stage temporary PDF and run background MinerU conversion
    tmp_dir = Path(tempfile.gettempdir()) / "pdf_ingest_uploads"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    job_id = uuid.uuid4().hex[:12]
    staged_pdf = tmp_dir / f"{job_id}.pdf"
    staged_pdf.write_bytes(raw)

    with _JOBS_LOCK:
        _JOBS[job_id] = {
            "job_id": job_id,
            "status": "queued",
            "stage": "queued",
            "sha256": digest,
            "uploaded_filename": filename,
            "company_id": company_id,
            "message": "数据集未命中，已加入后台自动解析队列...",
            "created_at": time.time(),
            "updated_at": time.time(),
        }

    worker = threading.Thread(
        target=_run_background_conversion,
        args=(job_id, staged_pdf, filename, company_id),
        daemon=True,
    )
    worker.start()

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


@app.get("/api/pdf/jobs/{job_id}")
def get_job(job_id: str) -> dict:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail=f"未找到任务：{job_id}")
        return dict(job)


@app.get("/api/pdf/markdown")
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
    uvicorn.run(app, host=host, port=port)
