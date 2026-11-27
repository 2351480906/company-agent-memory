# Storage Index Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完成冻结1.3.0第六个Storage端口及真实可恢复、版本绑定的FTS/Embedding索引。

**Architecture:** 在SourceStorage原授权/串行门禁内调用独立索引管理器；Writer先正式发布，随后同步派生索引。Provider仅通过可信宿主注入本机/内网HTTP适配器；没有模型时明确失败，不伪造向量。只保存当前索引，历史索引请求拒绝失配。

**Tech Stack:** TypeScript、Node24内置fetch/Intl.Segmenter/node:sqlite、现有Zod/Vitest；计划无新增依赖。

**Spec:** [storage-indexes-design](../specs/2026-11-26-storage-indexes-design.md)。状态：Task 1–3 已实施并通过定向回归；Task 4 故障测试、文档和完整工程检查已完成，独立审阅及PR交付进行中。

## Global Constraints

- 基线4eae710；冻结domain1.3.0、REQUIREMENTS.md、main、Storage stash和001–006不变。
- 不改既有状态继承、来源绑定、发布线性化点及005/006恢复协议。
- 只在feature/storage实施；完成后新PR→develop，不自行合并。
- 不实现Retrieval决策/Extraction/Update；不提交真实资料、凭据、运行DB或权重。
- 真实模型未配置时MODEL_UNAVAILABLE，不能把测试Provider称为生产模型验收。

## Review Focus

- 旧操作回放在新版本后发生：原ID/version不变，拒绝用当前索引证明旧版本完成（Task3）。
- 网络成功但事务失败/进程中断：重试仅改派生索引，不重复审批/事件（Task3/4）。
- 字典/ICU/模型revision/编码模板变更：旧行过期，不偷偷重新贴模型标记（Task1/2）。
- 索引字面内容正确但内部倒排索引损坏：执行真实FTS完整性检查，不凭行数判断ready（Task2/4）。
- 来源SQL被改、原件损坏、跨公司孤立行：不以派生索引修复权威来源，不泄露或修改另一公司（Task2/4）。

## Task 1: 索引编码、真实HTTP Provider和兼容迁移

**Files:** 新增src/providers/embedding.ts、qwen-http.ts；src/storage/index-text.ts、embeddings.ts；migrations/007_search_index_bindings.sql；tests/providers/qwen-http.test.ts、tests/storage/index-text.test.ts。修改tests/storage/database.test.ts的迁移断言及明确列名插入，避免隐式列数依赖。

**Interfaces:** EmbeddingProvider的readonly descriptor包含model/revision/runtime/dim/recipe；embed(texts:readonly string[]):Promise<readonly number[][]>。QwenHttpEmbeddingProvider只从可信配置构造。index-text导出memoryIndexText(metadata,body):string、tokenize(text,dictionary):string[]、safeMatch(text,dictionary):string、词法与编码描述符。embeddings导出验证/归一化/float32LE编解码和输入摘要函数。

- [x] 先写失败测试：HTTP index乱序归位、重复/缺项/错误model/维度/零向量/NaN/超时/redirect拒绝；query指令和document编码分离；输入不包含ID/version。
- [x] 先写失败测试：企业别名、机器人、新能源汽车、监管问询与中英标点的共享分词/安全MATCH；字典/ICU/模板改变使FTS描述符变化。
- [x] 实现最小Provider及编码；HTTP测试服务只在tests内生成响应。Run: pnpm test -- tests/providers/qwen-http.test.ts tests/storage/index-text.test.ts，确认从RED到GREEN。
- [x] 007迁移增加向量绑定列及有身份字段的双FTS，旧派生数据隔离不用；写真实006→007测试，确认既有Memory/Event/操作日志不变，迁移重开幂等及旧未绑定向量不可用。
- [x] Run: pnpm typecheck；pnpm test -- tests/storage/database.test.ts；git diff --check。通过后提交此交付单元。

## Task 2: 索引管理器和完整性验证

**Files:** 新增src/storage/indexes.ts、tests/storage/indexes.test.ts；如需要把小型SQL helper留在indexes.ts，不泛化框架。SourceStorage只注入已验证对象读取回调，不跨模块写内部数据。

**Interfaces:** IndexManager构造时接db、Provider和readMemory/readDocument回调；syncMemory(company,id,version,scope)、syncDocument(company,id,scope)、rebuild(company,scope)返回内部完整性报告；readBoundEmbedding(binding)仅返回完全匹配的向量，否则不可用。内部scope沿用fts/embeddings/all；业务输入输出仍为冻结类型。

- [x] 先写失败测试：当前Markdown/事件/SQL一致及原件/Chunk manifest真实校验后才能构建；跨公司和不明来源行拒绝。
- [x] 先写失败测试：Memory的version/content_hash/input_hash/model revision/dim、Chunk的ID/index/hash逐项失配；即使正文不变也不能将旧version当新version。
- [x] 实现FTS事务删除/插入与向量事务upsert，写入前再核对权威身份；L2和BLOB校验；输入未变且所有编码条件一致时复用已有向量但重绑新版本。
- [x] 测试重复重建rebuilt=0、FTS重复/缺行/内容污染修复、模型/词典切换、向量损坏重新生成、孤立项安全排除；真实MATCH及bm25验证技术可行，不实现排序策略。
- [x] 真实FTS integrity-check检测内部损坏；跨企业共享FTS结构损坏时不能无授权重建别家公司，明确ERROR及维护原因；不从索引覆盖正文。
- [x] Run: pnpm test -- tests/storage/indexes.test.ts；pnpm typecheck。确认失败复现和修复后提交。

## Task 3: 第六端口、发布后同步及幂等完成状态

**Files:** 修改src/storage/source-store.ts；新增tests/storage/index-ports.test.ts。Writer协议文件原则上不改；只在外层同步及派生回执。

**Interfaces:** SourceStorage实现全部MemoryStorage；open options新增embeddingProvider?:EmbeddingProvider。rebuildIndexes(input:RebuildIndexesInput):Promise<RebuildIndexesResult>使用冻结Schema；invoke capability扩展为read/write/rebuild_indexes。原MemoryPersistence.commit和recover保持原责任。

- [x] 先写失败测试：User/越权/缺rebuild_indexes能力/非法scope的返回顺序及零副作用。
- [x] 先写失败测试：空库OK；fts独立OK；无Provider且all部分有效为PARTIAL；embeddings全失败ERROR/MODEL_UNAVAILABLE；checked/rebuilt/warnings与实际完成项对应。
- [x] 实现rebuildIndexes并复用串行门禁；不在服务open时自动联网；所有读取仍经过原恢复。
- [x] commit完成正式发布后同步FTS/Embedding；成功派生OK/recovery=none；失败PARTIAL/indexes_pending；原payload/Writer日志不变。模型故障不把已发布版本当未发布。
- [x] ingestDocument解析完成后尝试索引同步（含去重重放），解析回执语义不变；rebuild报告索引缺口。SKIP不调用模型。
- [x] 测试PARTIAL→OK/replayed及重开幂等；v2发布后回放v1保留原身份且不能用v2索引转OK；输入未变向量复用/内容变更重新生成。
- [x] Run: pnpm test -- tests/storage/index-ports.test.ts tests/storage/writer.test.ts tests/storage/sources.test.ts；pnpm typecheck。确认原Writer162项基线无回归后提交。

## Task 4: 故障、真实模型入口和独立PR交付

**Files:** 扩充tests/storage/indexes.test.ts、index-ports.test.ts；新增显式环境启用的tests/providers/qwen-live.test.ts；更新README.md、AGENTS.md、.env.example、docs/architecture/storage-implementation-design.md及public-contracts.md实际实现状态，不改冻结协议。

- [x] 故障注入：正式发布后FTS失败/Embedding超时/向量事务失败/关闭再打开；重复重建后同operation/event/version、发布时间、原Markdown字节和全部snapshot_json保持不变。
- [x] 可控时钟：索引完成晚于发布，不改变历史as_of；当前索引请求旧version/hash时不可用。未知文件、损坏来源保留并拒绝索引。
- [x] 真实模型烟测入口需显式端点/模型修订版/维度，未配置跳过并记录原因；真实配置时发送固定非敏感样例，校验真实响应及落盘。禁止用HTTP夹具替代此记录。
- [x] README记录本地/内网服务配置、状态矩阵、重建调用、中文实测、当前版本限制及尚未验证项；说明无新增依赖及Node内置能力用途。
- [x] 执行pnpm typecheck、pnpm test、pnpm build、git diff --check；记录实际数量和烟测执行/跳过状态。
- [ ] 读取冻结domain/需求/旧迁移diff为空，核验main和stash未变；完成独立代码审阅并处理本轮问题。
- [ ] 提交推送feature/storage，创建新的PR→develop，核验最新CI，报告SHA、测试、迁移影响和风险；暂停等待审阅，不合并。

## 计划自检

10项任务覆盖：端口(Task3)、双FTS/Embedding(Task1/2/3)、版本/模型绑定与历史拒绝(Task2/3/4)、发布后恢复与回执(Task3/4)、完整性与中文(Task1/2/4)、真实SQLite故障回归(Task2/4)。不承诺尚未执行的模型实测结果。
