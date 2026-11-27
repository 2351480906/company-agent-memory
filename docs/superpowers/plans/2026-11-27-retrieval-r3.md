# Retrieval R3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在冻结契约不变的前提下，对 `as_of` 选定的正式快照执行安全历史召回及原始证据回溯。

**Architecture:** R1 `selectRetrievalMetadata` 已在可信串行门禁内核验整条版本链，并按 `changed_at <= as_of` 的最后版本筛选快照元数据。R3 在同一门禁中对这些快照做确定性词法扫描，按实际词项计数排序，复用 R2 的相关性文本解析及 RRF；不称其为 BM25，不调用 Provider 或读当前 FTS/向量。逐条 `source_refs` 按 `[S1]` 顺序调用 Storage 私有来源解析，传入相同 `as_of`，不重入公共 `resolveSources` 端口。

**Tech Stack:** TypeScript、Node 24、`node:sqlite`、Vitest、现有 Zod 契约和 `fts-zh-v2` 分词器。

**Spec:** `REQUIREMENTS.md` §5.6–5.8、D09/D12/D13、`docs/superpowers/plans/2026-11-27-retrieval.md`。

## Global Constraints

- 基线 `7112b72171e06b1628e65ae116ed2879ada6a06a`；360 项通过、1 项真实 Qwen 烟测跳过。
- 不修改冻结 `src/domain`、需求原文、main、001–008 迁移或 Storage stash；不重做 R1/R2、Writer 与 IndexManager 当前索引。
- 历史只读，不写 Markdown、版本、事件或派生索引；不产生模拟模型分数或正式 RetrievalResult。
- 当前向量范数容差差异列为限定回归，保证摘要和维度校验不退化；不修改写入协议。

## Review Focus

- 截止时间之前尚未创建的 Memory 必须排除；损坏快照必须报错。
- 同毫秒版本按 `to_version` 选最后正式版本；历史状态/主题/报告期按选中快照判断。
- 历史词法召回不能借用当前 FTS、向量或正文；词项计数不能标为 BM25。
- 证据按该版 `[Sn]` 绑定，截止后资料不可见；缺失/损坏/跨公司分别诊断。
- Writer 并发时，选择、排序及证据解析需共享 Storage 串行门禁。

## Task 1: 历史词法召回

**Files:** `src/retrieval/history.ts`、`src/storage/indexes.ts`、`tests/retrieval/history.test.ts`。

**Interfaces:** `rankHistoricalSnapshots(filter, snapshots, dictionary, topK)` 返回选中快照、精确标记、真实词项计数与 RRF 排名；`IndexManager` 仅暴露可信企业词典只读访问。

- [x] 写真实 Writer/SQLite 的 V1→V2→V3、跨期、失效、同毫秒和历史正文回归，观察 R3 入口缺失。
- [x] 实现 `relevanceTextForFilter`、`tokenize(memoryIndexText(snapshot))` 与快照扫描，明确计数排序和平局规则；历史向量通道标不可用，不调用 Provider。
- [x] 验证当前索引故障及历史精确 ID 仍不改变目标快照；纯元数据路由留 R4。

## Task 2: 同门禁来源回溯

**Files:** `src/storage/source-store.ts`、`src/retrieval/history.ts`、`tests/retrieval/history.test.ts`。

**Interfaces:** `SourceStorage.recallHistoricalCandidates(input)` 为内部授权入口；返回快照命中、有序 `[Sn]` 来源解析及诊断，不作为公共 `retrieveForRead`。

- [x] 写 Document Chunk/Context、截止后不可用、缺失、文件损坏、跨企业及并发 Writer 回归。
- [x] 在 `invoke` read 门禁内调用 R1 选择、R3 扫描和私有 `source`，传递 `as_of`，核验选择期间权威仍一致。
- [x] 证据缺失为 `PARTIAL` 并携带逐来源诊断；权威/原件损坏为 `ERROR`，跨公司证据拒绝；不把异常解释为无匹配。

## Task 3: 收口与交付

**Files:** `README.md`、`AGENTS.md`、`docs/architecture/public-contracts.md`、本计划。

- [x] 限定处理向量容差边界测试及必要的小修，不改 Storage 摘要/写入协议。
- [x] 运行 `pnpm typecheck`、`pnpm test`、`pnpm build`、`git diff --check`，核对 main、stash、冻结文件和迁移未改。实际375项通过、1项真实Qwen烟测未配置跳过；基线为360项通过、1项跳过。
- [ ] 提交并推送新的独立 PR 到 develop；确认 CI，暂停等待独立审阅。

## 降级语义

历史文本扫描完成且命中可 `OK`；历史向量缺失在诊断中标记 `SOURCE_UNAVAILABLE`，不把文本词频伪称向量或 BM25。来源部分缺失为 `PARTIAL`；全部来源不可回溯时保留真实快照但明确不完整，不给出已核实结论。空候选仅是内部元数据筛选结果，不是正式 `NO_MATCH` 或 `ADD` 依据。文本索引无匹配而快照确实完整时由 R4 解释完整业务结果；权威异常一律 `ERROR`。单宿主门禁保证本服务的请求串行，不承诺外部直接改库时的跨进程原子性。
