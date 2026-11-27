# Storage 实施方案：V2.1 参考对齐

日期：2026-11-26。状态：维护者已确认方案 A；阶段 1–4 基础组件、来源端口及 Writer/getMemory 已实现；阶段5六个Storage端口、当前版本FTS/Embedding同步与安全重建已实现，真实模型服务尚待目标环境实测。

## 依据与优先级

- REQUIREMENTS.md 原文、已合并 develop 的 1.3.0 公共契约与 D01–D13 冻结决议为当前执行基线。
- 同事原稿归档为 `docs/references/存储架构_V2.1.md`，保持字节不变。它是参考设计，文内“删除/不再设置”等措辞不直接授权改写冻结契约。
- 归档时原文件与副本 SHA-256 均为 `6EF2EF5608C1CBFA9489E82DD0E2EB3F3B01B67F6DCDDA101D8046CA324D8A41`；本次未执行架构中的 SQL 或业务指令。
- 本方案不修改上述原文、不恢复或覆盖 Storage stash。新实现从冻结基线开发；旧稿只能另经授权评估复用。

## 实现目标及边界

提供 MemoryStorage 六个端口的真实存储实现，使同事能够用正式 Candidate/Proposal 及测试夹具独立联调。Storage 是正式 Memory 唯一写入口，执行校验和持久化，不作 Extraction 或 Update 的语义决策；正式状态须按可信规则校验，不能直接展开模型建议。

保留文件系统 + SQLite + FTS5 + SQLite 向量 BLOB，Company 隔离，User 返回 UNSUPPORTED_SUBJECT。不增加 Risk、原子事实、候选队列或完整工单表。前端继续明确虚构案例，待存储闭环验收后接入真实本地数据。

## 已纳入的 V2.1 设计

1. 文件布局：`data/memory.db`，`companies/{company_id}/documents/{originals,parsed}/`、`contexts/{context_id}.md`、`memories/{memory_id}.md`、派生 `profile.md`；User 仅预留边界。
2. 六张业务表：companies、documents、document_chunks、contexts、memories、memory_events；两张向量表和两套 FTS5。迁移版本记录、写入恢复/幂等日志属于工程控制结构，具体最小落地方案在实现前明确，不能被“六张业务表”限制而省略恢复能力。
3. Memory Markdown 是当前正文和元数据权威；memories 不重复保存完整正文，事件保留完整 after 快照。FTS 内容仅为派生文本；页面和 Agent 根据 ID 读取原文，不展示分词 snippet 冒充证据。
4. Documents 报告期与披露时间独立；Memory 使用 report_periods，多期一个主题，不按每年机械拆分。work_time 保留于权威 Frontmatter 和快照，SQLite 是否单独投影按实际查询需求决定。
5. 来源累计列表与本次 evidence_refs 分开；文档 Chunk 和 Context message 有稳定 ID。引用存在性、同公司与授权必须实际查询，不能只通过 Zod 即写入。
6. 向量采用 float32 BLOB、模型/维度/input_hash；仅保存当前向量。状态变化但向量输入未变时复用向量；历史必须读取目标版本正文，不能拿当前向量召回冒充历史检索。
7. 首批四类索引：企业/生命周期/类别/主题复合索引、有效 risk 部分索引、memory_id/changed_at 历史索引、企业/file_sha256 文件查重索引。文件哈希索引不额外强制 UNIQUE；API 同 operation_id 幂等仍强制执行。用 EXPLAIN QUERY PLAN 及代表查询验证，不能先宣称性能达标。
8. 中文 FTS 分词器通过适配边界接入，记录构建版本；具体依赖及检索效果需验证。无新依赖在本次安装。

## 冲突矩阵及推荐处理

推荐 A：以冻结 1.3.0 为对外边界，吸收兼容实现细节，以下差异不直接覆盖基线。B：整体采用 V2.1 的业务差异，需要双方新决议、契约新版本、调用方和测试同步，不能继续标成原 1.3.0。推荐 A，能让双方按已审核接口继续并行开发。

| 编号 | V2.1 原文 | 冻结基线/影响 | A 的建议 |
|---|---|---|---|
| S01 | 普通事项 `tracking_item`，用 tracking_kind 映射 | 当前 `regulatory_issue`；会改变类别/类型联合校验和调用方 | 保留 regulatory_issue，不接受 tracking_item 直接写入 |
| S02 | 删除 tracking_status=unknown，统一 null | D01 明确七值，null 与 unknown 含义不同 | 保留七值；来源没有状态仍为 null，不自动造 unknown |
| S03 | 三种持久化 action；FLAG_DISPUTE 映射 UPDATE/flag_dispute，ADD/INVALIDATE subtype=null | D08/Event 要求四种正式 action，非空 subtype，new/conflict/invalid 严格配对 | 持久化保留冻结 action/subtype，避免内部外部双重权威 |
| S04 | 删除 operation_id，理由是不做批量合并 | D13 用于单操作幂等，不依赖批量功能；Event 还含 company_id/actor identity | 保留 operation_id、操作者身份和公司隔离；实现原回执重放 |
| S05 | 双向关联在 SQLite 同事务更新，不升版本/Event | 当前 related IDs 属权威 Frontmatter/不可变快照；只改 DB 会漂移，只改文件会同版本内容变化 | 首版只持久化提案明确列出的关联 ID，校验存在/公司/权限/自引用，不自动回写对端。新增自动双向维护须另定多文件恢复、对端版本和并发语义 |
| S06 | Frontmatter 嵌套 time_info，来源键 source_type，body_markdown，无毫秒 UTC 示例 | 公共 Metadata 时间平铺、SourceRef.type、body，UTC 毫秒 | 权威 Frontmatter 采用 Metadata 形状，正文保持原始 body；公开 SourceRef 使用 type，时间固定毫秒。原稿例子不直接作为合法 fixture |
| S07 | Extraction 五类固定 null/数组结构，候选顶层 tracking_status/time_info | 已冻结 Candidate[]、status_suggestions；正式四模块归属不同 | 可作同事内部模型输出草案；必须在 Extraction 内转换/校验为正式候选，Storage 不承接模型原始 JSON，不实现转换器 |
| S08 | Context session_id 可空，新增 work_item_id/work_record/other；扩充 document_type | 公开 appendContext 目前 session_id 必填、三来源类型、无 work_item_id；ingestDocument 类型字典也未含全部新增值 | 保留当前输入契约，不伪造 session_id；有真实非对话工作记录需求时集中评审接口版本扩展 |
| S09 | report_periods 按时间排序 | 冻结 Schema 只规定合法编码和去重，混合年度/季度同起点排序未定义 | 暂保留提案数组顺序；只做校验，不在持久化时静默排序改变规范 payload/正文 |

维护者已确认采用方案 A，S01–S09 按保持冻结契约处理；B 及 V2.1 冲突规则未启用。尤其 S05 的双向、无版本更新不能仅凭“结构元数据”豁免 Markdown 权威和历史一致性要求。

## 拟定工程分解与开发顺序

| 阶段 | 拟新增文件/职责 | 可验收结果 |
|---|---|---|
| 1 | src/storage/paths.ts、markdown.ts；tests/storage/paths.test.ts、markdown.test.ts | 路径限于 data 根目录；拒绝穿越、越权符号链接；安全 YAML 解析并用正式 Metadata 校验，正文与 [Sn] 映射往返保持 |
| 2 | src/storage/database.ts、migrations.ts；migrations/001_initial.sql；SQLite 实际适配验证 | 空库/重复启动/迁移失败事务；FK、JSON/CHECK、版本唯一；确认本机 SQLite 驱动和 FTS5，依赖理由单独记录 |
| 3 | src/storage/documents.ts、contexts.ts、sources.ts | ingestDocument/appendContext/resolveSources，稳定来源及原件/解析状态；请求先主体识别、可信授权，再完整校验；原件不可用不伪装成功 |
| 4 | src/storage/writer.ts、recovery.ts、history.ts | commitMemory/getMemory；五种 action、版本冲突、相同操作重放和异内容冲突、不可变快照链、故障恢复；SKIP 无版本/Event |
| 5 | src/storage/indexes.ts、embeddings.ts | 双 FTS、当前向量/input_hash、rebuildIndexes、一致性校验；已发布而索引未好返回 PARTIAL/indexes_pending，未知发布恢复原操作，不重复 ADD |
| 6 | tests/integration/storage.test.ts 与文档 | 两企业隔离、历史截止时间、旧来源、并发版本竞争、文件/DB 中途失败重启恢复、状态证据边界；真实落盘与查询计划记录 |

SQLite 已采用 Node24 内置 node:sqlite，本机已验证真实 FK/JSON/FTS5、事务迁移与代表性索引查询。文档解析器和 Embedding 采用真实 provider，未配置时明确失败/部分完成，不用测试 mock 替代运行能力。

写入协议须先做结构、来源、授权、预期版本及状态校验，持久化可恢复的操作意图，安全临时文件/替换，与 SQLite 正式版本记录协调。正式发布定义沿用 D13；索引允许恢复，不允许权威文件/版本未知却返回成功。单机写入并发策略、崩溃点和恢复日志具体结构需在阶段 4 详细计划中锁定。

启动先处理待提交日志并核验正式版本/文件哈希，再开放读取；发布状态不能确定的记忆必须隔离，不能先提供当前读取再后台补偿。历史缺失返回 MISSING_SNAPSHOT/INCONSISTENT_STORAGE，不拿当前版本代替。

Snapshot.content_hash 是对应正式 Markdown 原始 UTF-8 字节的 SHA-256，不是 body 或 snapshot JSON 的摘要。D13 payload 摘要用于操作幂等，独立于文件哈希；两者用途与输入不能混用。阶段 1 固定序列化与字节保真，阶段 4 用同一规则生成和恢复快照。

## 本次交付与下一步

已实现安全 Markdown/路径基础、node:sqlite 初始化与版本化迁移、yaml 依赖及 SourceStorage 三个真实来源端口；Storage stash 保持原样。

方案经独立可实施性检查，补充了启动恢复读取门禁与原始文件哈希边界；来源端口实际落盘、SQLite 与来源写入恢复已有回归测试；正式Memory Writer/恢复已在阶段4实现，索引同步已在阶段5实现。

确认记录：2026-11-26（Asia/Shanghai），项目维护者本会话原话“确认方案A”。实施计划见 docs/superpowers/plans/2026-11-26-storage-foundations.md。阶段 3 已实现，PR #2 已复审合并；维护者已授权阶段4，并确认可信状态确认器。公共契约未改变。

阶段3实际状态：SourceStorage 三端口、002_source_operations 工程日志、UTF-8真实解析、Context追加/历史时点与哈希回溯已实现。Provider/完整多进程锁未实现。计划及限制见 docs/superpowers/plans/2026-11-26-storage-sources.md；PR #2 已合并，现已进入阶段4；下一次推送仍需维护者确认。


## PR #2 限定整改

文档去重按 company_id+原件SHA复用 ID/全部 Chunk；不同操作仍独立记回执，同 bytes 不同 filename 保留首个登记；业务元数据冲突拒绝，解析状态/来源可用时间不静默更新。旧库多份同 hash 来源不自动合并。跨公司独立。

大小写路径采用全平台冲突拒绝（不转换业务 ID），写入前校验目标规范路径和对象归属，无属主文件拒绝覆盖。回执重放/去重均验证已发布来源，当前 Context 内核对原消息，不覆盖后续追加。

迁移003新增 chunk_hash/分块manifest，原件重解析、原操作回执、ID/序号/content/hash 相互验证后才补齐旧数据；001/002 不变，无法证明的旧库状态隔离报错。详见 README 审阅整改规则。本轮未引入正式 Writer/FTS/Embedding 功能。

后续阶段4/5必须建立 Markdown 全文件哈希权威与 FTS/Embedding 的已发布版本绑定，检查 memory_id/version/hash 及模型/分词版本；失配降级/重建，历史回溯不得以当前索引冒充旧版。数据库结构在该阶段以新迁移确定。


## 阶段4实际状态

SourceStorage通过共享授权/串行入口委托MemoryPersistence实现commitMemory/getMemory。支持完整事件链、快照/当前文件/SQL一致性、五种操作、幂等回执及恢复读取门禁；PR #3整改后先记录未发布意图，最终确认才写正式事件。迁移004新增content_hash/work_time和memory_operations，不改冻结domain或001–003。所有已发布版本因索引未实现返回PARTIAL/indexes_pending。

确认记录：维护者本会话选择“采用可信状态确认器（推荐）”。默认ADD unverified；有建议需可信宿主明确确认，独立risk新增/重分类同样需准入批准，不能绕过Update或采信模型。未来阶段5执行索引版本绑定/同步及rebuildIndexes。


## PR #3 限定整改当前状态

状态继承按维度显式再确认；跨版来源只允许旧前缀+追加，争议保留双方来源。已采用维护者批准的待发布区/同步最终发布临界区，新迁移005不改旧迁移与冻结domain；prepared_at不参与正式历史，changed_at/updated_at/hash在最终确认统一产生。中断只重定时未发布候选；旧published历史不可改写。旧未发布记录隔离，旧as_of时间不可信时明确拒绝。实现与精度/恢复限制见PR3-publication-proposal.md。

## 阶段5索引实际状态

SourceStorage 已实现全部六个端口。MemoryPersistence 继续只负责正式发布及原始 PARTIAL 回执；SourceStorage 在发布完成后调用 IndexManager，仅当当前版本 FTS 和 Embedding 都验证就绪时派生对外 OK/recovery=none。故障保留 published/indexes_pending，同 operation 重放只验证并补索引，不改原日志、事件、版本或历史时间。旧版本重放不能借用当前新版本索引。

IndexManager 通过 SourceStorage 注入的权威读取回调获取已验证当前 Memory snapshot 和 Document/Chunk；另核对 SQL 当前投影。Memory 绑定 version/content_hash/input_hash/recipe，Chunk 绑定 document/chunk/index/hash/input/recipe，向量还绑定模型 revision/runtime/dim。只有完全匹配的 BLOB 可读；相同输入可复用并重绑当前版本，模型、词典或正文变化必须重新生成。历史快照不提供当前索引读取。

中文 FTS 使用 NFKC、实际 ICU Intl.Segmenter、静态领域词典及企业名称/别名，索引与查询共用确定性分词。真实 MATCH/BM25 只证明技术可行，不实现 Retrieval 排序。scope=fts 可在无模型时独立成功；scope=all 部分可用为 PARTIAL，embeddings 全不可用为 ERROR/MODEL_UNAVAILABLE。

共享 FTS 在对象修复前执行 integrity-check；真实磁盘损坏时拒绝按企业隐式重建共享结构。权威文件、原件/Chunk manifest、当前版本或归属不一致均拒绝索引，不反向覆盖正文。未知归属派生行只 warning 并排除。网络在 SQL 事务外执行，完成后重新读取完整权威对象再进入短事务；故障测试覆盖 FTS schema、向量事务、重开恢复、可控时钟和损坏来源保留。

迁移007保留旧无绑定表为 legacy 并新建完整绑定结构，001–006及公共domain未改。Qwen HTTP Provider 只接受显式本机/私网端点和不可变revision，真实服务未配置时 live 测试明确跳过，不以ControlledProvider或HTTP夹具冒充模型验收。详细设计见 docs/superpowers/specs/2026-11-26-storage-indexes-design.md，实施计划见 docs/superpowers/plans/2026-11-26-storage-indexes.md。
