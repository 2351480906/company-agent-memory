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
