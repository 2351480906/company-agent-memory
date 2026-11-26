# Agent 开发约定

## 目标与需求基线

- 完整需求以 `REQUIREMENTS.md` V1.3 为准（2026-11-26 同步）；V1.2 原文仅供历史追溯，位于 `docs/requirements/REQUIREMENTS_V1.2.md`。目标为六类企业长期记忆：企业基础画像、经营与财务特征、重大事件、持续跟踪事项、历史审查与工作记录、企业综合观察。允许保存有来源的风险、监管和审查工作记忆，不构建自动舞弊认定或完整审查工单/风险管理平台。
- Markdown 是记忆正文和 Frontmatter 的权威来源；SQLite 管理身份、元数据投影、历史快照及派生索引。索引可重建，不能覆盖正文。
- 当前实现 Company。User 仅预留 Subject 类型和目录；请求须返回 `UNSUPPORTED_SUBJECT`，不得写入企业记忆。
- 需求文件中标为建议、可配置或需实测的工程选项不能描述成已验证的性能承诺。
- 前五类为正式 Memory；第六类 `company_synthesis` 为按需生成的派生分析，必须引用来源 Memory ID/version，不写入 `memories`/`memory_events`，不自动新增风险或修改状态。`profile.md` 是前五类正式记忆的结构化总览，不是综合观察。
- 提取直接生成主题级 Markdown 候选，不输出原子事实、`claims` 或逐条 `evidence_quote`。`memory_category`、分类内 `topic_key` 与 `memory_type` 联合校验；模型不得任意组合。
- 第四类 7 个子主题是候选字典；`tracking_status` 是否启用及枚举、独立 `risk` 对象拆分、风险状态候选值和共享接口需保留待确认标记，不擅自固定 DDL 或扩展业务表。
- 当前 `src/domain` 提供 `1.3.0-draft.1` 契约与 13 个接口声明，未实现正式模块，未最终冻结。默认 `pendingPolicy` 禁用未批准的第四类字典/状态；工厂策略必须由可信程序依据已批准决议提供，不能采信客户端/模型。先阅读 `docs/architecture/V1.3-contract-decisions.md`。前端案例和 Storage stash 仍基于旧版；本次不得恢复、删除或覆盖 stash。

## 模块归属

| 模块 | 归属与边界 |
|---|---|
| `src/storage/` | 本项目负责人：Markdown/YAML、SQLite、版本快照、Writer、来源解析、索引同步/重建、一致性与恢复。唯一正式记忆写入入口。 |
| `src/retrieval/` | 本项目负责人：Read/Update Retrieval、过滤、召回、融合、排序、降级和上下文组织。只读，不决定或执行更新。 |
| `src/extraction/` | 协作者：当前仅公共接口、类型与测试 mock，不实现正式提取业务逻辑。 |
| `src/update/` | 协作者：当前仅公共接口、类型与测试 mock，不实现正式更新决策。 |
| `src/domain/` | 共同维护的公共类型、运行时 Schema、主题与状态枚举；修改契约须同步协作文档并先对齐。 |
| `src/profile/`, `src/agent/` | 共同集成；初始化阶段只设接口边界。 |
| `src/providers/` | 模型适配边界；不得把模型调用耦合进业务规则。 |

跨模块通过公共类型和接口调用，禁止直接修改其他模块内部数据。`UpdateProposal` 由 Update 决策；Storage 只校验并执行持久化操作、版本记录和索引同步。

## 工程约束

- 已确认的展示目标补充：允许 React + Vite 本地前端工作台，开发于 `feature/demo-ui`。虚构案例及预设版本须明确标记为演示；演示关键词匹配不得描述为真实 Embedding/混合检索，测试 mock 不得进入正式模块。当前前端未连接正式记忆库，页面指标由演示数据计算。

- TypeScript；本地文件系统 + SQLite；不引入独立向量数据库、大型 Agent 框架、Web UI 或服务端 API，除非需求经确认变更。
- Embedding 使用 Qwen3-Embedding-0.6B、归一化余弦等价内积、Exact Search；关键词使用 FTS5/BM25，混合使用 RRF；BGE-reranker-v2-m3 可选，须实测后启用。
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


## PR #1 第二轮冻结前约束

- D01–D13 全部 pending；技术建议不等于双方签字。contractVersion 保留 1.3.0-draft.1、pendingPolicy 继续关闭待批准字典/状态；确认后才启用正式策略并改为 1.3.0。
- CandidateMemory.status_suggestions 是 extraction 观察；UpdateProposal 的 ADD/UPDATE 建议 origin=update，均须理由及父级来源子集证据。正式 metadata 仅 Storage 确定，不直接复制建议。
- Filter 实际字段与 condition_origins 一一对应；明确条件不能软化，模型不能标 explicit；矛盾明确条件 INVALID_INPUT。授权、公司、as_of 不放宽。
- 各端口成功/部分/失败与 data 内容联合校验。Retrieval NO_MATCH 保留诊断；ERROR/PARTIAL 不授权 ADD。commit PARTIAL 仅为已发布但索引待恢复；不确定发布须保留同 operation_id 恢复，禁止重复 ADD。SKIP 重放无版本/事件。
- [Sn] 对应该版本 source_refs[n-1]；重排/去重同步重写正文，保留不可变历史。结构验证不等于来源真实性/权限验证。
- 全部端口的可信入口先验证最小请求头，识别 User 后返回 UNSUPPORTED_SUBJECT，再授权 FORBIDDEN，再完整 Schema 验证 INVALID_INPUT；不得把这三种状态混淆。
- 本轮仅契约/文档/回归测试，不实现四个正式模块、数据库迁移或恢复 Storage stash。
