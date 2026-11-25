# 上市企业 Agent 长期记忆系统

面向上市企业研究的长期记忆 MVP。系统以主题级企业画像记忆为目标，通过 Markdown 保存可读记忆，以 SQLite 管理元数据、历史快照和可重建检索索引。

## 需求基线

项目需求以 [`REQUIREMENTS.md`](./REQUIREMENTS.md) V1.2 为准。当前仅实现 Company；User 只预留类型和目录。当前开发分工：`storage` 与 `retrieval` 由项目负责人实现，`extraction` 与 `update` 由协作者实现。

## 开发状态

目前为项目骨架阶段，正式业务模块尚未实现。不要将测试 mock 用作正式运行时数据或检索结果。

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
