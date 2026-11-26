# V1.3 公共契约（1.3.0-draft.1，待双方冻结）

依据 REQUIREMENTS.md §2、4–10。原文保持不变，工程决议见 [V1.3-contract-decisions.md](./V1.3-contract-decisions.md)。当前已提供类型、Zod 运行时校验与 13 个接口声明，未实现任何正式模块。带待确认策略的部分默认关闭；本页是可审阅草案，不表示双方已批准全部规则。

## 代码入口与验证方式

- src/domain/contracts.ts：公共导出；contractVersion 为 1.3.0-draft.1。
- primitives.ts：Subject/AuthContext/SourceRef、时间/ID/路径、统一错误封套。
- taxonomy.ts：五类正式类别、五种类型、四类已明确主题；默认 pendingPolicy 和策略结构。
- memory.ts：CandidateMemory、UpdateProposal、MemoryMetadata、MemoryHit、HistoricalSnapshot、MemoryEvent。
- operations.ts：RetrievalFilter/Result、CompanyProfileResult、CompanySynthesisResult、CommitMemoryInput/Result 和全部端口输入输出 Schema。
- ports.ts：MemoryStorage、MemoryRetrieval、MemoryExtraction、MemoryUpdate、CompanyProfile，共 13 个异步方法。所有参数和结果均从 Schema 推导，不含 unknown/any/无约束 Record。

外部未校验值可以是 unknown，可信入口必须先 safeParse，然后进行授权及来源/关联/版本的实际查询校验。AuthContext 的 principal_id、actor_type、authorized_company_ids、capabilities 由可信运行时提供，不能从 LLM 或客户端 JSON 采信。Event 只记录操作者身份，不持久化授权范围。

## 核心数据契约

| 数据 | 内容及约束 |
|---|---|
| Subject | company/user 与 ID；User 保留结构，暂不支持持久化或企业检索 |
| MemoryCategory / MemoryType / TopicKey | company_profile/company_fact、financial_characteristics/company_fact、major_event/event、review_record/review_record；tracking_issue/regulatory_issue 或 risk 的具体候选规则待确认。必须联合校验类别、主题和类型 |
| CandidateMemory | candidate_id/company_id + category/type/topic/title/body/source_refs；无 claims/evidence_quote。related_memory_ids 默认为空，类别相关业务时间选填，不包含正式版本、生命周期、核验和最终风险状态 |
| UpdateProposal | 五种操作和严格 action/subtype 配对；ADD 目标与预期版本为 null；UPDATE/FLAG_DISPUTE/INVALIDATE 必须携带真实目标和正版本；SKIP 目标/版本同时有值或同时 null。完整 proposed_memory 含全部仍适用正文与来源；INVALIDATE 不接受替换正文。模型状态建议放 status_suggestions，带理由和证据，不能作为正式状态执行 |
| MemoryMetadata | 正式 ID/company、分类组合、标题、source_refs/related IDs、版本、四类独立状态及 UTC 发布时间。业务时间按类别约束；Memory 只接受 report_periods。正式写入必须由 Storage 决定状态 |
| MemoryHit | metadata + body + match_reason + 可选 scores；metadata 与独立正文避免复制字段产生冲突。该嵌套布局是待审阅工程草案，与需求扁平示例语义等价 |
| HistoricalSnapshot | ID/version/changed_at + 完整 metadata/body/content_hash，三项身份及时间必须匹配；来源与关联保存在 metadata |
| MemoryEvent | event_id/operation_id/company/ID、action/subtype、from/to、snapshot、change_reason/evidence_refs/actor/changed_at。SKIP 不是事件；快照与事件 ID/版本/时间/公司必须一致 |
| RetrievalFilter | mode/company/query、硬过滤、白名单条件/软过滤、condition_origins、as_of/read_scope；字段名和候选值受控，来源标明 business/user/rule/model 和 explicit。权限、公司、时间和明确条件在降级中继续保留 |
| RetrievalResult | 统一结果封套，data 包含 hits/history/evidence/diagnostics；失败不能解释为无旧记忆。PARTIAL 必须带可识别原因 |
| CompanyProfileResult | 前五类正式记忆的总览正文、来源 ID/version、生成时间、截止时间、信息缺口与 stale 标记；不是独立权威事实 |
| CompanySynthesisResult | 按需分析正文、company/generated_at/as_of、非空 source_memories、information_gaps；无正式 memory_id/version，不进入 Writer |
| CommitMemoryInput | request_id/operation_id、Company Subject、可信 Auth、类型化 proposal、前置 retrieval_status。expected_version 只在 proposal 内，避免重复权威；User 入口须先返回 UNSUPPORTED_SUBJECT |
| CommitMemoryResult | committed/replayed 有 ID/version；skipped 不带版本；版本/幂等冲突为明确 ERROR/code |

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

所有结果含 request_id、status。OK 含 data；PARTIAL 含 data 和 error；INVALID_INPUT/FORBIDDEN/UNSUPPORTED_SUBJECT/NO_MATCH/ERROR 只含 error(code/message/retryable)。精确错误码、封套和嵌套布局均为本次待共同审阅工程方案。

- 输入非法或类别/主题冲突 → INVALID_INPUT。User 请求 → UNSUPPORTED_SUBJECT。公司/能力无权限 → FORBIDDEN，不返回正文/路径/证据。
- 完整执行后无匹配 → NO_MATCH；数据库/文件/模型异常 → ERROR 或有标记的不完整 PARTIAL，不能伪装成 NO_MATCH。部分来源缺失需 PARTIAL，全部不可用按原因返回 ERROR/NO_MATCH，不把故障当不存在。
- ERROR/code=VERSION_CONFLICT → 重新检索比较，再提出新版本提案，不盲目重放；IDEMPOTENCY_CONFLICT → 新操作 ID 或纠正请求，不覆盖旧操作。
- operation_id + 同一可信公司/操作者 + 相同规范 payload → replayed，返回原 ID/version，不产生新版本或事件；不同内容复用 operation_id → IDEMPOTENCY_CONFLICT。幂等日志实现不在本 PR，所有重试仍先授权。
- Pending 决议默认拒绝，入口将校验原因映射为 INVALID_INPUT/CONTRACT_DECISION_PENDING；不得因失败将未定规则自动启用。

## 测试边界

Schema 测试覆盖结构、联合映射、action/subtype/版本、适用状态、快照一致性、错误及幂等回执结构。React/jsdom 组件测试覆盖快捷条件保留、画像全局入口、Markdown 导出字节、历史正文与证据跳转。它们不是数据库/模型集成测试，也不是 T01–T21 全量业务验收。

真正的源 ID/关联授权、旧版本存在性、语义证据、幂等持久化与发布恢复仍由后续模块集成测试验证。默认策略限制以及每版 after 快照的待确认状态见决议文档。未经双方确认不称正式 Schema 已冻结。
