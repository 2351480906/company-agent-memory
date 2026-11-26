# Storage Foundations Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement task-by-task.

**Goal:** 实现方案 A 阶段 1–2 的安全 Markdown 编解码与 SQLite 初始化/迁移基础。
**Architecture:** 冻结 domain 不变，新增内部存储基础组件。当前组件不开放正式 Memory 写入口，commit/恢复协议在后续阶段实现。
**Tech Stack:** TypeScript、Node 24 node:sqlite、yaml 2、Vitest。
**Spec:** docs/architecture/storage-implementation-design.md（维护者已确认方案 A）。

## Global Constraints

- 仅 feature/storage；不操作 main、develop、Storage stash；不更改冻结公共契约。
- YAML 安全解析、平铺 Metadata；正文保持原始字节对应的文本，SHA256 是完整 Markdown UTF-8 字节。
- SQLite FK/JSON/类别映射/正式事件配对/版本唯一；迁移事务与 checksum 防漂移。
- 不实现 Extraction/Update/Retrieval；不声称本轮具备六个正式端口或发布恢复。

## Review Focus

- 路径穿越及已有符号链接逃逸：Task1 验证实际文件路径，不仅词法检查。
- YAML 重复键、别名、自定义标签及隐式日期：Task1 必须拒绝危险解析，不改变元数据日期类型。
- 正文空白/CRLF 和来源标记：Task1 往返和完整字节哈希测试。
- 半途迁移与旧库漂移：Task2 事务回滚、重启、checksum 与未知迁移拒绝测试。
- 数据库约束和 FTS 真实能力：Task2 在临时库实际查询，不以 mock 验证。

## Task 1: Markdown 与路径基础

Files: src/storage/paths.ts、markdown.ts；tests/storage/paths.test.ts、markdown.test.ts。
Interfaces: resolveDataPath(root, relative): Promise<string>；memoryRelativePath(companyId,memoryId): string；serializeMemoryMarkdown(metadata,body): string；parseMemoryMarkdown(text): {metadata,body,content_hash}。

- [x] 写测试：正式 fixture 往返；正文前后空白、CRLF、[S2] 越界；非法 YAML/重复键/别名/标签；日期保持字符串；../../、绝对路径、根目录及中间目录符号链接拒绝。
- [x] 运行新增测试，观察模块未实现导致失败。
- [x] 最小实现：yaml core schema，无别名/自定义标签；domain Metadata + Hit 校验；规范 LF Frontmatter 与保真正文；ID 到确定性路径，拒绝任意已有 symlink/junction。
- [x] 重跑 Task1 测试、typecheck，确认通过。

路径组件只为可信进程管理的 data 目录提供边界；不能防御本机恶意进程在检查后替换目录，文件实际 Writer 后续需协调锁和原子写入。当前不提供 Memory 正式落盘方法。

## Task 2: SQLite 与迁移

Files: src/storage/database.ts、migrations.ts；migrations/001_initial.sql；tests/storage/database.test.ts。
Interfaces: openStorageDatabase(filename): DatabaseSync（新库或通过迁移校验的库，异常关闭）；applyMigrations(db,migrations): void；loadMigrations(): Migration[]。

- [x] 临时库测试：初始化可重入、8 表/双 FTS、FK、JSON、topic/type 组合、状态适用性、事件配对和版本唯一；复合索引查询计划。
- [x] 迁移测试：坏 SQL 回滚、原事务拒绝嵌套、相同版本 checksum 变更拒绝、未来未知版本拒绝；未纳管旧库拒绝静默接管。
- [x] 运行并观察缺实现失败，再实现事务性迁移及初始化。六业务表、两向量表、schema_migrations 工程表；未建立业务恢复日志（后续 Writer 阶段）。
- [x] SQLite 向量仅 float32 BLOB/维度/hash 格式约束，真实归一化、模型生成留后续。
- [x] 完整 install --frozen-lockfile/typecheck/test/build，独立复核；同步实际完成状态并提交本地功能分支。

## 执行记录

方案 A 已获用户确认，本轮采用当前功能分支原地实现与一次最终独立复核，不再为例行实现细节重复请求审批。实现结果在完成时追加；不自动推送或合并。


2026-11-26：Task1 与 Task2 均先观察缺失模块失败，再实现通过。全量检查通过 101/101（Storage 15）；实际临时库验证 FTS/JSON/FK/所有主题组合、向量尺寸及哈希、事务回滚与版本漂移。独立复核无 critical/important 问题。work_time 按设计仅保存在 Frontmatter/快照，SQL 暂不单列；启动恢复尚未实现，内部 database handle 不作为正式服务入口。所有阶段基础实现一起提交，未按单组件拆分提交。
