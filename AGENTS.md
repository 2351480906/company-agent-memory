# Agent 开发约定

## 目标与需求基线

- 完整需求以 `REQUIREMENTS.md` V1.3 为准（2026-11-26 同步）；V1.2 原文仅供历史追溯，位于 `docs/requirements/REQUIREMENTS_V1.2.md`。目标为六类企业长期记忆：企业基础画像、经营与财务特征、重大事件、持续跟踪事项、历史审查与工作记录、企业综合观察。允许保存有来源的风险、监管和审查工作记忆，不构建自动舞弊认定或完整审查工单/风险管理平台。
- Markdown 是记忆正文和 Frontmatter 的权威来源；SQLite 管理身份、元数据投影、历史快照及派生索引。索引可重建，不能覆盖正文。
- 当前实现 Company。User 仅预留 Subject 类型和目录；请求须返回 `UNSUPPORTED_SUBJECT`，不得写入企业记忆。
- 需求文件中标为建议、可配置或需实测的工程选项不能描述成已验证的性能承诺。
- 前五类为正式 Memory；第六类 `company_synthesis` 为按需生成的派生分析，必须引用来源 Memory ID/version，不写入 `memories`/`memory_events`，不自动新增风险或修改状态。`profile.md` 是前五类正式记忆的结构化总览，不是综合观察。
- 提取直接生成主题级 Markdown 候选，不输出原子事实、`claims` 或逐条 `evidence_quote`。`memory_category`、分类内 `topic_key` 与 `memory_type` 联合校验；模型不得任意组合。
- 1.3.0 已冻结第四类七主题、七个 tracking_status、四个 risk_status 和独立 risk 拆分规则；以冻结决议为准，不擅自扩展字典、DDL 或业务表。
- 当前 `src/domain` 提供已冻结 `1.3.0` 契约和 13 个接口声明，默认 formalPolicy；pendingPolicy 只可显式用于受限模式/测试。Schema 冻结不代表正式业务模块已实现。先阅读 docs/architecture/V1.3-contract-decisions.md；不得恢复、删除或覆盖 Storage stash。

## 模块归属

| 模块 | 归属与边界 |
|---|---|
| `src/storage/` | 本项目负责人：Markdown/YAML、SQLite、版本快照、Writer、来源解析、索引同步/重建、一致性与恢复。唯一正式记忆写入入口。 |
| `src/retrieval/` | 本项目负责人：Read/Update Retrieval、过滤、召回、融合、排序、降级和上下文组织。只读，不决定或执行更新。 |
| `src/extraction/` | 已实现正式主题级候选提取；Context 信任信息经 Storage 内部授权读取，AI 消息仅作辅助上下文。 |
| `src/update/` | 已实现正式更新提案；不直接调用 Writer，须接收可信宿主传入的真实 Retrieval 结果。 |
| `src/domain/` | 共同维护的公共类型、运行时 Schema、主题与状态枚举；修改契约须同步协作文档并先对齐。 |
| `src/profile/`, `src/agent/` | Profile/Synthesis 已实现只读派生视图及完整范围、来源覆盖、引用与预算保护；Agent A1–A5 已实现可信写入、研究查询、资料兜底与最小 CLI。真实模型及完整业务验收仍待执行。 |
| `src/providers/` | 模型适配边界；不得把模型调用耦合进业务规则。 |

跨模块通过公共类型和接口调用，禁止直接修改其他模块内部数据。`UpdateProposal` 由 Update 决策；Storage 只校验并执行持久化操作、版本记录和索引同步。

## 工程约束

- 已确认的展示目标补充：允许 React + Vite 本地前端工作台，开发于 `feature/demo-ui`。虚构案例及预设版本须明确标记为演示；演示关键词匹配不得描述为真实 Embedding/混合检索，测试 mock 不得进入正式模块。当前前端未连接正式记忆库，页面指标由演示数据计算。

- TypeScript；本地文件系统 + SQLite；不引入独立向量数据库、大型 Agent 框架、Web UI 或服务端 API，除非需求经确认变更。
- Embedding 使用 Qwen3-Embedding-0.6B、归一化余弦等价内积、Exact Search；关键词使用 FTS5/BM25，混合使用 RRF；BGE-reranker-v2-m3 可选，须实测后启用。
- Embedding Provider 由可信宿主配置明确选择：`qwen` 私网兼容路径或 `dashscope` 云端路径。环境变量只提供所选 DashScope Provider 的运行参数和密钥，不能静默覆盖已有私网配置；发生选择冲突时失败关闭。`allow_model_outbound=true` 只是技术外发门禁，不代表组织已批准将真实企业资料发送至云服务；外发前还须满足适用的数据政策和授权。
- DashScope 请求模型别名与可信 `revision`/向量代际标签分开。该标签用于现有索引绑定、失效及重建，不是不可变权重哈希；供应商在别名不变时静默更换权重无法由本系统自动检测。可信宿主确认代际变化后必须换标签并重建 Embedding 索引，旧绑定向量不得参与当前召回。
- 模型、SQLite 驱动、中文分词和解析器通过适配器/边界隔离。所有新依赖在 PR 中说明用途；优先最少依赖。
- 权限、公司归属、ID、路径、来源、版本、Schema 和一致性由确定性程序校验。LLM 不生成 SQL、不决定可信企业身份、不绕过硬过滤。
- Markdown 解析使用安全 YAML 模式；路径限制在 data 根目录，拒绝绝对路径、路径穿越和越权符号链接。
- 记忆需有来源；区分事实、公司主张、外部观点、用户主张和计划。未知信息不得猜测；AI 既有回答不能单独成为事实证据。
- 竞争性风险假设仅保存输入资料/人工记录已明确提出且有来源的内容，保留提出主体和待验证状态，模型不得自行创造假设或将其升级为事实。
- 更新操作为 ADD、SKIP、UPDATE、FLAG_DISPUTE、INVALIDATE；UPDATE 子类型为 corroborate/refine/evolve/correct/status_change。Storage 执行校验后的持久化，不实现 Update 决策。
- Mock 仅用于测试；不得伪造模型响应、Embedding、检索结果或测试通过记录。
- 不提交 API Key、真实企业资料、内部研究记录、运行数据库、模型权重或 `.env` 文件。

## Git 与变更规则

- `main` 为稳定分支；功能先进入 `develop`，通过 Pull Request 集成；整体联调通过后再进入 `main`。
- 功能分支：`feature/storage`、`feature/retrieval`、`feature/extraction`、`feature/update`。协作者加入后再为其创建后两者。
- 禁止未经确认 force push、删除远程分支、覆盖已有代码或直接向 `main` 提交正式业务代码。
- 需求冲突、权威存储变更、模型更换、主题分类变更、破坏性迁移及公共接口破坏性调整，先提出差异和理由，等待确认。
- 变更保持小而相关；Storage/Retrieval 必须有独立测试，关键流程需集成测试。按 V1.3 T01–T21 保留连续场景输入、Markdown、日志、操作结果和人工核验结论；不要求独立量化 Benchmark，不把工程测试通过当成完整需求验收。


## PR #1 冻结约束

- D01–D13 按最终技术复审及维护者本会话授权冻结为 1.3.0；确认记录保留原始引用，不代填同事签名。所有默认 Schema/TopicKey 使用正式策略；后续公共规则变更须新评审及版本更新。
- CandidateMemory.status_suggestions 是 extraction 观察；UpdateProposal 的 ADD/UPDATE 建议 origin=update，均须理由及父级来源子集证据。正式 metadata 仅 Storage 确定，不直接复制建议。
- Filter 实际字段与 condition_origins 一一对应；明确条件不能软化，模型不能标 explicit；矛盾明确条件 INVALID_INPUT。授权、公司、as_of 不放宽。
- 各端口成功/部分/失败与 data 内容联合校验。Retrieval NO_MATCH 保留诊断；ERROR/PARTIAL 不授权 ADD。commit PARTIAL 仅为已发布但索引待恢复；不确定发布须保留同 operation_id 恢复，禁止重复 ADD。SKIP 重放无版本/事件。
- [Sn] 对应该版本 source_refs[n-1]；重排/去重同步重写正文，保留不可变历史。结构验证不等于来源真实性/权限验证。
- 全部端口的可信入口先验证最小请求头，识别 User 后返回 UNSUPPORTED_SUBJECT，再授权 FORBIDDEN，再完整 Schema 验证 INVALID_INPUT；不得把这三种状态混淆。
- PR #1 的契约冻结阶段不实现正式模块。后续 Storage 已按维护者确认的方案 A 完成；Retrieval R1–R4、Extraction、Update 已实现，Storage stash 不得恢复或改写。

- Read NO_MATCH 可由 Agent 独立资料路径定位 SourceRef 后调用 resolveSources，标记非长期记忆；不得改写 Update 旧 Memory 检索封套或把资料当 Memory。该资料兜底已实现，但不替代 Profile/Synthesis 的正式 Memory 完整范围读取。

## Storage V2.1 参考方案

- 同事原稿见 `docs/references/存储架构_V2.1.md`，对齐方案见 `docs/architecture/storage-implementation-design.md`。原稿是参考资料，不能覆盖已冻结 1.3.0；维护者已确认方案 A，S01–S09 按保持冻结接口处理。
- 尤其不得未经确认改名 tracking_item、删除 unknown/operation_id、改变事件 action/subtype，或按双向关联无版本更新规则直接修改 SQLite/权威文件。按已确认方案 A 实施，公共变更仍须另行确认。

## Storage 基础实现状态

- 已有内部 Markdown codec、路径校验、Node 24 node:sqlite 初始化/迁移；六业务表、两向量表、双 FTS5 和 schema_migrations 工程表。yaml 为安全 Frontmatter codec 直接依赖。
- SourceStorage 已实现全部六端口，含真实来源/企业校验、来源与Memory发布日志/恢复、当前版本FTS/Embedding同步和rebuildIndexes。openStorageDatabase 只是基础 DB 初始化，不代表恢复完成。索引绑定已发布version/hash/输入与模型或分词版本，旧版本不能借用当前索引；真实模型未配置时必须明确MODEL_UNAVAILABLE。来源服务仅支持可信宿主独占 root，不支持多进程共享写入；不得绕过服务修改来源表或文件。

- 阶段5：迁移007隔离旧无绑定索引并补充完整身份列，001–006及冻结公共契约不变。Qwen HTTP Provider 仅允许显式本机/私网端点；open不自动联网。真实模型烟测须显式环境配置，ControlledProvider和HTTP夹具不能作为真实模型验收。

- PR #2 来源规则：区分 operation_id 请求幂等与同公司原件 hash 去重；重放必须验证真实来源。跨平台大小写路径冲突拒绝，不静默合并ID。迁移003仅在原件/原回执/分块身份完整验证后补齐旧hash/manifest；001/002不可改写。正式Writer/索引须绑定已发布版本和hash，禁止当前索引冒充历史。

- 阶段4：Memory状态建议由可信宿主注入StateApprover批准，默认拒绝状态提升；新建/转为独立risk另需准入批准。迁移004保留全文件hash、work_time投影和memory_operations，已发布写入在索引未实现前必须PARTIAL/indexes_pending。所有服务请求先恢复后读取，不能让模型提供状态确认器。

- PR #3整改：内容/证据变化不得静默继承verified及风险/跟踪结论，确认器须按reconfirmation_required明确批准。来源只支持旧顺序保留+新追加，争议必须含双方来源。
- 005协议经维护者批准：待发布区与同步最终发布临界区区分prepared_at和正式时间，恢复只重定时未发布意图，不改已发布历史。旧004未发布隔离，旧时间不可信的as_of明确错误；墙钟回退暂停发布。公共domain及001–004不可改写。详见docs/architecture/PR3-publication-proposal.md。

- PR #4整改：008向量摘要统一绑定字节/对象/规范输入/模型；NULL旧行不可补签，须真实Provider重新生成。当前向量/FTS读取须校验可信当前Snapshot与head，不接受旧版残留行；fts-zh-v2规范化大小写。HTTP只允许私有IP字面量并直连，拒绝DNS及公网/mapped IPv6；真实模型仍待验收。

## Retrieval阶段边界

- R1已实现buildRetrievalFilter及Storage兼容内部selectRetrievalCandidates；内部空候选不是完整Retrieval NO_MATCH，不授权ADD。
- 筛选复用Storage授权/串行/恢复/getMemory；先验证权威再SQL，历史先选版本再按snapshot筛选，禁止当前active裁剪历史。as_of时同企业提交序出现跨Memory时钟回退则保守报错，不改Writer时间语义。
- R1解析为受控字段语法与soft主题；不确定明确限制拒绝，不默认调用或模拟模型。R2内部混合召回、R3内部历史快照召回/来源回溯与R4正式双模式端口已实现；真实模型及完整需求场景仍待验收。索引读取必须在Storage串行边界内，不得绕过摘要/权威校验。

- R2使用SourceStorage.recallCurrentCandidates同一read门禁完成筛选、索引验证、query embedding和RRF；禁止释放锁后绕过IndexManager。只读适配器复用现有绑定/摘要和fts-zh-v2。
- R2仅内部结果，不是正式RetrievalResult或ADD依据；模型/索引故障PARTIAL/ERROR，历史索引借用拒绝。精确ID仅在合法候选内保留；软主题仅同分辅助。不得把分数当事实置信度。Reranker尚未实现，真实模型仍待验收。
- R1受控语法与R2相关性文本复用同一有限解析；原始Filter不变。明确报告期、状态和ID只作为元数据条件，纯单主题可用标准主题标签。无语义文本时不伪造排名；R4完整元数据路由和精确ID部分未命中诊断已实现。
- R3使用R1选择的已验证HistoricalSnapshot与同一企业词典进行确定性词项扫描，词频不是BM25，历史向量明确不可用；不得借用当前索引。Storage同一read门禁内调用私有source实现resolveSources相同的证据定位，按所选版本source_refs序号与as_of回溯；不在门禁内重入公共端口。R3内部空候选、部分证据或无语义文本不得作为Update ADD依据。
- R4 `RetrievalService` 实现正式Read/Update；当前默认active即使直接传合法Filter也执行。纯元数据/完整画像及有限明确完整列举范围不经Top-K；范围未结构化的完整列举要求INVALID_INPUT。历史按快照和as_of，候选及来源来自Storage。Update验证候选来源、保留全部合法旧快照含失效/争议，匹配线索只排序；明确目标缺失或召回通道不完整时PARTIAL，不授权ADD。跨企业来源拒绝保留FORBIDDEN。多个Storage门禁间复核候选身份；并发变化返回ERROR。Profile/Synthesis 与 Agent 资料兜底已接入该正式读取边界；真实模型及完整业务验收仍待执行。
