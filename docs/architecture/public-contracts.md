# V1.3 公共契约（1.3.0，已冻结）

依据 REQUIREMENTS.md §2、4–10。原文保持不变，工程决议见 [V1.3-contract-decisions.md](./V1.3-contract-decisions.md)。当前已提供类型、Zod 运行时校验与 13 个接口声明；Storage 六个端口已实现，Extraction/Update仍未实现正式业务；Retrieval仅R1 buildRetrievalFilter已实现，完整检索端口尚未实现。按最终技术复审及维护者冻结授权启用 formalPolicy；审批来源见决议文档。

## 代码入口与验证方式

- src/domain/contracts.ts：公共导出；contractVersion 为 1.3.0。
- primitives.ts：Subject/AuthContext/SourceRef、时间/ID/路径、统一错误封套。
- taxonomy.ts：五类正式类别、五种类型、五类 41 个正式主题；默认 formalPolicy，显式 pendingPolicy 受限模式。
- memory.ts：CandidateMemory、UpdateProposal、MemoryMetadata、MemoryHit、HistoricalSnapshot、MemoryEvent。
- operations.ts：RetrievalFilter/Result、CompanyProfileResult、CompanySynthesisResult、CommitMemoryInput/Result 和全部端口输入输出 Schema。
- ports.ts：MemoryStorage、MemoryRetrieval、MemoryExtraction、MemoryUpdate、CompanyProfile，共 13 个异步方法。所有参数和结果均从 Schema 推导，不含 unknown/any/无约束 Record。

外部未校验值可以是 unknown，可信入口先校验最小 Subject/request_id，再识别 User → UNSUPPORTED_SUBJECT，获取可信 Auth 并授权 → FORBIDDEN，再对完整输入 safeParse → INVALID_INPUT，最后做来源/关联/版本实际查询。不能把不支持主体或越权混为普通 Schema 错误。AuthContext 的 principal_id、actor_type、authorized_company_ids、capabilities 由可信运行时提供，不能从 LLM 或客户端 JSON 采信。Event 只记录操作者身份，不持久化授权范围。

## 核心数据契约

| 数据 | 内容及约束 |
|---|---|
| Subject | company/user 与 ID；User 保留结构，暂不支持持久化或企业检索 |
| MemoryCategory / MemoryType / TopicKey | company_profile/company_fact、financial_characteristics/company_fact、major_event/event、review_record/review_record；tracking_issue/regulatory_issue 或 risk 的规则按冻结决议执行。必须联合校验类别、主题和类型 |
| CandidateMemory | candidate_id/company_id + category/type/topic/title/body/source_refs；无 claims/evidence_quote。related_memory_ids 默认为空，类别相关业务时间选填，不包含正式版本、生命周期和最终状态；可有 origin=extraction 的 status_suggestions，理由和证据必填 |
| UpdateProposal | 五种操作和严格 action/subtype 配对；ADD 目标与预期版本为 null；UPDATE/FLAG_DISPUTE/INVALIDATE 必须携带真实目标和正版本；SKIP 目标/版本同时有值或同时 null。完整 proposed_memory 含全部仍适用正文与来源；INVALIDATE 不接受替换正文。ADD/UPDATE 状态建议放 status_suggestions（origin=update），带理由和证据，不能作为正式状态执行；其余 action 不夹带额外状态建议 |
| MemoryMetadata | 正式 ID/company、分类组合、标题、source_refs/related IDs、版本、四类独立状态及 UTC 发布时间。业务时间按类别约束；Memory 只接受 report_periods。正式写入必须由 Storage 决定状态 |
| MemoryHit | metadata + body + match_reason + 可选 scores；metadata 与独立正文避免复制字段产生冲突。该嵌套布局为冻结契约，与需求扁平示例语义等价 |
| HistoricalSnapshot | ID/version/changed_at + 完整 metadata/body/content_hash，三项身份及时间必须匹配；来源与关联保存在 metadata |
| MemoryEvent | event_id/operation_id/company/ID、action/subtype、from/to、snapshot、change_reason/evidence_refs/actor/changed_at。SKIP 不是事件；快照与事件 ID/版本/时间/公司必须一致 |
| RetrievalFilter | mode/company/query、硬过滤、白名单条件/软过滤、condition_origins、as_of/read_scope；字段名和候选值受控，来源标明 business/user/rule/model 和 explicit。权限、公司、时间和明确条件在降级中继续保留 |
| RetrievalResult | 统一结果封套，data 包含 hits/history/evidence/diagnostics；失败不能解释为无旧记忆。PARTIAL 必须带可识别原因 |
| CompanyProfileResult | 前五类正式记忆的总览正文、来源 ID/version、生成时间、截止时间、信息缺口与 stale 标记；不是独立权威事实 |
| CompanySynthesisResult | 按需分析正文、company/generated_at/as_of、非空 source_memories、information_gaps；无正式 memory_id/version，不进入 Writer |
| CommitMemoryInput | request_id/operation_id、Company Subject、可信 Auth、类型化 proposal、前置 retrieval_status。expected_version 只在 proposal 内，避免重复权威；User 入口须先返回 UNSUPPORTED_SUBJECT |
| CommitMemoryResult | committed/replayed 有 ID/version/publication=published/recovery；skipped 不带版本，含 replayed 布尔值及 publication=not_applicable；版本/幂等冲突为 ERROR/code |

系统时间统一 UTC 毫秒精度，业务时间允许年/月/日；report_periods 支持年度、季度、半年度。as_of 是系统已知信息截止时间，不能与业务报告期或披露时间互换。source_refs 和 related_memory_ids 的存在/归属/授权不是结构 Schema 能证明的，必须由模块查询校验。

## 全部 13 个接口

每个方法均使用一个带 request_id/subject/auth 的输入对象，返回 Promise<类型化结果封套>。精确字段以对应 *InputSchema/*ResultSchema 为准，下表列业务输入输出及边界。

| 接口 | 调用方 → 实现方 | 附加输入 → data 输出 | 权限与职责 |
|---|---|---|---|
| ingestDocument | CLI/Agent → Storage | operation_id、文件名/字节/hash、资料类型/published_at/report_period → document_id/chunk_ids/parse_status/error/reused | write；保存原件与解析产物、重复导入幂等，失败不得当完成，不生成正式记忆 |
| appendContext | Agent → Storage | operation_id、session/context ID、source_type、带角色/时间/来源的 messages → context_id/message_ids/reused | write；保留消息锚点与真实顺序，拒绝同 ID 异内容追加 |
| commitMemory | Update/可信编排 → Storage | operation_id、proposal、retrieval_status → 操作回执 | write；正式 Memory 唯一写入入口，来源/关联/版本/状态/路径校验、快照和索引同步；ERROR/PARTIAL 不能支持 ADD |
| getMemory | Retrieval/Agent → Storage | memory_id、version 或 as_of（二选一） → snapshot/is_current | read；校验企业、授权、版本、哈希；历史缺失明确错误，不返回 null 混淆原因 |
| resolveSources | Retrieval/Agent → Storage | source_refs/as_of → FOUND 证据或逐项 MISSING/UNAVAILABLE_AS_OF | read；检查原件/消息定位、授权、可用时间；部分缺证据为 PARTIAL，不能返回越权路径 |
| rebuildIndexes | 启动/维护 → Storage | scope=fts/embeddings/all → checked/rebuilt/warnings | rebuild_indexes；从权威文件/快照重建，不改变正式版本时间 |
| buildRetrievalFilter | Agent/Update → Retrieval | query/mode、候选（update 必需）、明确条件、as_of/read_scope → 校验后的 Filter | read；确定性规则优先，模型不能改变可信公司、权限或明确条件，不生成 SQL |
| retrieveForRead | Agent → Retrieval | Filter → RetrievalResult data | read；只读、公司/权限/时间强约束，当前/历史/总览/综合观察路由不绕过约束 |
| retrieveForUpdate | Update → Retrieval | CandidateMemory、可信目标 IDs、操作前 as_of → 旧命中/历史/来源/诊断 | read；候选公司与主体一致，只读，不自动执行 ADD |
| extractCandidates | CLI/Agent → Extraction | source_refs → candidates 和逐来源 failures(stage/reason/retryable) | read；直接产出主题级候选，不写正式库；失败不可整批宣称成功 |
| proposeUpdate | 编排 → Update | CandidateMemory、完整 RetrievalResult → proposal | read；负责语义决策，不直接持久化。Schema 拒绝 ERROR/PARTIAL 的检索前置，交给重试/人工处理 |
| getCompanyProfile | Agent → Profile | as_of → CompanyProfileResult data | read；当前总览检查缓存及版本，历史从快照生成，授权范围不变 |
| generateCompanySynthesis | Agent → Profile | query/as_of → CompanySynthesisResult data | read；按需综合正式记忆，只读，不改变风险状态或创建记忆 |

## 统一错误与重试

所有结果含 request_id、status。OK 含 data；PARTIAL 含 data 和 error；INVALID_INPUT/FORBIDDEN/UNSUPPORTED_SUBJECT/ERROR 只含 error(code/message/retryable)。Retrieval NO_MATCH 必须带空 hits/history/evidence 与完整 diagnostics；其余端口 NO_MATCH 不带 data。精确错误码、封套和嵌套布局均为冻结工程协议。

- 输入非法或类别/主题冲突 → INVALID_INPUT。User 请求 → UNSUPPORTED_SUBJECT。公司/能力无权限 → FORBIDDEN，不返回正文/路径/证据。
- 完整执行后无匹配 → NO_MATCH；数据库/文件/模型异常 → ERROR 或有标记的不完整 PARTIAL，不能伪装成 NO_MATCH。部分来源缺失需 PARTIAL，全部不可用按原因返回 ERROR/NO_MATCH，不把故障当不存在。
- ERROR/code=VERSION_CONFLICT → 重新检索比较，再提出新版本提案，不盲目重放；IDEMPOTENCY_CONFLICT → 新操作 ID 或纠正请求，不覆盖旧操作。
- operation_id + 同一可信公司/操作者 + 相同规范 payload → 重放原操作回执；正式提交 outcome=replayed，返回原 ID/version，SKIP 仍 outcome=skipped、replayed=true，无版本或事件；不同内容复用 operation_id → IDEMPOTENCY_CONFLICT。Storage 已持久化幂等日志，所有重试仍先授权。
- 显式 pendingPolicy 受限模式仍拒绝禁用规则；默认 formalPolicy 启用已确认字典。未知值返回 INVALID_INPUT，不能按失败自动扩展规则。

## 测试边界

Schema 测试覆盖结构、联合映射、action/subtype/版本、适用状态、快照一致性、错误及幂等回执结构。React/jsdom 组件测试覆盖快捷条件保留、画像全局入口、Markdown 导出字节、历史正文与证据跳转。它们不是数据库/模型集成测试，也不是 T01–T21 全量业务验收。

真实源 ID/关联授权、旧版本存在性、来源证据、幂等持久化、发布恢复及当前索引绑定已由 Storage 文件/SQLite 集成测试覆盖；语义提取、更新决策和检索仍待对应模块实现。默认正式策略与完整 after 快照协议见冻结决议文档。

## 冻结协议补充

D01–D13 已依据最终技术复审及维护者授权冻结；详细协议及真实确认引用见 [决议文档](./V1.3-contract-decisions.md)。

### Filter 与来源

每项实际 conditional/soft 条件恰好一个 provenance，不能重复、悬空或跨层重叠；显式条件只在 conditional，模型来源不得标 explicit。company/权限/as_of 不能放宽，conditional 在降级中保留。明确条件冲突 INVALID_INPUT；冲突的推断由构建器丢弃并记录，不能改变明确输入。类别/类型/主题联合校验；列表非空去重，同字段 OR、跨字段 AND。Schema 检查单个对象，输入输出条件保留由后续 Retrieval 集成检查。

正文 [Sn] 对应该版本有序 source_refs 的第 n 项（从 1 起）；更新默认追加、保留旧顺序。去重/重排须按 Ref 身份同时重写标记，历史快照永不重排。Schema 检查标记规范/范围与重复来源，Storage 另校验跨版对应、真实归属和权限。Candidate 状态建议 evidence_refs 必须是自身 source_refs 子集；Update 状态建议证据必须同时属于 proposal.evidence_refs 和 proposed_memory.source_refs。Extraction 观察、Update 决策建议、Storage 正式状态三者不能直接复制替代。

### 端口完成状态表

| 端口 | OK | PARTIAL | ERROR |
|---|---|---|---|
| ingestDocument | completed、parse_error=null | 已保存原件；pending 或 failed，无可用 chunk；failed 有 parse_error | 无法保存原件等失败 |
| appendContext / getMemory / buildRetrievalFilter / proposeUpdate | 完整原子结果 | 禁止，无不完整项目协议 | 原子操作失败 |
| retrieveForRead / retrieveForUpdate | 完整检索且非空 hits | 检索不完整，携带诊断及原因；即使零结果也不是 NO_MATCH | 检索失败，不返回成功 data |
| resolveSources | 全 FOUND | 同时有 FOUND 与不可用项 | 全不可用且为故障；合法确认不存在可 NO_MATCH |
| extractCandidates | failures 为空，可完整提取后零候选 | 至少一候选且至少一失败 | 全失败 |
| rebuildIndexes | 无未修复 warnings，rebuilt≤checked | 有未修复 warnings，rebuilt≤checked | 全失败或无法检查 |
| commitMemory | 已发布并完成索引；或 SKIP | 仅已发布且 indexes_pending | 未完成或无法确定发布；不返回伪回执 |
| getCompanyProfile | 完整生成且 stale=false | 运行缺失或旧缓存，附 error | 无可用画像 |
| generateCompanySynthesis | 完整生成、引用正式来源 | 有可用部分正文且附 error | 无可用综合观察 |

Profile/Synthesis 的 information_gaps 是知识缺口，完整生成仍可 OK，不等于执行故障。部分结果的真实性及其请求对应关系须运行时检查；这些 Schema 不证明模块已经实现。

### commit 恢复与幂等

published 表示 Markdown、正式快照/事件与元数据已一致；PARTIAL 仅允许派生索引未同步，recovery=indexes_pending，不能发起另一次 ADD。首次/重复 SKIP 分别 replayed=false/true，publication=not_applicable，无版本。发布不确定或传输超时保留原 operation_id/payload，先授权、查日志、恢复后返回原结果；不得更换 operation_id 重试 ADD。恢复完成前 ERROR/INCONSISTENT_STORAGE，retryable=false 表示不能盲重试；恢复后原已发布版本可由 PARTIAL 变为 OK/replayed，ID/version 不变。Storage 已实现数据库日志、规范摘要和恢复；原 Writer 回执不改写，对外完成状态由真实索引检查派生。

checked 包含无需重建的已检查项目，rebuilt 仅计本次修复；零 rebuilt 不自动等于全失败，整体可用性由真实 Storage 检查。状态建议必须有非 null 观察，null 不作为清除指令；正式 metadata 的可空语义保留。

## Read 无 Memory 命中的资料兜底

NO_MATCH 保留 Memory 检索语义。Agent 独立资料路径定位可信 SourceRef 后，可调用 resolveSources 获取同企业/权限/as_of 内的 Documents/Context 证据，明确展示为资料而非正式 Memory。resolveSources 不负责发现未知来源，定位与编排尚未实现；缺引用时报告信息缺口。不得向 Update 注入伪造 hit，或用资料兜底覆盖原 ERROR/PARTIAL 检索状态。


## R1实际适配状态（2026-11-27）

RetrievalFilterBuilder实现buildRetrievalFilter；Storage新增非公共selectRetrievalCandidates，完整Schema、User→Auth→Input和恢复/串行门禁不变，返回已验证snapshot列表。内部结果不代替RetrievalResult，不支持提案决策。参数化SQL只执行conditional；soft保留待后续召回/排序。历史先选最后已发布版本，再筛快照；真实未创建版本跳过，错误不得当空。没有修改冻结Schema或13端口签名。完整retrieveForRead/retrieveForUpdate及来源/模型联调留R2–R4。


## R2内部适配状态

只新增SourceStorage.recallCurrentCandidates，输入沿用内部R1 SelectionInput；公共domain及13端口签名不变，正式retrieveForRead/retrieveForUpdate仍未实现。门禁内选择同一合法候选集并执行FTS/BM25、query向量/Exact Search、RRF；IndexManager只增加只读适配方法。当前版本绑定及摘要完整检查不变。内部OK空候选/PARTIAL/ERROR不能直接当Update无旧记忆结论；R4负责完整封套、模式与诊断映射。R2历史请求拒绝，R3另行实现。真实Qwen与可选BGE验收没有因工程测试而完成。

## R3 内部历史路径（不变更冻结端口）

`SourceStorage.recallHistoricalCandidates` 在同一可信read授权、恢复及串行门禁内，复用R1历史版本选择与不可变快照校验，按所选快照元数据先过滤。`src/retrieval/history.ts` 使用R1/R2共享的相关性文本和Storage的fts-zh-v2企业词典扫描该版本 `title + topic label + body`；按真实词项计数及稳定ID排序，单词法分支RRF后保留合法精确ID。`term_frequency`明确不是SQLite BM25；历史Embedding未持久化，本路径不读取当前FTS/向量或调用Provider。无语义文本的完整元数据结果路由留R4，不伪造排名。

每个命中按所选版本有序source_refs生成 `[S1]` 等标记，并使用Storage与公共resolveSources一致的私有source验证原始Document Chunk或Context Message、企业归属和相同 `as_of` 可用时间。来源缺失保留逐项MISSING/UNAVAILABLE_AS_OF并标PARTIAL；损坏为ERROR，跨公司拒绝。不在Storage门禁内调用公共端口，避免重入死锁。该内部结果不替代正式RetrievalResult，不授权Update判断ADD；完整Read/Update结果及资料兜底仍留R4。公共domain、Writer、历史快照、迁移和当前索引均不变。

## R4 正式 Retrieval 端口实现

`RetrievalService` 实现 `buildRetrievalFilter`、`retrieveForRead`、`retrieveForUpdate`，均返回冻结的 1.3.0 封套。入口依次执行最小头、User、可信授权、完整 Schema；Read 还检查有限语法中的明确限制与结构化 Filter 一致。当前 Read 没有显式生命周期条件时，服务内部补充 active，原 Filter 对象不变；软生命周期偏好不能覆盖默认规则。`history` scope 需要 as_of。

Read 先用 R1 获取完整权威候选。纯元数据、显式 ID、profile/synthesis 及有限明确完整列举直接读取全部合法快照，不用 Top-K，也不生成 BM25/余弦分数。完整列举要求结构化范围；若文本明确单一主题，则可信明确的 topic_keys 必须恰为该主题，含额外主题或未结构化时返回 INVALID_INPUT，不进入普通语义 Top-K。无单主题文本的合法结构化多主题列举继续读取全部合法候选。语义当前走 R2，语义历史走 R3，后者标明历史向量不可用且词法扫描不能证明语义完整。部分精确 ID 缺失仅以原请求 ID 报告在本企业与条件内未返回，不披露其他企业记录。历史正文、状态和来源均取同一截止时点的版本。NO_MATCH 仅在完整权威候选范围确实为空时使用；召回或证据不全为 PARTIAL，跨企业来源为 FORBIDDEN，权威损坏为 ERROR。

Update 先验证 CandidateMemory 的来源在 as_of 可用，再选该时点全部合法旧 Memory，不筛除 invalidated 或 disputed。可信目标 ID、同主题、关联、来源/主体/报告期交集与 R3 历史词法结果仅用于排序；零权重旧快照也完整保留，原因标为 complete_scope，不推断事实等同。返回真实正文、所选版本来源及较早版本快照，并注明历史向量不可用。明确目标 ID 在截止时点未命中时返回 PARTIAL，不能作为 ADD 许可；真正空旧范围且无明确目标才可 NO_MATCH。候选标题不适用有限词法语法或历史通道不完整时也返回 PARTIAL。该端口只读，不生成 UpdateProposal 或调用 commitMemory。

跨多个 Storage 门禁的操作既校验召回命中均属于最初验证的候选范围，也在返回前重新选择并比较候选身份、版本和内容哈希；期间 Writer 改变可见范围则返回 INCONSISTENT_STORAGE，调用方重试。当前实现只支持同宿主 SourceStorage 串行门禁，不承诺多进程共享数据库一致性。Agent 的 D12 独立资料兜底、画像/综合观察生成、真实模型和 T01–T21 场景验收不属于此端口实现。
