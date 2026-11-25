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

## 目录

参阅 [`AGENTS.md`](./AGENTS.md) 中的模块归属和工程规则，以及 [`docs/architecture/public-contracts.md`](./docs/architecture/public-contracts.md) 中的公共契约。
