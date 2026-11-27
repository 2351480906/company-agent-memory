# Storage 阶段5：索引管理与重建设计

日期：2026-11-26。基线：develop `4eae710dc5918898f8fe10e62c84dd2a15ec77ae`。状态：维护者已确认选定方案并授权实施；六个 Storage 端口、索引绑定/同步及恢复已实现，真实 Qwen 服务尚待目标环境实测。

## 目标与授权

补齐第六个 Storage 端口 rebuildIndexes、Document Chunk/正式 Memory 的 FTS 与向量、正式发布后的索引同步和恢复。索引始终为派生物，不更改 Markdown、版本、发布时间或历史快照。遵守冻结1.3.0、D01–D13和已通过的PR #3；不重新设计Writer发布协议，不实现Retrieval决策/Extraction/Update。

维护者已选择本机/内网HTTP Embedding Provider，未部署时明确MODEL_UNAVAILABLE。此选择不授权向公共云发送正文。不得自动下载模型或启动额外推理服务。服务地址、凭据、权重不提交。

## 方案比较

1. **选定：独立HTTP适配器 + 当前版本派生索引 + 原Storage串行入口**。兼容已有“当前向量”设计，新增依赖最少，发布后索引可失败及重试，不改变正式发布线性化点。
2. TypeScript进程内加载推理运行时：需额外模型格式、权重和设备适配，不符合本次选择。
3. 全历史索引常驻/后台队列服务：超出现有阶段5范围。历史继续由真实目标快照及未来Retrieval降级，不用当前索引冒充历史。

## 一致性边界及生命周期

沿用SourceStorage单宿主独占root、请求串行和先恢复后读取门禁。先完成原source/memory恢复，再处理派生索引；索引故障不能阻止读取已验证正式正文，更不能被解释成未发布。

逻辑状态为missing/stale → prepared → ready，失败为pending，不在domain增加新业务状态。ready是实时验证结果，不是单凭持久化布尔值。版本/hash、编码模板、模型、词法版本或实际索引内容任何不匹配都不能复用。

- ingestDocument解析/文件恢复完成后，同一写请求入口同步本次Document的FTS和Embedding。模型不可用仍保留已保存来源及真实解析回执；该端口冻结OK仅表示解析完成，不表示索引全部成功。不改写其冻结封套为completed+PARTIAL。
- commitMemory先调用原Writer完成正式发布，再在外层适配器同步该版本索引；FTS/向量均验证成功才返回OK/recovery=none，否则返回PARTIAL/publication=published/recovery=indexes_pending，不触发新ADD。
- SKIP原样返回，不做正式事件或无关模型调用。
- 原幂等payload、操作ID和Writer回执日志保持不变；对外完成状态根据已验证索引派生。PARTIAL重放可变为OK/replayed；新版本发布后，旧操作回放仍返回原ID/version，若旧版本没有对应索引则保持PARTIAL，绝不用当前索引替代。不为旧操作生成当前版本之外的历史向量。
- 启动不强制调用模型，不自动联网；授权后的commit重放和rebuildIndexes负责可恢复同步。重建在scope和企业边界内扫描验证当前正式对象，进程中断后重跑即可，不引入后台作业系统。

## 索引身份绑定

Memory绑定 `(company_id,memory_id,version,content_hash,input_hash,recipe_version)`。content_hash为正式Markdown完整字节SHA256；input_hash为规范编码输入及模板标识的SHA256。Embedding再绑定固定模型家族、实际修订版、推理配置标识及实际维度。FTS再绑定tokenizer版本和企业词典hash。

Chunk绑定 `(company_id,document_id,chunk_id,chunk_index,chunk_hash,input_hash,recipe_version)`，验证已有原件、解析产物、原回执及chunk manifest；不得仅信SQL中的content。加入page/section用于定位不改变chunk身份。

Memory输入为title + 中文topic label + body，41个label按需求字典单独映射，不修改domain。Chunk输入为原Chunk文本。ID、路径、版本不编码进模型文本；输入不变且模型/维度/模板一致才允许复用向量，但必须重新验证并明确绑定新版本和content_hash。

只保存当前Memory索引（含invalidated，是否参与当前召回由后续Retrieval决定）。新旧版本绝不共用没有版本标记的行。服务提供受身份元组校验的内部索引读取/完整性函数，未来Retrieval复用；不得开放无版本校验的搜索端口。历史版本请求遇到当前索引不匹配，明确不可用。

## 增量迁移007（实施时落实）

不改001–006的SQL与校验和，不改业务表/历史快照。

- memory_embeddings追加memory_version/content_hash/recipe_version等绑定列；旧行无新绑定为不可用，不自动给旧向量补身份。
- document_chunk_embeddings追加chunk_hash/recipe_version等绑定列，模型标识中包含实际修订版和编码配置。维度/模型/input_hash已有字段继续使用。
- 现有FTS无版本/hash列，迁移保留为legacy派生表，新建有显式身份/hash/tokenizer字段的memory_fts/document_fts；新服务只使用新表，旧表不被当成有效索引。检查迁移在真实SQLite上rename虚拟表及其影子表的行为。替代方案仅在实际不兼容时采用新的v2表名，不改已执行迁移。
- 索引写入按同企业/对象逻辑键事务删除旧行再插入新行，FTS及绑定一起提交，失败回滚。向量BLOB及绑定一起提交。孤立/重复派生行仅在归属明确后清理；无法证明归属者报告warning并排除。

## Provider边界

新增src/providers/embedding.ts与qwen-http.ts，使用Node内置fetch，不引入推理SDK。

可信宿主注入Provider；配置必须明确Qwen/Qwen3-Embedding-0.6B、不可变模型revision、推理配置标识、维度及私有端点。HTTP端点可使用部署别名，但实际模型来源由部署配置核验，不声称/v1/embeddings普通响应能密码学证明权重修订版。

首次实际使用做固定非敏感文本探测；校验响应model、index、向量数量、有限数字、实际维度与非零norm。文件输入不加query指令，query模板版本预留并纳入recipe，未来Retrieval使用同一描述符。响应按index归位，拒绝重复/缺项/错误模型/超时/畸形JSON。禁止重定向，超时有界，不记录正文、密钥或原始响应。探测失败不缓存成功状态。

每条向量执行L2归一化，转float32 little-endian；落盘后校验长度、数值和近似单位范数。输入不变可复用的旧向量也经过同样检查。零向量/NaN/Infinity/截断BLOB不能被标为ready。网络调用不置于SQL事务或Writer最终发布临界区内。

没有Provider配置、服务不可达或探测失败：MODEL_UNAVAILABLE；Memory已发布则PARTIAL；仅embeddings且全不可用的重建ERROR。禁止默认hash向量、随机向量或test provider进入正式配置。

## 中文FTS策略

采用Node Intl.Segmenter(zh-CN,word)作为基础切分，辅以项目产品/行业词典和可信companies.name/aliases的最长词匹配。统一NFKC、小写、明确词法版本。词典版本/hash、ICU版本及预处理模板都参与FTS身份，变化即过期。

本机Node24.22.3/ICU78.3探测已显示基础分词会拆开“机器人”和“主营”；因此不能仅把unicode61或Intl.Segmenter称为已验证企业中文分词。词典补充后用真实SQLite验证企业名、机器人、新能源汽车、监管问询、混合英文数字、标点和安全查询表达式。查询/索引共享分词函数，原始query不能直接作为MATCH语法；关键词逐项双引号转义并使用白名单连接符。只实现词法/MATCH构造工具及技术测试，不实现Retrieval召回/排序端口。BM25只验证真实SQLite计算可用，不承诺业务准确率。

## rebuildIndexes结果及权限

沿用冻结Input(scope=fts/embeddings/all)和Result(checked/rebuilt/warnings)。先Subject/User识别，再可信Auth检查rebuild_indexes能力，再完整Schema与企业检查；所有SQL参数化，只处理选定company。

checked按一个对象的一种索引计数：例如一条Memory在all下对应FTS、Embedding两个检查项；rebuilt为其中成功修复项。验证到索引确实缺失/过期也算完成检查，无法读取权威对象则不计checked。warnings只列未修复项目，不包含正文或密钥。

- 所需范围全部验证成功/空库且无遗留派生项：OK，可checked=rebuilt=0。
- 至少有一项有效可用，但有未修复项目：PARTIAL+warnings+error。
- 非空范围全部不可用或无法完成检查：ERROR，不伪造成功data。错误原因按MODEL_UNAVAILABLE/INCONSISTENT_STORAGE/INTERNAL_ERROR区分。
- scope=fts可独立OK，不代表Embedding已完成；commit必须两种都ready才OK。scope=embeddings不能修改FTS。

## 故障恢复

1. 原正式发布前故障：仍由005/006原协议恢复；索引器不参与重定时、审批和事件创建。
2. 正式发布后索引前中断：正式snapshot/Markdown可读，索引绑定失配即不可用；原操作重放或重建修复。
3. FTS完成、模型失败：保留有效FTS，Memory回执PARTIAL。重试不重复FTS行，不重复正式事件。
4. Embedding生成成功、SQL事务失败：不提交半条向量/新绑定，下次重新生成或复用已提交且验证通过的向量；模型调用可能重复，正式事件不会重复。
5. 模型在调用期间配置变化/来源版本变化：发布索引前重新比对对象身份和Provider不可变描述符；不将结果绑定至另一版本。
6. 已发布文件/快照损坏：拒绝索引，不能从索引反向覆盖正文；保留旧历史，不降低完整性门槛。

## 实施顺序与验收

1. Provider/编码/词法和007迁移，先写失败测试再实现；验证旧库迁移及旧无绑定索引不可用。
2. 索引管理器，真实SQLite与文件验证FTS/向量绑定、失配拒绝、公司隔离、重复重建及输入不变复用。
3. 第六端口及发布后同步适配，覆盖PARTIAL→OK、SKIP、旧操作重放、断点恢复，不更改正式发布协议。
4. 故障/历史回归和文档，执行typecheck/test/build/git diff --check，独立代码审阅后在feature/storage提交推送，创建新的PR→develop，不自行合并。

自动测试中的可控Provider/HTTP响应仅用于测试，不作为真实模型验收。若真实服务尚未配置，真实Qwen联调明确记为未执行；FTS/SQLite及错误状态仍真实执行，不把整体Storage模型能力标成已验收。提供显式环境启用的真实Provider烟测入口，未配置时跳过并记录原因。

## 已执行检查与未执行工作

- develop与feature/storage仅fast-forward至4eae710；main和Storage stash不变。
- pnpm test基线11文件162项通过；尚未新增业务代码、迁移或依赖。
- 设计经独立可实施性复核，无需新增维护者业务决策；确认ingest解析状态与索引状态分离、回执派生及当前版本限制兼容冻结契约。
- 实施结束才记录新增测试及CI，本文不是测试通过报告。

参考：REQUIREMENTS.md §5.4/5.7/7.4/7.6，冻结D09/D13。
模型官方说明：https://huggingface.co/Qwen/Qwen3-Embedding-0.6B （文档编码无query指令，查询有instruction，维度以部署与实际验证为准）。
SQLite官方FTS5：https://www.sqlite.org/fts5.html （unicode61、MATCH、BM25及integrity-check）。
