# Retrieval R1–R4 实施计划

基线cc12ab96b21a93a1b99d7072ec42454dd9e9eec3；维护者明确授权基线正常后直接实施R1。本轮不再请求设计确认。

1. R1：buildRetrievalFilter及参数化元数据筛选。明确条件保留且冲突拒绝；推断仅soft；当前默认active，历史/Update不预先排除invalidated。Auth先User→权限→完整Schema。验收：条件来源一一对应、跨公司拒绝、SQL注入隔离、报告期/事件精度、先历史版本后状态筛选、权威损坏不为空、无模型调用及索引写入。
2. R2：同一R1候选集在Top-K前过滤，精确ID保留；复用Storage当前FTS/向量字节摘要及词法，真实query embedding、内积Exact Search、RRF和稳定平局。模型不可用明确PARTIAL，未配置不伪造；Reranker可选后续接入，不影响基本闭环。
3. R3：复用getMemory/resolveSources进行历史正文/证据回溯；旧快照不能用当前FTS/向量。先选as_of内最后版本；同企业事件按实际插入次序发生全局墙钟回退时，历史查询保守拒绝，避免声称跨Memory墙钟精确性。此检测不改Writer和迁移，持久化全局水位保证留后续方案评审。
4. R4：完成retrieveForRead/retrieveForUpdate与诊断封套，故障/不完整与NO_MATCH区分；Update不写正式记忆，不创建提案。Read资料兜底在独立Agent路径，资料不冒充Memory；画像/综合观察仍由对应端口负责。

## R1设计和内部依赖

- 新增retrieval/filter-builder.ts（仅实现公共buildRetrievalFilter）和metadata-sql.ts（受控字段、绑定参数）。不创建尚不能执行的两个检索端口。
- SourceStorage新增兼容内部selectRetrievalCandidates，复用invoke/read门禁与MemoryPersistence.get；公共MemoryStorage和冻结domain不变。内部封套返回完整snapshot数组，空数组是筛选结果，不是完整Retrieval NO_MATCH。
- 先在同一串行请求内验证该公司所有当前Memory/历史链，避免损坏SQL元数据先排除权威对象而伪造无匹配；再执行受控SQL筛选；选中结果必须与已验证快照身份一致。不把DB/事务暴露给Retrieval，不建立第二套权威。
- 历史SQL用ROW_NUMBER按changed_at/to_version选截止前版本，再对snapshot_json.metadata过滤；不使用当前active限制历史。事件时间用精度区间重叠，报告期为集合任一相交；列表同字段OR、字段间AND；soft不进入WHERE，无Top-K截断。
- 当前SQL使用已审阅B-tree投影；所有值绑定参数，字段名与JSON路径只来自程序白名单。查询之前完成权威校验是轻量MVP正确性选择，非大规模性能承诺。
- 解析支持明确业务参数、受控中文字段表达、日期/报告期/ID和有限同义词；不把普通话题词强制当硬条件。无法确定的复杂语义保持query_text，模型补充接口后续接入，不默认调用或模拟LLM。
- Provider/IndexManager仅R2才使用，必须在上述串行边界内读取，不绕过Storage直接操作索引。

## 执行与验收

- [x] 安全快进develop/feature/retrieval至cc12ab9，工作区干净，main/stash保持原样；基线240通过、1真实Qwen跳过。
- [x] R1先失败测试，再实现查询构建和真实SQLite/文件筛选，覆盖权限、冲突、soft、业务与系统时间、历史及异常。
- [x] 完整typecheck/test/build/diff；独立代码复核；更新README/AGENTS/public-contracts实际状态。265通过、1真实Qwen跳过。
- [ ] 提交推送feature/retrieval，新PR→develop，确认CI后暂停等待独立审阅。

约束：不改REQUIREMENTS.md、src/domain、main、001–008和Storage stash；不改已通过Writer/索引架构；无新依赖。真实Qwen/LLM/BGE/T01–T21验收不属于R1通过声明。

R1独立复核发现的未来Memory创建时间边界已以失败回归复现并修正；只跳过历史getMemory的明确NO_MATCH异常，其他错误传播。R1共25项测试通过。
