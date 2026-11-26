# 上市企业 Agent 长期记忆系统

面向上市企业研究的长期记忆 MVP。采用六类业务框架：企业基础画像、经营与财务特征、重大事件、持续跟踪事项、历史审查与工作记录、企业综合观察。前五类通过 Markdown 保存正式记忆，以 SQLite 管理元数据、历史快照和可重建索引；综合观察按需生成，不写入正式记忆。

## 需求基线

项目需求以 [`REQUIREMENTS.md`](./REQUIREMENTS.md) V1.3 为准（2026-11-26 同步）。V1.2 原文保存在 [`docs/requirements/REQUIREMENTS_V1.2.md`](./docs/requirements/REQUIREMENTS_V1.2.md)。当前仅实现 Company；User 只预留类型和目录。当前开发分工：`storage` 与 `retrieval` 由项目负责人实现，`extraction` 与 `update` 由协作者实现。

## 开发状态

当前分支为前端演示与公共契约骨架，尚未接入正式记忆库。现有运行时 Schema 和测试仍使用 V1.2 字段，前端案例仍为旧版画像主题；本次仅同步需求及文档，尚未完成 V1.3 代码迁移。Storage 草稿保存在 `storage-wip-before-demo-ui` Git stash，后续恢复时也须按新基线检查。不要将测试 mock 用作正式运行时数据或检索结果。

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
```

SQLite 驱动、模型推理运行时与中文分词器将在实际运行环境验证后单独确定。Embedding、LLM 与可选 reranker 必须通过 provider 边界接入。

## 前端演示

安装依赖后，在本机 PowerShell 的项目目录运行，保持窗口运行：

```powershell
node .\node_modules\vite\bin\vite.js --host 127.0.0.1 --port 5173 --strictPort
```

访问 <http://127.0.0.1:5173/>。页面使用明确标记的虚构案例，当前检索为前端交互演示。

四个页面覆盖企业画像、记忆检索、更新对比和来源档案。支持主题/核验条件筛选、历史正文切换、证据锚点回溯、Markdown 画像导出和本地文本预览。完整讲解步骤见 [`docs/demo-walkthrough.md`](./docs/demo-walkthrough.md)。

Codex 沙箱中的服务可能已监听端口但无法被 Windows 浏览器访问。此时应在本机 PowerShell 启动，或由 Codex 在经批准的主机环境中启动服务。端口占用时先检查对应进程，不关闭未知进程。

## 目录

参阅 [`AGENTS.md`](./AGENTS.md) 中的模块归属和工程规则，以及 [`docs/architecture/public-contracts.md`](./docs/architecture/public-contracts.md) 中的公共契约。
