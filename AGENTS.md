# Agent 开发约定

## 目标与需求基线

- 完整需求以 `REQUIREMENTS.md` V1.2 为准：建立可追溯、可更新的上市企业长期画像记忆，不开发舞弊审查或投资建议系统。
- Markdown 是记忆正文和 Frontmatter 的权威来源；SQLite 管理身份、元数据投影、历史快照及派生索引。索引可重建，不能覆盖正文。
- 当前实现 Company。User 仅预留 Subject 类型和目录；请求须返回 `UNSUPPORTED_SUBJECT`，不得写入企业记忆。
- 需求文件中标为建议、可配置或需实测的工程选项不能描述成已验证的性能承诺。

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
- Mock 仅用于测试；不得伪造模型响应、Embedding、检索结果或测试通过记录。
- 不提交 API Key、真实企业资料、内部研究记录、运行数据库、模型权重或 `.env` 文件。

## Git 与变更规则

- `main` 为稳定分支；功能先进入 `develop`，通过 Pull Request 集成；整体联调通过后再进入 `main`。
- 功能分支：`feature/storage`、`feature/retrieval`、`feature/extraction`、`feature/update`。协作者加入后再为其创建后两者。
- 禁止未经确认 force push、删除远程分支、覆盖已有代码或直接向 `main` 提交正式业务代码。
- 需求冲突、权威存储变更、模型更换、主题分类变更、破坏性迁移及公共接口破坏性调整，先提出差异和理由，等待确认。
- 变更保持小而相关；Storage/Retrieval 必须有独立测试，关键流程需集成测试。测试通过不能替代 T01–T18 需求验收。

