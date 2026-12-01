# PDF 数据预处理工具集（MinerU 4.x）

本目录提供面向交易所公告、招股说明书、年报及扫描件 PDF 的本地化 **PDF → Markdown** 预处理流水线：

> **文字层判型 → 分块解析与合并 → 结构与数字完整性审计 → 问题页修复 / 扫描件 OCR 去重**

本目录设计为独立代码模块，可直接提交到代码仓库/分支。本地虚拟环境（`.venv_mineru`、`.venv_mineru_dml`）、MinerU 模型权重（`.mineru_home/models/`）及缓存均保存在上一级工作区根目录，不会提交到 Git。

---

## 一、环境与目录约定

建议工作区根目录布局如下：

```text
dataset/                              # 上一级运行根目录（本地环境与模型放此处）
├─ pdf_preprocessing/                 # 本目录（代码仓库/分支）
├─ dataset_files/                     # 数据仓库/分支（同级目录）
│  └─ data/Enterprise_Dataset/<企业>/
│     ├─ original/                    # 原始 PDF
│     ├─ derived/                     # 文字层判型与任务记录
│     └─ parsed_chunked/              # 分块解析、合并 Markdown 与审计报告
├─ .venv_mineru/                      # 常规环境（flash / basic 原生 PDF）
├─ .venv_mineru_dml/                  # DirectML 环境（Windows 扫描件 standard+ocr）
└─ .mineru_home/                      # MinerU 配置与本地模型权重（~1.5 GB）
   ├─ config.yaml
   └─ models/
      ├─ MinerU-4_models_onnx/
      └─ MinerU2.5-Pro-2605-1.2B-GGUF/
```

---

## 二、快速部署（新机器从零搭建）

**前置要求**：Windows PowerShell，Python **3.12**（MinerU 4.2.3 要求 `>=3.11, <3.15`；如已安装 `uv` 会优先自动加速安装）。

在 `pdf_preprocessing/` 目录打开 PowerShell：

```powershell
Set-Location '.\pdf_preprocessing'
```

### 1. 安装虚拟环境与依赖

- **仅安装常规环境**（`.venv_mineru`，适合原生电子 PDF）：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_env.ps1 -Target default
  ```
- **同时安装常规环境 + DirectML 环境**（`.venv_mineru` + `.venv_mineru_dml`，推荐，完整支持原生 PDF 与扫描件 OCR）：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_env.ps1 -Target all
  ```
- 国内网络可附加镜像源加速（示例使用清华源）：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_env.ps1 -Target all -IndexUrl https://pypi.tuna.tsinghua.edu.cn/simple
  ```

依赖清单说明：
- `requirements.txt`：`mineru==4.2.3`、`pypdf==7.1.1`、`PyMuPDF==1.26.5`（注：Windows x64 平台上 `mineru==4.2.3` 默认附带 `onnxruntime-directml`，不依赖 CUDA）
- `requirements-dml.txt`：显式锁定 `onnxruntime-directml>=1.23,<2`，配合 `run_mineru_chunked.ps1 -UseDirectML` 开启 `MINERU_MODEL_ONNX_DEVICE=gpu` 加速扫描件 OCR

### 2. 下载并校验 MinerU 模型权重

由于 MinerU 4.x 本地权重约 **1.5 GB**，不直接提交到 Git，使用脚本按需下载与校验即可：

- **下载完整 `standard` 档位权重（推荐，覆盖 `flash`/`basic`/`standard` 全场景）**：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\download_mineru_models.ps1 -Tier standard -Source modelscope
  ```
- **仅解析原生 PDF 时，可只下载 `basic` 档位权重（仅 ONNX 小模型）**：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\download_mineru_models.ps1 -Tier basic -Source modelscope
  ```
- **查看当前模型就绪状态（不下载）**：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\download_mineru_models.ps1 -ShowOnly
  ```
- **仅离线校验本地模型完整性**：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\download_mineru_models.ps1 -VerifyOnly -Tier standard
  ```

> **海外网络或镜像切换**：下载脚本将 `-Source modelscope` 改为 `-Source huggingface`；解析脚本（`run_mineru_chunked.ps1` / `run_mineru.ps1`）默认继承 `.mineru_home/config.yaml` 配置，也可显式传入 `-ModelSource huggingface` 或 `-ModelSource modelscope` 覆盖。  
> **离线/内网部署**：先在联网机器执行 `download_mineru_models.ps1 -Tier standard` 并确认 `-VerifyOnly` 返回成功（补齐完整 ONNX 与 VLM 仓库文件），再将 `.mineru_home/` 目录完整拷贝到目标机器的上一级工作区根目录 `..\.mineru_home\` 即可离线运行。

---

## 三、标准处理流程

详细操作命令见 [PDF_PREPROCESSING_WORKFLOW.md](PDF_PREPROCESSING_WORKFLOW.md)，核心步骤如下：

### 步骤 1：文字层判型（不调用 MinerU）

```powershell
..\.venv_mineru\Scripts\python.exe .\prepare_pdf_job.py `
  '..\dataset_files\data\Enterprise_Dataset\<企业>\original\<文件>.pdf'
```

- 原生电子 PDF（文字层覆盖率 ≥ 90%）：推荐 `flash + txt`
- 混合型 PDF（50%–90%）：推荐 `standard + auto`
- 扫描件 PDF（< 50%）：推荐 `standard + ocr`

### 步骤 2：分块解析与合并

- **原生电子 PDF（常规环境）**：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\run_mineru_chunked.ps1 `
    -InputPath '..\dataset_files\data\Enterprise_Dataset\<企业>\original\<文件>.pdf' `
    -ChunkSize 50 -Tier flash -OcrMode txt `
    -OutputDir '..\dataset_files\data\Enterprise_Dataset\<企业>\parsed_chunked\<文件>_flash'
  ```
- **扫描件 PDF（Windows 优先加 `-UseDirectML`，避免部分显卡下 CUDA `standard+ocr` 卡死）**：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\run_mineru_chunked.ps1 `
    -InputPath '..\dataset_files\data\Enterprise_Dataset\<企业>\original\<扫描件>.pdf' `
    -ChunkSize 50 -Tier standard -OcrMode ocr -UseDirectML `
    -OutputDir '..\dataset_files\data\Enterprise_Dataset\<企业>\parsed_chunked\<扫描件>_standard_ocr'
  ```

> 中断后重复执行相同命令会自动跳过已完成分块；若仅需重新合并现有分块，可加 `-MergeOnly`。  
> **退出码 `2`** 表示 MinerU 解析成功，但数字比对发现了候选缺漏页（详见 `quality_report.json`），并非程序崩溃。

### 步骤 3：结构与数字完整性审计（不调用 MinerU）

```powershell
..\.venv_mineru\Scripts\python.exe .\audit_chunked_output.py `
  '..\dataset_files\data\Enterprise_Dataset\<企业>\original\<文件>.pdf' `
  '..\dataset_files\data\Enterprise_Dataset\<企业>\parsed_chunked\<输出目录>'
```

重点检查生成的 `audit_report.json` 与 `audit_summary.md`：
- `structural_errors` 必须为空；
- `covered_pages` 必须等于原 PDF 总页数；
- `broken_image_links` 必须为空；
- `confirmed_content_issue_pages` 非空时进入步骤 4（经视觉确认属 PDF 断行假警报的页码可通过 `--false-positive-pages 12,34` 排除）。

### 步骤 4：按需修复或 OCR 去重

- **原生 PDF 缺漏页修复（矢量表格重建 / 文字层回退）**：
  ```powershell
  ..\.venv_mineru\Scripts\python.exe .\repair_mineru_output.py `
    '..\dataset_files\data\Enterprise_Dataset\<企业>\original\<文件>.pdf' `
    '..\dataset_files\data\Enterprise_Dataset\<企业>\parsed_chunked\<输出目录>' `
    --table-pages 89,138 `
    --source-text-pages 15
  ```
  支持逗号和区间语法（如 `--table-pages 291-292,296`）；窄列财务表若默认容差粘连，可额外传 `--tight-table-pages <页码>` 将 PyMuPDF 容差由 6 收紧到 3。脚本输出 `combined_repaired.md`、`table_repair_report.json`、`table_repair_summary.md`，且不会改写原始 `combined.md`。

- **扫描件 OCR 连续重复清理**：
  ```powershell
  ..\.venv_mineru\Scripts\python.exe .\clean_ocr_repetitions.py `
    '..\dataset_files\data\Enterprise_Dataset\<企业>\parsed_chunked\<扫描件>_standard_ocr'
  ```
  脚本自动跳过 HTML/Markdown 表格块、折叠 OCR 异常重复长片段并输出 `combined_ocr_cleaned.md` 与 `ocr_repetition_cleanup_report.json`。若目标目录已存在 `combined_ocr_cleaned.md`（例如已人工视觉精校），脚本默认拒绝覆写，确需覆盖时必须显式传入 `--overwrite`。

---

## 四、最终 Markdown 选择规则

同一个 `parsed_chunked/<文档目录>/` 下可能保留原始合并结果与修复结果，下游程序按以下优先级选取最终全文（不要直接读取 `chunks/*/markdown.md`）：

1. `combined_ocr_cleaned.md`（扫描件 OCR 清洗版）
2. `combined_repaired.md`（数字、文字层或矢量表格修复版）
3. `combined.md`（直接审计通过的合并版）

> `combined_hybrid_review.md` 与 `combined_hybrid_verified.md` 为审计阶段生成的人工对照复核稿，不作为最终交付文件。

---

## 五、脚本清单与职责

| 文件 | 类型 | 职责说明 |
| --- | --- | --- |
| `setup_env.ps1` | 部署 | 创建 `.venv_mineru` / `.venv_mineru_dml` 虚拟环境、安装依赖并初始化 `.mineru_home/config.yaml` |
| `download_mineru_models.ps1` | 模型 | 封装 `mineru-kit models`，一键下载、查看与校验本地 MinerU 权重 |
| `requirements.txt` | 依赖 | 常规环境与本地 FastAPI 服务核心依赖（`mineru`、`pypdf`、`PyMuPDF`、`fastapi`、`uvicorn`、`python-multipart`） |
| `requirements-dml.txt` | 依赖 | DirectML GPU 环境依赖（含 `onnxruntime-directml`） |
| `inspect_pdf_text_layer.py` | 判型 | 统计逐页文字层字符数，给出 `flash/txt` 或 `standard/ocr` 推荐 |
| `prepare_pdf_job.py` | 判型 | 调用 `inspect_pdf_text_layer.py`，生成任务记录并打印可直接复制的解析命令 |
| `run_mineru_chunked.ps1` | 解析（主入口） | **推荐日常使用**：按页分块调用 MinerU、自动续跑、合并全文并做数字比对 |
| `chunked_mineru.py` | 解析核心 | 被 `run_mineru_chunked.ps1` 调用，执行分块调度、校验、图片路径重写与 `combined.md` 合并 |
| `parse_pdfs_mineru.py` | 解析底层 | 单任务调用 `mineru-kit parse`、安全解压 ZIP、校验产出并写入 `parse_record.json` |
| `audit_chunked_output.py` | 审计 | 核查分块覆盖、源文件 SHA-256、页码连续性、图片链接与数字缺漏，生成 `audit_report.json` / `audit_summary.md` |
| `repair_mineru_output.py` | 修复（通用） | 对指定页执行 PyMuPDF 矢量表格重建或原文字层回填，生成 `combined_repaired.md` 与 `table_repair_report.json` |
| `clean_ocr_repetitions.py` | 清洗 | 清理扫描件 OCR 连续重复长片段，生成 `combined_ocr_cleaned.md` 与清洗报告 |
| `run_mineru.ps1` | 解析（整本/指定页） | 不分块的单次解析入口，适合**抽查指定页**（`-Pages 4,49,81`）或极短文档试点 |
| `verify_mineru_output.py` | 审计（单次） | 配合 `run_mineru.ps1` 做单目录逐页数字比对并生成 `source_text_recovery.md` |
| `make_hybrid_markdown.py` | 复核（单次） | 配合 `run_mineru.ps1` 生成单目录复核稿 `markdown_hybrid_review.md` |
| `examples/c001_repair_mineru_tables.py` | 示例兼容 | 早期 C001 招股书修复脚本封装（保留以兼容历史命令；新文档请直接使用 `repair_mineru_output.py`） |
| `auto_convert_pdf.py` | 全自动编排 | 单入口自动流程：按 SHA-256（支持 `company_id` 范围）查重复用已通过完整验收的数据集 Markdown；未命中时不可变归档原件、临时目录解析并原子发布 |
| `pdf_ingest_server.py` | 本地 Web 服务 | 仅用于 PDF 预处理的本地 FastAPI 工具服务（`/api/pdf/health`、`/api/pdf/index`、`/api/pdf/upload`、`/api/pdf/jobs/{id}`、`/api/pdf/markdown`）；不触碰正式 SQLite 记忆表 |
| `start_pdf_service.ps1` | 服务启动 | 一键启动本地 PDF 自动解析与查重服务（默认强制监听 `127.0.0.1:8765`；非本机监听需显式设置 `-AuthToken` / `PDF_SERVICE_TOKEN`） |
| `tests/test_preprocessing.py` | 单元测试 | 覆盖折行数字拼接、符号敏感校验、跨列保守修复、表格清洗、OCR 去重、ZIP Bomb 安全与分块审计边界用例 |
| `tests/test_auto_convert.py` | 单元测试 + 可选集成测试 | 独立单测覆盖不可变全哈希归档、双进程并发安全、ASGI 请求体/并发限流、TestClient 真实 HTTP Origin/Bearer 鉴权、有界队列/无 Markdown 驻留与严格 QA 验收；当本地存在 `dataset_files/`（或显式设置 `PDF_DATASET_ROOT`）时自动加跑 45 份真实数据集集成核验 |

### 启动前端上传自动解析服务

> **模块边界说明**：`pdf_ingest_server.py` 仅作为**本地 PDF 预处理与查重工具服务**，不修改正式 SQLite 记忆表，也不承担 Memory Extraction / Memory Update 决策（仓库根 `AGENTS.md` 中的服务端 API 例外条款待维护者在 PR 合并时统一确认）。

在 `pdf_preprocessing/` 下启动本地 FastAPI 服务（默认仅监听 `http://127.0.0.1:8765`；即便直接通过 `uvicorn pdf_ingest_server:app` 启动，未设置 ≥16 位 `PDF_SERVICE_TOKEN` 时应用层仍强制拒绝非回环客户端/Host 请求；如需额外开发来源可通过逗号分隔环境变量 `PDF_ALLOWED_ORIGINS` 扩展），即可与 `company-agent-memory` 的 Vite 开发代理（`/api/pdf`）联调：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\start_pdf_service.ps1
```

- **归档目录约定**：上传时如指定 `company_id`（如 `C001`），原件与解析产物落盘于 `dataset_files/data/Enterprise_Dataset/<company_id>/`；未指定 `company_id` 时归档于未归属通用上传集合 `dataset_files/data/Uploaded_Documents/<stem>_<full_sha256>/`，不属于 `C001–C004` 正式基准样本。
- **异步任务与正文解耦**：`POST /api/pdf/upload` 命中缓存时返回 `200` 及 Markdown；未命中时返回 `202` 与 `job_id`。`GET /api/pdf/jobs/{job_id}` 仅返回任务状态与 `markdown_rel_path` 元数据（不在内存中长期缓存大段 Markdown 正文），任务完成后客户端按需调用 `GET /api/pdf/markdown?path=<markdown_rel_path>` 获取全文。
- **Git 忽略提示**：本地虚拟环境（`../.venv_mineru*`）与模型权重（`../.mineru_*`、`../.modelscope_cache`）位于上一级运行根目录，由仓库根目录 `.gitignore` 负责排除，不要直接 `git add -f`。

也可直接在命令行对单个 PDF 执行查重/自动转换：

```powershell
..\.venv_mineru\Scripts\python.exe .\auto_convert_pdf.py '路径\文件.pdf'
```

### 运行单元测试与可选集成测试

在 `pdf_preprocessing/` 目录下执行（使用 Python 标准库 `unittest`，**不依赖 `dataset_files/` 分支**，可在干净的 `feature/input-preprocessing` 检出中独立运行）：

```powershell
..\.venv_mineru\Scripts\python.exe -m unittest discover -s tests -v
```

当本地同时存在 `dataset_files/`（或通过 `PDF_DATASET_ROOT` 指向数据集目录）时，集成测试会自动额外校验 45 份规范化企业文档的完整索引与 SHA-256 复用。

---

## 六、常见问题排查

- **报错 `MinerU executable not found` / `Python environment is missing`**：先在 `pdf_preprocessing/` 下运行 `.\setup_env.ps1 -Target all`。
- **模型下载慢或超时**：确保使用 `-Source modelscope`（国内推荐），或更换网络/采用离线拷贝 `.mineru_home/models/`。
- **扫描件 `standard + ocr` 解析长时间卡死**：确认已通过 `.\setup_env.ps1 -Target dml` 安装 DirectML 环境，并在 `run_mineru_chunked.ps1` 中添加 `-UseDirectML`。
- **分块命令退出码为 `2`**：不是报错，代表数字完整性比对发现了候选缺漏页，继续执行 `audit_chunked_output.py` 查看具体页码即可。
