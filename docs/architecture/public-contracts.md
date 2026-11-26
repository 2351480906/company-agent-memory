# 公共数据契约与模块接口（V1.3 目标）

依据 `REQUIREMENTS.md` V1.3 第 2、4–8、10 节。本页描述新基线的协作目标，不代表代码已实现：当前 `src/domain/contracts.ts`、`ports.ts` 及对应测试仍为 V1.2，后续须双方对齐再迁移。未定项见 `docs/requirements/V1.3-sync.md`。

## 分类与正式写入边界

| memory_category | memory_type | 正式 Memory |
|---|---|---|
| company_profile | company_fact | 是；10 个基础画像主题 |
| financial_characteristics | company_fact | 是；8 个跨期经营财务主题 |
| major_event | event | 是；10 个事件主题，一件独立事件一条记忆 |
| tracking_issue | regulatory_issue / risk | 是；7 个候选主题待双方锁定，独立风险拆分规则待定 |
| review_record | review_record | 是；6 个工作记录主题 |
| company_synthesis | 不适用 | 否；读取阶段按需生成，没有正式 memory_id/version |

完整主题键以需求第 2.2 节为准，分类、主题和类型必须一起校验。财务特征按同一企业/主题维护跨期记忆；重大事件、跟踪事项、独立工作按业务对象识别，不能仅凭主题或相似度判定同一条记忆。

## 公共类型

- `Subject`：`company | user` 与 ID。当前仅支持 Company 持久化；User 请求返回 `UNSUPPORTED_SUBJECT`。
- `SourceRef`：`document_chunk`（document/chunk ID）或 `context_message`（context/message ID）；调用前校验来源存在、企业归属、授权及定位。
- `CandidateMemory`：必需 candidate_id、company_id、memory_category、memory_type、topic_key、title、body、source_refs。不再包含 claims、evidence_quote 或原子事实列表。正文保留可解析来源标记及事实、企业主张、外部观点、人工意见、计划、待验证假设的归属与限定。候选 ID/公司由可信程序提供，类型由程序映射校验。
- `UpdateProposal`：action/subtype、target_memory_id、expected_version、完整 proposed_memory、change_reason、evidence_refs。ADD/new 生成新 ID/V1；SKIP/duplicate 或 low_value 不写事件；UPDATE 使用 corroborate/refine/evolve/correct/status_change；FLAG_DISPUTE/conflict 保留矛盾来源；INVALIDATE/invalid 保留旧正文和历史。除 ADD/SKIP 外必须校验目标和预期版本；状态不接受模型无依据提升为 verified/resolved。
- `RetrievalFilter`：含 mode、可信 company_id、query、硬/条件/软过滤及 as_of/read_scope；类别明确时过滤，一般意图作软偏好。read_scope 目标为 focused/profile/history/synthesis。硬过滤与明确条件不可放宽；软偏好不得直接排除候选。
- `MemoryHit`：指定 ID/company/version 的 Markdown 正文、来源、匹配原因及可选分数；新增 memory_category、memory_type、related_memory_ids。verification_status 为 unverified/pending/verified/disputed，lifecycle_status 为 active/invalidated。
- `RetrievalResult`：状态、hits、可选历史/证据及候选数、降级步骤、警告。
- `HistoricalSnapshot`：历史版本元数据和正文；历史检索不得借用当前版本向量或 FTS 冒充历史结果。
- 类别相关时间及关联字段：subject_key、effective_from/effective_to、report_periods、event_time、related_memory_ids、status_as_of、work_time。跟踪/风险状态按待确认约束处理，不将候选枚举提前定案。Memory 的旧 report_period 与新 report_periods 不得形成双重权威；Documents 的 report_period 仍用于单份资料。
- `related_memory_ids` 只能引用已存在、同公司、授权可见且由 Update Retrieval 返回的真实 ID。人工反馈 accepted/partially_accepted/rejected/pending 是正文工作记录，不要求独立决策表。
- 企业综合观察结果至少含 company_id、generated_at、as_of、source_memories（memory_id/version）、分析正文及 information_gaps，不分配正式 Memory ID/version。

## 接口责任

| 接口 | 调用方 → 实现方 | 输入 | 输出 | 校验/错误边界 |
|---|---|---|---|---|
| `retrieveForRead()` | Agent → Retrieval | Subject、query、已校验 Filter、可信 Auth | `RetrievalResult` | 权限/主体/硬过滤错误为 INVALID_INPUT 或 FORBIDDEN；索引或文件异常为 ERROR/PARTIAL；不静默放宽明确条件 |
| `retrieveForUpdate()` | Update → Retrieval | Subject、候选、可信 Auth | 旧记忆、相关历史与证据组成的 `RetrievalResult` | 只读；可信目标 ID 优先；候选不足返回 NO_MATCH/PARTIAL，不自动 ADD |
| `commitMemory()` | Update → Storage | 经校验提案、expected version、可信 Auth | 状态、memory ID/version、操作 ID | 唯一正式写入入口；验证公司、来源、schema、版本与路径；幂等写入、快照和索引同步；不可恢复不一致返回 PARTIAL/ERROR |
| `getMemory()` | Retrieval/Agent → Storage | Subject、memory ID、可选版本、Auth | 当前 Markdown 或历史快照 | 校验归属、授权、版本和哈希；异常正文不得返回给 Agent |
| `resolveSources()` | Retrieval/Agent → Storage | Subject、SourceRefs、可选 as-of、Auth | 定位证据与来源状态 | 所有来源检查企业归属、权限及时间；不可解析来源显式标记 |
| `getCompanyProfile()` | Agent → Profile | Subject、可选 as-of、Auth | 前五类记忆的 profile.md 总览及来源版本清单 | 当前缓存失效时重建；历史总览使用历史快照 |
| `generateCompanySynthesis()` | Agent → Profile | Subject、query、可选 as-of、Auth | 综合分析、source_memories 与信息缺口 | 按需生成，不写 memories/events，不自动新增事项或改变风险状态 |
| `rebuildIndexes()` | 启动/维护 → Storage | Subject、scope、Auth | 重建状态与警告 | 从 Markdown 和快照重建派生索引；不修改正文及正式版本时间 |

`AuthContext` 仅由可信运行时产生，不得从 LLM JSON 或用户可控过滤条件中构造。Storage 与 Retrieval 只通过端口交互，不读写对方内部表或文件。

上述为职责和语义约定，精确 TypeScript 签名、错误结果结构及状态映射仍需双方定稿。Update 负责决定变更，Storage 校验并执行发布；本阶段仍不实现同事负责的正式提取与更新决策。

## 当前 mock 边界

`tests/fixtures/` 中的 mocks 仅用于单元/契约/集成测试，必须明确标记 synthetic。正式运行路径不提供 mock provider，不返回伪造 embedding 或检索命中。

已授权的独立前端可用虚构案例演示，但当前仅覆盖旧版画像主题，不能当作 V1.3 全量实现。验收按 T01–T21 连续场景和人工核验，不另设独立量化 Benchmark 为完成门槛。

