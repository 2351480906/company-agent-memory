# 企业公开信息披露数据集（C001–C004）

本目录为数据集仓库/分支的正式交付内容，收录 **4 家企业、共 25 份公开披露 PDF（合计 2,349 页）** 及其经 MinerU 4.x 本地分块解析、完整性审计与必要修复后的 Markdown 全文、图片与质检报告。

配套预处理代码、环境安装脚本、模型下载脚本及上传自动解析服务见同级目录 `../pdf_preprocessing/`。

---

## 一、数据集概览

| 企业目录 | 企业名称 / 简称 | 交易所 | 文档数 | 总页数 | 处理状态 |
| --- | --- | --- | ---: | ---: | --- |
| `C001` | 旭阳新材（874421） | 北交所（BSE） | 7 | 1,308 | 全部完成（4 份修复版，3 份直接通过） |
| `C002` | 深圳市广道数字技术股份有限公司 | 北交所（BSE） | 10 | 258 | 全部完成（3 份修复版，1 份扫描件精校版，6 份直接通过） |
| `C003` | 山东华鲁恒升化工股份有限公司（600426） | 上交所（SSE） | 4 | 506 | 全部完成（2 份修复版，2 份直接通过） |
| `C004` | 宁波方正汽车模具股份有限公司（300998） | 深交所（SZSE） | 4 | 277 | 全部完成（1 份修复版，3 份直接通过） |
| **合计** | **4 家企业** | — | **25** | **2,349** | **结构与页数覆盖全部通过，无断图** |

---

## 二、目录结构

```text
dataset_files/
├─ README.md                              # 本说明文档
├─ .gitignore                             # 忽略可重建的大体积分块中间产物
├─ data/
│  └─ Enterprise_Dataset/                 # 唯一正式数据入口（按企业编号统一命名）
│     ├─ C001/
│     │  ├─ original/                     # 原始官方 PDF（只读归档）
│     │  ├─ derived/                      # 文字层判型与任务记录（可选）
│     │  └─ parsed_chunked/               # 分块解析结果、最终 Markdown 与审计报告
│     ├─ C002/
│     │  ├─ original/
│     │  └─ parsed_chunked/
│     ├─ C003/
│     │  ├─ original/
│     │  └─ parsed_chunked/
│     └─ C004/
│        ├─ original/
│        └─ parsed_chunked/
├─ metadata/                              # 全部企业采集核验台账与下载日志（V2.2 / V2.3）
└─ reports/                               # 阶段性跨文档复核与交接记录
```

### 单个解析目录（`parsed_chunked/<文档目录>/`）文件说明

| 文件 / 目录 | 是否最终交付 | 说明 |
| --- | --- | --- |
| `combined_ocr_cleaned.md` | **最终版（优先级 1）** | 扫描件经 OCR 去重与视觉精校后的最终 Markdown（仅 `C002_item_007`） |
| `combined_repaired.md` | **最终版（优先级 2）** | 经矢量表格重建或原文字层回填修复缺漏数字后的最终 Markdown |
| `combined.md` | **最终版（优先级 3）** | 分块合并后直接通过审计的最终 Markdown |
| `chunks/*/images/*` | **必需依赖** | 最终 Markdown 中通过相对路径引用的文档插图/签章图片 |
| `chunks/*/structured_content.json`、`parse_record.json` | 元数据 | 分块结构化块信息与源文件 SHA-256 / 解析参数记录 |
| `merge_manifest.json` | 元数据 | 分块顺序、页码范围与边界页记录 |
| `quality_report.json` | 质检报告 | 逐页数字比对发现的候选缺漏页列表（`findings`） |
| `audit_report.json`、`audit_summary.md` | 审计报告 | 结构完整性、页数覆盖、图片链接与边界页核查结论 |
| `table_repair_report.json`、`table_repair_summary.md` | 修复报告 | 修复页明细与修复后数字复核结果（全部为 `pass`） |
| `ocr_repetition_cleanup_report.json`、`ocr_proofread_summary.md` | 扫描件报告 | 扫描件 OCR 重复折叠记录与逐页视觉精校记录 |
| `combined_hybrid_review.md`、`combined_hybrid_verified.md` | Git 忽略 | 审计阶段生成的中间对照稿，已在 `.gitignore` 排除，**不作为最终交付文件** |
| `chunks/*/mineru_result.zip`、`mineru.log`、`middle_json.json` | Git 忽略 | 体积较大的分块归档与日志，已在 `.gitignore` 排除 |
| `chunks/*/images/*_table_*.jpg` | Git 忽略 | 未被 Markdown 引用的 MinerU 表格切片截图（~540 MB），已在 `.gitignore` 排除 |
| `chunks/*/markdown.md` | 分块中间产物 | 单分块 Markdown（保留以支持克隆后执行 `-MergeOnly`），**切勿作为最终全文使用** |

---

## 三、最终 Markdown 选择规则

下游程序或人工读取 `parsed_chunked/<文档目录>/` 时，统一按以下优先级选取**唯一最终文件**：

1. 存在 `combined_ocr_cleaned.md` → 使用 `combined_ocr_cleaned.md`；
2. 否则存在 `combined_repaired.md` → 使用 `combined_repaired.md`；
3. 否则使用 `combined.md`。

Python 示例代码：

```python
from pathlib import Path

def select_final_markdown(parsed_dir: Path) -> Path:
    for name in ("combined_ocr_cleaned.md", "combined_repaired.md", "combined.md"):
        candidate = parsed_dir / name
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(f"No final Markdown found in {parsed_dir}")
```

---

## 四、25 份文档完整清单

### 1. C001（旭阳新材，7 份，1,308 页）

| 文档 ID | 标题 | 披露日期 | 页数 | 解析模式 | 最终文件（相对于 `C001/parsed_chunked/`） | 处理说明 |
| --- | --- | --- | ---: | --- | --- | --- |
| `C001_doc_001` | 招股说明书（申报稿） | 2025-12-30 | 465 | `flash/txt` | `C001_item_001_1767089772_086098_flash/combined_repaired.md` | 修复 12 页（矢量表格重建 9 页、原注释回退 3 页）；第 445 页视觉确认为假警报 |
| `C001_doc_002` | 第一轮审核问询函 | 2026-01-26 | 25 | `flash/txt` | `C001_item_002_1769430132_617459_flash/combined.md` | 直接通过 |
| `C001_doc_003` | 第一轮审核问询函回复 | 2026-05-26 | 539 | `flash/txt` | `C001_item_003_1779780617_925263_flash/combined_repaired.md` | 修复 10 页（矢量表格重建 4 页、文字层回退 6 页） |
| `C001_doc_004` | 第二轮审核问询函 | 2026-06-18 | 10 | `flash/txt` | `C001_item_004_1781779573_116268_flash/combined.md` | 直接通过 |
| `C001_doc_005` | 第二轮审核问询函回复 | 2026-07-17 | 150 | `flash/txt` | `C001_item_005_1784273413_746796_flash/combined_repaired.md` | 修复 3 页（矢量表格重建 1 页、文字层回退 2 页） |
| `C001_doc_006` | 会计师关于第二轮问询的专项说明 | 2026-07-17 | 117 | `flash/txt` | `C001_item_006_1784273416_086952_flash/combined_repaired.md` | 修复 1 页（文字层回退 1 页） |
| `C001_doc_007` | 上市委审议结果公告 | 2026-07-24 | 2 | `flash/txt` | `C001_item_007_1784889610_659665_flash/combined.md` | 直接通过 |

### 2. C002（广道数字，10 份，258 页）

| 文档 ID | 标题 | 披露日期 | 页数 | 解析模式 | 最终文件（相对于 `C002/parsed_chunked/`） | 处理说明 |
| --- | --- | --- | ---: | --- | --- | --- |
| `C002_doc_003` | 2024年年度业绩快报公告 | 2025-02-28 | 3 | `flash/txt` | `C002_item_001_flash/combined.md` | 直接通过 |
| `C002_doc_004` | 关于立案调查进展暨风险提示公告 | 2025-03-25 | 1 | `flash/txt` | `C002_item_002_flash/combined.md` | 直接通过 |
| `C002_doc_005` | 2024年年度报告（全文） | 2025-04-29 | 194 | `flash/txt` | `C002_item_003_flash/combined_repaired.md` | 修复 15 页（矢量表格重建 7 页、文字层回退 8 页；第 146 页会计差错更正表已人工对照原 PDF 视觉精校） |
| `C002_doc_001` | 关于收到北交所年报问询函的公告（2023年报） | 2024-05-23 | 4 | `flash/txt` | `C002_item_004_flash/combined.md` | 直接通过 |
| `C002_doc_002` | 关于对北交所年报问询函回复的公告（2023年报） | 2024-06-06 | 26 | `flash/txt` | `C002_item_005_flash/combined_repaired.md` | 修复 1 页（文字层回退 1 页） |
| `C002_doc_006` | 关于重要前期会计差错更正及追溯调整的说明 | 2025-04-29 | 7 | `flash/txt` | `C002_item_006_flash/combined_repaired.md` | 修复 1 页（第 6 页母公司现金流量表已人工对照原 PDF 视觉精校） |
| `C002_doc_007` | 会计师关于2024年度财务报表无法表示意见审计报告的专项说明 | 2025-04-29 | 8 | `standard/ocr` | `C002_item_007_standard_ocr/combined_ocr_cleaned.md` | 扫描件 OCR 去重 + 8 页逐页视觉精校（详见 `ocr_proofread_summary.md`） |
| `C002_doc_008` | 关于收到行政处罚事先告知书的公告 | 2025-06-13 | 5 | `flash/txt` | `C002_item_008_flash/combined.md` | 直接通过 |
| `C002_doc_009` | 关于收到行政处罚决定书的公告 | 2025-09-12 | 8 | `flash/txt` | `C002_item_009_flash/combined.md` | 直接通过 |
| `C002_doc_010` | 关于收到股票终止上市决定的公告 | 2025-11-12 | 2 | `flash/txt` | `C002_item_010_flash/combined.md` | 直接通过 |

### 3. C003（华鲁恒升，4 份，506 页）

| 文档 ID | 标题 | 披露日期 | 页数 | 解析模式 | 最终文件（相对于 `C003/parsed_chunked/`） | 处理说明 |
| --- | --- | --- | ---: | --- | --- | --- |
| `C003_doc_001` | 2024年年度报告 | 2025-03-29 | 180 | `flash/txt` | `C003_doc_001_2024年年度报告_flash/combined.md` | 直接通过 |
| `C003_doc_002` | 2025年半年度报告 | 2025-08-23 | 141 | `flash/txt` | `C003_doc_002_2025年半年度报告_flash/combined_repaired.md` | 修复 3 页（矢量表格重建 2 页、文字层回退 1 页） |
| `C003_doc_003` | 二元酸项目投产公告 | 2025-09-09 | 1 | `flash/txt` | `C003_doc_003_二元酸项目投产公告_flash/combined.md` | 直接通过 |
| `C003_doc_004` | 2025年年度报告 | 2026-03-31 | 184 | `flash/txt` | `C003_doc_004_2025年年度报告_flash/combined_repaired.md` | 修复 5 页（矢量表格重建 4 页含第 136 页在建工程表、文字层回退 1 页） |

### 4. C004（宁波方正，4 份，277 页）

| 文档 ID | 标题 | 披露日期 | 页数 | 解析模式 | 最终文件（相对于 `C004/parsed_chunked/`） | 处理说明 |
| --- | --- | --- | ---: | --- | --- | --- |
| `C004_doc_001` | 2025年年度报告全文 | 2026-04-29 | 268 | `flash/txt` | `C004_doc_001_2025年年度报告全文_flash/combined_repaired.md` | 修复 51 页（矢量表格重建 51 页，含 8 页紧容差重建；见下方说明） |
| `C004_doc_002` | 重大资产重组提示性公告 | 2025-04-16 | 3 | `flash/txt` | `C004_doc_002_重大资产重组提示性公告_flash/combined.md` | 直接通过 |
| `C004_doc_003` | 重大资产重组进展公告 | 2026-06-13 | 3 | `flash/txt` | `C004_doc_003_重大资产重组进展公告_flash/combined.md` | 直接通过 |
| `C004_doc_004` | 终止重大资产重组公告 | 2026-06-22 | 3 | `flash/txt` | `C004_doc_004_终止重大资产重组公告_flash/combined.md` | 直接通过 |

---

## 五、已知数据特性、来源合规与版本变更说明

1. **公开信息披露性质说明**：本数据集全部 25 份 PDF 均来自北交所、深交所及巨潮资讯网面向公众公开发布的上市公司法定信息披露公告/定期报告，不涉及任何企业非公开商业秘密、内部研报或私密数据（PR 合并前请与维护者确认 `CONTRIBUTING.md` / `AGENTS.md` 中“公开上市公司法定披露文件”与“非公开真实企业敏感资料”的区分例外条款）。
2. **版本变更记录（V2.1 → V2.3）**：按 V2.3 验收台账（[C003_C004_PDF验收台账_V2.3.csv](metadata/C003_C004_PDF验收台账_V2.3.csv)），`C003` 已由早期 V2.1 方案的福耀玻璃（600660）正式调整为**山东华鲁恒升化工股份有限公司（600426）**，对应 `C003_doc_001`–`C003_doc_004` 为 2024 年报、2025 半年报、二元酸项目投产公告及 2025 年报；早期 V2.1 方案文档仅作历史追溯参考，不再作为当前数据集基准。
3. **台账权威文件与运行目录约定**：
   - `metadata/` 中以 `source_manifest_v2.2.csv`（C001/C002）与 `C003_C004_PDF验收台账_V2.3.csv`（C003/C004）为唯一权威来源清单；同目录的 `download_log.csv`、`c002_download_log.csv`、`c001/c002_verification.*` 为采集阶段留痕副本；
   - `data/Enterprise_Dataset/C001–C004/` 为 25 份正式基准样本；运行本地预处理服务上传 PDF 时若未指定 `company_id`，文件会落盘到未归属通用上传集合 `data/Uploaded_Documents/<stem>_<full_sha256>/`，不属于 `C001–C004` 正式样本。
4. **`C002_item_007` 扫描件及高风险财务表人工视觉精校**：
   - `C002_item_007`（8 页纯扫描件）已在 `clean_ocr_repetitions.py` 基础上对照 200 DPI 渲染图完成全部 8 页逐字校对（补齐第 3 页 `3,220.63 万元` 逾期贷款与 `2025年3月25日` 冻结日期，修正文号 `CAC审字[2025]1212号`、信用代码 `911201166688390414（10-1）`，并清除第 8 页倒置 OCR 幻觉），详见同目录 `ocr_proofread_summary.md`；
   - `C002_item_003` 第 146 页（母公司资产负债表续表与母公司利润表差错更正）及 `C002_item_006` 第 6 页（母公司现金流量表差错更正）亦已对照原 PDF 渲染图像完成人工逐行视觉精校，彻底消除无竖线表格的表头断裂与列拆分问题。
5. **少量文字层回退页**：C001–C003 中共有 23 个零散页采用原 PDF 文字层回退（含 C001 招股书 3 个注释页，均已在各文档 `table_repair_summary.md` 中列明），数字完整无缺失，但对应页面呈线性文本格式。
6. **`C004_doc_001` 官方来源锁定与双 SHA-256 核验留痕**：
   - 已锁定巨潮资讯网官方直链 `https://static.cninfo.com.cn/finalpage/2026-04-29/1225239507.PDF` 并与本地归档文件完成**字节级双 SHA-256 与字节长度比对完全一致**（`remote_sha256 == local_sha256 == 49971c25e2e50c8fdda18a52a3bcc9ee19f5d6e320551f68901b5eb5a98c49d0`，`remote_content_length == local_content_length == 6,321,996` 字节），完整可复现核验记录见 [C004_doc_001_cninfo_hash_verification.json](metadata/C004_doc_001_cninfo_hash_verification.json)；
   - `C004_doc_001` 修复版（12 张插图）相较 `combined.md`（27 张）减少的 15 处图片块，经核实均为 MinerU 将复杂财务表误判为图片所切出的表头/表格截图，已在修复版中替换为完整 Markdown 表格，并非遗漏图表。
7. **C001 招股书目录说明**：`C001_item_001_1767089772_086098_flash` 仅保留最终 `combined_repaired.md` 与分块结构化数据，不含原始 `combined.md`。

---

## 六、Git 提交说明

本目录可直接作为独立数据集仓库或分支提交。`.gitignore` 已自动排除以下可重建大体积或中间产物，提交前无需手动删除：

- `**/mineru_result.zip`、`**/mineru.log`、`**/middle_json.json`
- `**/images/*_table_*.jpg`（无引用的 MinerU 表格切片图，约 540 MB）
- `**/combined_hybrid_review.md`、`**/combined_hybrid_verified.md`（中间复核稿）
