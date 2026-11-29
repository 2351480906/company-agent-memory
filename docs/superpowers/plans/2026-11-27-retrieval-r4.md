# Retrieval R4 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现冻结的 retrieveForRead/retrieveForUpdate 两个正式端口，形成可供 Agent 和协作者 Update 使用的真实 Memory 检索结果。

**Architecture:** 新增 Retrieval 服务协调冻结过滤器、R1 全量元数据选择、R2 当前混合召回、R3 历史快照和来源回溯。纯元数据、profile/synthesis、显式完整枚举走未截断候选路径；focused 语义查询走 R2/R3。公共结果只使用冻结的 hits/history/evidence/diagnostics，绝不把 Document/Context 单独包装成 Memory。为防止多次 Storage 门禁调用之间 Writer 改变结果，返回前重新选择并比对完整候选身份与快照。

**Tech Stack:** TypeScript、Node 24、SQLite、Zod、Vitest；无新依赖或迁移。

**Spec:** REQUIREMENTS.md §5/§6，docs/architecture/public-contracts.md、V1.3-contract-decisions.md、R1/R2/R3计划。

## Global Constraints

- 基线develop `2d16a7a307afb26a70caacb6aca074a318b0913a`：375项通过、1项真实Qwen烟测跳过。
- 不修改冻结src/domain、需求原文、main、001–008、Writer/IndexManager和Storage stash。
- Extraction/Update正式逻辑、Agent资料兜底、Profile/Synthesis生成仍在职责边界外。
- 模型未配置时不造向量、BM25、命中、证据或完整验收记录。

## Review Focus

- User→Auth→完整输入的顺序；可信公司只来自宿主，不来自Filter文本。
- Read显式完整范围与纯元数据不经Top-K；当前默认active和历史状态分开。
- Update as_of、目标ID及同主题/跨主题候选保留；索引失败/词法零命中不能授权ADD。
- 结果状态、data、diagnostics经冻结Schema联合校验；NO_MATCH只在充分检查后返回。
- 多次Storage门禁读后版本复核；历史来源按原快照及相同as_of，Context只取消息定位。

## Task 1: 正式Read与结果封套

**Files:** 新增`src/retrieval/service.ts`、`tests/retrieval/service-read.test.ts`；必要时仅扩展Storage内部只读适配。

- [x] 写失败回归：权限顺序、当前语义、历史、纯元数据、多主题、profile/synthesis完整读取、精确ID部分缺失、证据和状态封套。
- [x] 实现Read路由：R2当前、R3历史及R1全量元数据；读取来源并在返回前重验权威版本。
- [x] 实现冻结Schema结果映射：OK/NO_MATCH/PARTIAL/ERROR/INVALID_INPUT/FORBIDDEN/UNSUPPORTED_SUBJECT及真实诊断。

## Task 2: 正式Update与安全降级

**Files:** `src/retrieval/service.ts`、`tests/retrieval/service-update.test.ts`。

- [x] 写失败回归：结构化Candidate、as_of、可信目标ID、同主题/关联跨主题、失效与争议、历史、Provider缺失、零候选与故障区分。
- [x] 复用R1历史全量候选与R3词法排名；以真实来源/主体/报告期交集作确定性辅助排序，不把相似度当同一事实判断。
- [x] 确认不调用UpdateProposal/commitMemory，不写版本、事件或索引；与proposeUpdateInputSchema做契约联调。

## Task 3: 验证与交付

**Files:** README.md、AGENTS.md、docs/architecture/public-contracts.md、本计划。

- [x] 执行typecheck、全量test、build、git diff --check并核查冻结文件/main/stash。
- [x] 申请独立代码复核，提交并推送feature/retrieval，新PR至develop，等待外部审阅，不自行合并。

独立代码复核发现两处 P1：空旧记忆范围有显式目标 ID 时不得返回 NO_MATCH；并发召回命中必须属于最初验证候选集合。均先补失败回归再修复。最终工程验证：typecheck、398项测试通过（1项真实Qwen烟测跳过）、build及暂存差异检查通过。

## 状态口径

完整授权元数据范围确实为空时才可NO_MATCH；当前完整双路召回零命中也需权威候选检查。单路/双路故障、历史词法零命中但仍有候选、部分目标ID未命中、来源缺失均不得作为完整不存在的证明。历史词法结果标明缺少向量语义覆盖；精确ID或完整元数据扫描可给出确定性结果，但不能称为事实核验。Update仅返回旧Memory，不产生建议或执行ADD。
