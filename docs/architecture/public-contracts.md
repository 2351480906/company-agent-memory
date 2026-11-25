# 公共数据契约与模块接口

本文件与 `REQUIREMENTS.md` 第 4–7、10 节配套。需求文档是业务语义权威；此处约定模块边界。契约变更需同步更新运行时 Schema 和测试。

## 公共类型

- `Subject`：`company | user` 与 ID。当前仅支持 Company 持久化；User 请求返回 `UNSUPPORTED_SUBJECT`。
- `SourceRef`：`document_chunk`（document/chunk ID）或 `context_message`（context/message ID）；调用前校验来源存在、企业归属、授权及定位。
- `CandidateMemory`：提取模块的候选 JSON。必需候选 ID、企业 ID、memory type、主题、标题、正文、claims 和 source refs；重要 claim 必须含证据摘录及来源。运行时定义见 `src/domain/contracts.ts`。
- `UpdateProposal`：更新模块给 Storage 的结构化建议。Storage 必须自行校验权限、来源、路径和期望版本；不采纳模型提供的 verified 状态。ADD 由程序分配新 ID/V1，UPDATE/INVALIDATE 带 target ID 与 expected version，SKIP 不写入。
- `RetrievalFilter`：含 mode、可信 company ID、query、硬/条件/软过滤和可选 as-of/read scope。硬过滤不可放宽；软偏好不得直接排除候选。
- `MemoryHit`：指定 memory ID/company/version 的 Markdown 正文、状态、来源、匹配原因及可选召回分数。
- `RetrievalResult`：状态、hits、可选历史/证据及候选数、降级步骤、警告。
- `HistoricalSnapshot`：历史版本元数据和正文；历史检索不得借用当前版本向量或 FTS 冒充历史结果。

## 接口责任

| 接口 | 调用方 → 实现方 | 输入 | 输出 | 校验/错误边界 |
|---|---|---|---|---|
| `retrieveForRead()` | Agent → Retrieval | Subject、query、已校验 Filter、可信 Auth | `RetrievalResult` | 权限/主体/硬过滤错误为 INVALID_INPUT 或 FORBIDDEN；索引或文件异常为 ERROR/PARTIAL；不静默放宽明确条件 |
| `retrieveForUpdate()` | Update → Retrieval | Subject、候选、可信 Auth | 旧记忆、相关历史与证据组成的 `RetrievalResult` | 只读；可信目标 ID 优先；候选不足返回 NO_MATCH/PARTIAL，不自动 ADD |
| `commitMemory()` | Update → Storage | 经校验提案、expected version、可信 Auth | 状态、memory ID/version、操作 ID | 唯一正式写入入口；验证公司、来源、schema、版本与路径；幂等写入、快照和索引同步；不可恢复不一致返回 PARTIAL/ERROR |
| `getMemory()` | Retrieval/Agent → Storage | Subject、memory ID、可选版本、Auth | 当前 Markdown 或历史快照 | 校验归属、授权、版本和哈希；异常正文不得返回给 Agent |
| `resolveSources()` | Retrieval/Agent → Storage | Subject、SourceRefs、可选 as-of、Auth | 定位证据与来源状态 | 所有来源检查企业归属、权限及时间；不可解析来源显式标记 |
| `rebuildIndexes()` | 启动/维护 → Storage | Subject、scope、Auth | 重建状态与警告 | 从 Markdown 和快照重建派生索引；不修改正文及正式版本时间 |

`AuthContext` 仅由可信运行时产生，不得从 LLM JSON 或用户可控过滤条件中构造。Storage 与 Retrieval 只通过端口交互，不读写对方内部表或文件。

## 当前 mock 边界

`tests/fixtures/` 中的 mocks 仅用于单元/契约/集成测试，必须明确标记 synthetic。正式运行路径不提供 mock provider，不返回伪造 embedding 或检索命中。

