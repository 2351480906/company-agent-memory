# 贡献指南

## 分支与 Pull Request

- 从对应功能分支开展工作，避免直接在 `main` 开发。
- `feature/storage`、`feature/retrieval`、`feature/extraction`、`feature/update` 通过 PR 合并到 `develop`。
- PR 描述变更目的、需求依据、依赖理由、验证命令与结果；涉及公共 Schema 时更新 `docs/architecture/public-contracts.md`。
- `main` 只接收联调通过的稳定版本。不得 force push 或删除远程分支。

## 代码与测试

- 确定性代码负责权限、过滤、Schema、路径、版本、来源和写入；LLM 只在已定义 provider 边界内承担理解或建议。
- 为 Storage 与 Retrieval 增加独立测试；故障恢复、版本和权限关键路径增加集成测试。
- Fixtures 中的模拟材料必须标记 `synthetic`，不可冒充真实披露。Mock 不可进入正式运行路径。
- 所有新增依赖在 PR 中说明必要性；不得加入独立向量数据库或未经确认的大型框架。
- 不提交 `.env`、密钥、真实企业资料、内部研究材料、运行数据库或模型权重。

