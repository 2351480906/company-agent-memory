# Memory Writer Implementation Plan

Goal: 阶段4 commitMemory/getMemory、正式快照及恢复。基准123f101，冻结domain不变。

用户确认可信宿主状态确认器；默认ADD unverified，有状态建议须确认器批准，独立risk准入须可信确认。确认器不是客户端JSON。SourceStorage复用授权/串行入口，委托MemoryPersistence。migration004新增Memory字节hash、work_time投影及memory_operations工程日志；001–003不改。事件与日志先事务提交，Markdown完成后标记published，恢复先于读。索引未构建时正式写入返回PARTIAL/indexes_pending；SKIP无版本/Event。

- [x] 真实DB/文件测试先失败：五种action、版本/幂等、来源与权限、历史as_of/精确版本、缺快照/文件损坏。
- [x] history.ts：完整连续事件链、快照重建哈希、当前文件/SQL/快照一致性。
- [x] writer.ts：状态确认器、来源/关联验证，元数据/Event/日志事务、文件替换及启动恢复；未知发布ERROR，不伪造PARTIAL。
- [x] 中途文件失败重开、旧操作重放不覆盖新版本、未批准状态/跨企业/用户主体测试。
- [x] 全量typecheck/test/build、独立复核、文档及本地提交。推送需后续确认。

不实现FTS/Embedding或rebuildIndexes；沿用单可信宿主独占边界，完整跨进程/电源故障保证非本轮能力。


执行结果：2026-11-26，新增14项真实Writer测试，先复现缺方法；另复现UPDATE独立risk准入绕过、证据损坏仍重放，修复后全部通过。全量138/138（52Storage），typecheck/build/diff检查通过；锁文件安装通过，无新依赖。独立复核未发现确认的阻塞问题，提出的Memory重放来源校验观察已补充测试并收紧。

实现合并于内部memory-store.ts（MemoryPersistence含私有完整历史验证，避免两个模块互相调用），SourceStorage共用授权、串行与恢复门禁。未构建索引，所以正式发布返回PARTIAL而非OK；无新模型调用、无Extraction/Update决策实现。保留单宿主边界，尚无多进程/完整电源故障保证。本轮仅本地提交，待维护者决定推送及新PR。
