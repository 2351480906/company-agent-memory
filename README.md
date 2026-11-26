# 上市企业 Agent 长期记忆系统

面向上市企业研究的长期记忆 MVP。采用六类业务框架：企业基础画像、经营与财务特征、重大事件、持续跟踪事项、历史审查与工作记录、企业综合观察。前五类通过 Markdown 保存正式记忆，以 SQLite 管理元数据、历史快照和可重建索引；综合观察按需生成，不写入正式记忆。

## 需求基线

项目需求以 [`REQUIREMENTS.md`](./REQUIREMENTS.md) V1.3 为准（2026-11-26 同步）。V1.2 原文保存在 [`docs/requirements/REQUIREMENTS_V1.2.md`](./docs/requirements/REQUIREMENTS_V1.2.md)。当前仅实现 Company；User 只预留类型和目录。当前开发分工：`storage` 与 `retrieval` 由项目负责人实现，`extraction` 与 `update` 由协作者实现。

## 开发状态

当前提供已冻结 V1.3 公共契约 `1.3.0`：TypeScript/Zod 类型、13 个接口声明、契约测试和演示组件回归测试。CandidateMemory 已移除 claims，类别/类型/主题联合校验，结果明确区分失败、无匹配、版本冲突和幂等回执。没有实现正式 Extraction/Update/Storage/Retrieval 业务。前端仍使用旧版画像虚构案例，未接入正式记忆库。

D01–D13 已按最终技术复审和维护者授权冻结；默认 formalPolicy 启用五类 41 主题、七个跟踪状态、四个风险状态及独立 risk。详见 [`docs/architecture/V1.3-contract-decisions.md`](./docs/architecture/V1.3-contract-decisions.md)。Storage 草稿 `storage-wip-before-demo-ui` stash 本次未恢复或修改，后续适配需另行检查。测试 mock 不能进入正式业务运行路径。

变更、待确认事项与适配顺序见 [`docs/requirements/V1.3-sync.md`](./docs/requirements/V1.3-sync.md)。V1.3 改为连续场景 Demo 和功能核验，不要求独立量化 Benchmark；页面展示目标继续保留。

## 环境

- Node.js 24（当前检查环境：v24.22.3）
- pnpm 11（当前检查环境：v11.25.0）
- TypeScript

安装依赖并运行基础检查：

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

`pnpm-workspace.yaml` 为当前单包项目固定 hoisted 安装布局，以避免本机 pnpm 默认链接布局与已安装依赖不一致，便于 Windows 和 CI 使用相同命令。新增 `@testing-library/react`、`@testing-library/user-event`、`jsdom` 为开发依赖：挂载真实 React 组件并验证过滤、历史和导出交互，不用于正式模块。

SQLite 驱动、模型推理运行时与中文分词器将在实际运行环境验证后单独确定。Embedding、LLM 与可选 reranker 必须通过 provider 边界接入。

## 前端演示

安装依赖后，在本机 PowerShell 的项目目录运行，保持窗口运行：

```powershell
node .\node_modules\vite\bin\vite.js --host 127.0.0.1 --port 5173 --strictPort
```

访问 <http://127.0.0.1:5173/>。页面使用明确标记的虚构案例，当前检索为前端交互演示。

四个页面覆盖企业画像、记忆检索、更新对比和来源档案。支持主题/核验条件筛选、历史正文切换、证据锚点回溯、Markdown 画像导出和本地文本预览。完整讲解步骤见 [`docs/demo-walkthrough.md`](./docs/demo-walkthrough.md)。

检索页的快捷问题保留已有主题和核验过滤；画像页快捷入口明确发起全局搜索并清除旧过滤。组件测试已验证 Markdown 文件名/实际内容、旧版本正文/证据及来源高亮定位；本次未用原生浏览器验证下载落盘或正式存储模块。

Codex 沙箱中的服务可能已监听端口但无法被 Windows 浏览器访问。此时应在本机 PowerShell 启动，或由 Codex 在经批准的主机环境中启动服务。端口占用时先检查对应进程，不关闭未知进程。

## 目录

参阅 [`AGENTS.md`](./AGENTS.md) 中的模块归属和工程规则，以及 [`docs/architecture/public-contracts.md`](./docs/architecture/public-contracts.md) 中的公共契约。

### PR #1 第二轮契约整改（历史记录，冻结前）

过滤条件与来源一一对应，明确条件不可软化；端口完成状态与结果联合校验，Retrieval NO_MATCH 保留诊断。Candidate/Update 状态建议携带 origin、理由与父级来源子集证据；[Sn] 映射到版本内有序 source_refs。SKIP 可无版本重放；commit PARTIAL 仅代表正式发布后索引待恢复，发布未知不能重发 ADD。D01–D13 全部 pending，未启用正式策略，未修改 contractVersion 为 1.3.0。

2026-11-26 本地实际执行：pnpm typecheck、pnpm test（5 文件、66 项）、pnpm build 均成功；其中 59 项 Schema、3 项演示检索、4 项 React/jsdom 交互。没有新增依赖。测试不覆盖真实鉴权、存储恢复、模型、数据库迁移或 T01–T21。

### 1.3.0 冻结

正式版本与全部默认导出已统一使用 formalPolicy；pendingPolicy 仅显式保留。Read 资料兜底走独立 Agent/resolveSources 路径，不冒充旧 Memory。确认引用及冻结范围见决议文档。冻结不实现四个正式模块，不变更需求原文、main 或 Storage stash；PR #1 仍待维护者决定合并。

冻结验证（2026-11-26）：pnpm install --frozen-lockfile、pnpm typecheck、pnpm test（6 文件、86 项）、pnpm build 均成功；其中新增 20 项正式策略默认入口测试，另有全 41 主题类别映射测试。此结果不是正式模块集成或 T01–T21 验收。

### Storage 阶段 1–2（方案 A）

已实现内部安全 Markdown/YAML 编解码、确定性 Memory 路径与符号链接边界检查、SQLite 初始化和事务迁移。运行时采用 Node 24 内置 node:sqlite（本机 24.22.3 / SQLite 3.54.1 已验证 FK、JSON 和 FTS5）；新增 yaml 2 直接依赖用于 core schema、重复键/标签/别名限制与序列化，避免使用 gray-matter 默认引擎处理权威元数据。

数据库包括六张业务表、两张当前向量表、双 FTS5 及 schema_migrations 工程表。迁移默认读取仓库 migrations 目录；打包部署需连同该目录分发。按版本记录 SQL 校验和，换行统一为 LF，已执行迁移不可修改。未知旧库/未知版本拒绝自动接管，需要备份及单独迁移方案。

基础 API 位于 src/storage，仅内部使用，不代表已实现六个 Storage 端口。尚无正式文件 Writer、权限/真实来源查询、幂等日志、启动恢复门禁或自动索引同步。临时数据库直接 SQL 的测试只是结构验证，完整 snapshot/来源/时间语义仍须未来 Writer 经过 domain 及实际查询校验。

路径检查假设 data 根目录由可信进程独占管理，拒绝已有符号链接/junction，不能防御本机恶意进程并发替换路径；后续 Writer 必须结合锁与原子写入，不能把本组件单独视为完整安全落盘协议。

方案与采纳差异见 [Storage 实施方案](./docs/architecture/storage-implementation-design.md)。

本轮实际验证：pnpm install --frozen-lockfile、pnpm typecheck、pnpm test（9 文件、101 项，其中 15 项 Storage）、pnpm build 通过。独立复核未发现严重或重要问题；不表示 Writer/恢复或 T01–T21 已通过。
