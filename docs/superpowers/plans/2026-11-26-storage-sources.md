# Storage Sources Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans task-by-task.

**Goal:** 实现冻结 MemoryStorage 的 ingestDocument、appendContext、resolveSources。
**Architecture:** 原件/Context Markdown + SQLite 来源元数据；source_operations 工程日志记录规范 payload、结果和待物化文件，DB 提交后原子替换文件，打开服务先恢复再开放来源读取。单实例串行执行；多进程共享写入不是本阶段能力。
**Tech Stack:** 现有 Node24/sqlite/yaml/Zod，无新依赖。
**Spec:** docs/architecture/storage-implementation-design.md，1.3.0 公共契约。

## Constraints and review focus

- 主体/可信 Auth 先于完整输入验证，未授权不读数据；Company 须由可信管理流程预先登记。
- 不改001迁移，新增002工程日志；规范摘要和结果重放跨重启有效，不恢复 Storage stash。
- UTF-8 txt/md 真实解析分块；其他文件保存原件并 pending/PARTIAL，不伪造解析。
- Context 仅追加，消息 ID 稳定、异内容冲突；系统 available_at 独立于 occurred_at。
- 验证双企业、非法输入/哈希/路径、同操作异内容、源文档/chunk归属、文件损坏、历史截止时间与中断恢复。
- 不实现正式 Memory Writer/Extraction/Update/Retrieval，不声称整体恢复完成。

## Tasks

- [x] tests/storage/sources.test.ts：真实临时库及文件集成测试，先失败再实现。
- [x] migrations/002_source_operations.sql：操作回执+待写文件，完成后清除文件内容但保留摘要/回执。
- [x] src/storage/source-files.ts：受控路径、原子物化与哈希验证；src/storage/source-store.ts：实现 Pick<MemoryStorage,三端口>，不暴露占位成功方法。
- [x] 原输入同 operation_id 重放；旧 Context 操作不得覆盖后来追加内容；中断后重开恢复原操作。
- [x] 全量 typecheck/test/build、独立复核、文档及本地提交；不自动推送。

## Operation boundary

root/db 必须匹配，由可信宿主独占使用；同进程重复 root 打开拒绝。跨进程锁由宿主保障，本阶段不提供多进程并发能力。AuthContext 从可信运行时注入，不采信客户端授权 JSON。Context YAML 保存完整消息与定位元数据，不按可伪造标题切分。资料存在不代表陈述已核验。

执行记录：三个端口先观察缺模块测试失败，再真实实现。额外复现了持久化元数据损坏错误归类，修复后通过。110/110（Storage24，来源端口9）；独立复核未发现 critical/important。确认 source_operations 仅属工程日志，001 与冻结公共契约未变。本轮提交本地，不自动推送。
