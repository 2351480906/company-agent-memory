# PDF 转 Markdown 标准工作流

在 `pdf_preprocessing` 目录打开 PowerShell。本地虚拟环境与 MinerU 模型位于上一级工作区根目录，数据集位于同级的 `../dataset_files/data`。

> 首次部署请先完成 [README.md](README.md) 中的 `setup_env.ps1` 环境安装与 `download_mineru_models.ps1` 模型下载。

## 1. 判型（不运行 MinerU）

```powershell
..\.venv_mineru\Scripts\python.exe .\prepare_pdf_job.py `
  '..\dataset_files\data\Enterprise_Dataset\企业目录\original\文件.pdf'
```

脚本会检查 PDF 文字层并打印推荐解析命令：原生 PDF 使用 `flash + txt`；混合或扫描 PDF 使用 `standard + auto/ocr`。

## 2. 分段解析与合并

原生电子 PDF：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\run_mineru_chunked.ps1 `
  -InputPath '..\dataset_files\data\Enterprise_Dataset\企业目录\original\文件.pdf' `
  -ChunkSize 50 -Tier flash -OcrMode txt `
  -OutputDir '..\dataset_files\data\Enterprise_Dataset\企业目录\parsed_chunked\文件_flash'
```

扫描件 PDF（优先使用 DirectML）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\run_mineru_chunked.ps1 `
  -InputPath '..\dataset_files\data\Enterprise_Dataset\企业目录\original\扫描件.pdf' `
  -ChunkSize 50 -Tier standard -OcrMode ocr -UseDirectML `
  -OutputDir '..\dataset_files\data\Enterprise_Dataset\企业目录\parsed_chunked\扫描件_standard_ocr'
```

中断后重新执行相同命令会自动跳过已完成分段。退出码 `2` 表示发现候选内容缺漏页，而不是 MinerU 失败。

## 3. 审计（不运行 MinerU）

```powershell
..\.venv_mineru\Scripts\python.exe .\audit_chunked_output.py `
  '..\dataset_files\data\Enterprise_Dataset\企业目录\original\文件.pdf' `
  '..\dataset_files\data\Enterprise_Dataset\企业目录\parsed_chunked\文件_flash'
```

重点检查生成的 `audit_report.json` 与 `audit_summary.md`（分段覆盖、页码连续性、图片链接和 PDF 文字层数字差异）。

## 4. 按需修复或 OCR 去重

原生 PDF 发现确认缺漏页时，按版式指定矢量表格重建页或文字层回退页：

```powershell
..\.venv_mineru\Scripts\python.exe .\repair_mineru_output.py `
  '..\dataset_files\data\Enterprise_Dataset\企业目录\original\文件.pdf' `
  '..\dataset_files\data\Enterprise_Dataset\企业目录\parsed_chunked\文件_flash' `
  --table-pages 89,138 `
  --source-text-pages 15
```

扫描件 OCR 存在连续重复片段时：

```powershell
..\.venv_mineru\Scripts\python.exe .\clean_ocr_repetitions.py `
  '..\dataset_files\data\Enterprise_Dataset\企业目录\parsed_chunked\扫描件_standard_ocr'
```
