# R2实施计划

基线d4562c4；维护者授权计划后直接实施。基线316通过、1真实Qwen未配置跳过；main/stash不变。

## 设计与验收

1. 内部SourceStorage.recallCurrentCandidates沿用R1输入、invoke/read授权/恢复/串行门禁；门禁内调用selectRetrievalMetadata，然后索引验证、查询编码、双路排名和融合，全程不释放锁。不实现两个正式Retrieval端口，不新增公共domain契约。
2. IndexManager只新增只读FTS排名适配器：复用readCurrentFts、企业字典和safeMatch，先验证候选身份，再以有效rowid白名单参数化MATCH/BM25。所有合法候选检查完成再Top-K；BM25真实分数升序，稳定ID/version平局。无重建或向量写入。
3. 向量从readBoundEmbedding读取，使用现有完整input/content/version/model/digest检查。只对查询调用既有Provider和qwenQueryText，L2归一化后Exact Search；不重新编码Memory。固定英文instruction与query_recipe配套；记录可信Provider描述符，不接受请求配置替换模型。缺配置/故障标MODEL_UNAVAILABLE。
4. 纯算法模块计算内积、RRF(k默认60，宿主配置可覆盖)。身份(memory_id,version)，分支独立排名，单路未召回贡献0；各分支Top-K后RRF。精确conditional memory_ids在合法候选内单独保留，不被Top-K挤掉；软主题只做RRF同分辅助，不改变权限/明确条件。
5. 内部结果使用类型化封套：hits（snapshot、真实通道scores、RRF、exact标记）及candidate_count/分支state/missing IDs/原因。空候选OK仅内部完成筛选；不是正式NO_MATCH，不授权ADD。单路可用/部分索引有效则PARTIAL保留真实结果；两路全不可用且无精确命中ERROR；有精确权威命中时允许PARTIAL而不伪造通道分数。两路完整且零命中才可解释内部完整无命中，R4负责公共结果映射。
6. 历史as_of/read_scope=history在R2拒绝索引召回（ERROR/SOURCE_UNAVAILABLE），即使历史目标恰好仍为current也不借用当前索引；R3实现独立历史策略。权威读取异常直接ERROR，不伪装无匹配；索引失配只影响对应通道。空文本查询不能伪造向量/关键词排名，保留合法精确ID并标诊断，其余由R4路由。

## 实施步骤

- [x] 排名算法失败测试→内积、RRF、去重、稳定排序、参数校验。
- [x] FTS适配失败测试→真实BM25、同一词典、安全MATCH、损坏/过期/跨公司排除。
- [x] 内部门禁编排与真实文件/SQLite测试→先过滤后Top-K、两路共享范围、ID保留、合法向量篡改、旧版本/模型/维度失配、Provider/FTS/两路故障、并发Writer、历史拒绝、正文/历史不变。
- [ ] 全量typecheck/test/build/diff，独立复核，文档实际状态，提交推送feature/retrieval并新PR→develop，CI后暂停待审。

无新依赖/迁移。不改R1解析/SQL、冻结domain/需求、001–008、Writer发布、main或stash；IndexManager仅扩展现有只读验证能力。Reranker不部署，本轮不接通BGE/LLM，不把测试Provider或HTTP夹具作为真实模型验收。

实际全量验证355通过、1真实Qwen未配置跳过，typecheck/build/diff通过；独立复核无剩余阻断。新增权威IO期间消失的失败回归，R2内部将其报ERROR/INCONSISTENT_STORAGE，不传播成NO_MATCH。
