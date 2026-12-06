# 上市企业 Agent 长期记忆系统

面向上市企业研究的长期记忆 MVP。采用六类业务框架：企业基础画像、经营与财务特征、重大事件、持续跟踪事项、历史审查与工作记录、企业综合观察。前五类通过 Markdown 保存正式记忆，以 SQLite 管理元数据、历史快照和可重建索引；综合观察按需生成，不写入正式记忆。

## 需求基线

项目需求以 [`REQUIREMENTS.md`](./REQUIREMENTS.md) V1.3 为准（2026-11-26 同步）。V1.2 原文保存在 [`docs/requirements/REQUIREMENTS_V1.2.md`](./docs/requirements/REQUIREMENTS_V1.2.md)。当前仅实现 Company；User 只预留类型和目录。当前开发分工：`storage` 与 `retrieval` 由项目负责人实现，`extraction` 与 `update` 由协作者实现。

## 开发状态

当前提供已冻结 V1.3 公共契约 `1.3.0`：TypeScript/Zod 类型、13 个接口声明、契约测试和演示组件回归测试。CandidateMemory 已移除 claims，类别/类型/主题联合校验，结果明确区分失败、无匹配、版本冲突和幂等回执。Storage 六个端口、Retrieval 三个端口，以及 Extraction、Update 各一个正式端口已实现。前端保留演示模式，并提供连接本机真实后端的只读研究页面。

D01–D13 已按最终技术复审和维护者授权冻结；默认 formalPolicy 启用五类 41 主题、七个跟踪状态、四个风险状态及独立 risk。详见 [`docs/architecture/V1.3-contract-decisions.md`](./docs/architecture/V1.3-contract-decisions.md)。Storage 草稿 `storage-wip-before-demo-ui` stash 本次未恢复或修改，后续适配需另行检查。测试 mock 不能进入正式业务运行路径。

变更、待确认事项与适配顺序见 [`docs/requirements/V1.3-sync.md`](./docs/requirements/V1.3-sync.md)。V1.3 改为连续场景 Demo 和功能核验，不要求独立量化 Benchmark；页面展示目标继续保留。

## 环境

- Node.js 24（当前检查环境：v24.22.3）
- pnpm 11（当前检查环境：v11.25.0）
- TypeScript

安装依赖并运行基础检查：

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

`pnpm-workspace.yaml` 为当前单包项目固定 hoisted 安装布局，以避免本机 pnpm 默认链接布局与已安装依赖不一致，便于 Windows 和 CI 使用相同命令。新增 `@testing-library/react`、`@testing-library/user-event`、`jsdom` 为开发依赖：挂载真实 React 组件并验证过滤、历史和导出交互，不用于正式模块。

SQLite 使用 Node 24 内置 `node:sqlite`，中文索引使用运行时 `Intl.Segmenter` 配合确定性领域/企业词典；Embedding 通过 provider 边界接入，已提供本机/内网 Qwen3-Embedding-0.6B HTTP 适配器。LLM 与可选 reranker 尚未接入，真实 Qwen 服务需在目标环境另行实测。

## 前端演示

安装依赖后，在本机 PowerShell 的项目目录运行，保持窗口运行：

```powershell
node .\node_modules\vite\bin\vite.js --host 127.0.0.1 --port 5173 --strictPort
```

访问 <http://127.0.0.1:5173/>。页面使用明确标记的虚构案例，当前检索为前端交互演示。

四个页面覆盖企业画像、记忆检索、更新对比和来源档案。支持主题/核验条件筛选、历史正文切换、证据锚点回溯、Markdown 画像导出和本地文本预览。完整讲解步骤见 [`docs/demo-walkthrough.md`](./docs/demo-walkthrough.md)。

检索页的快捷问题保留已有主题和核验过滤；画像页快捷入口明确发起全局搜索并清除旧过滤。组件测试已验证 Markdown 文件名/实际内容、旧版本正文/证据及来源高亮定位；本次未用原生浏览器验证下载落盘或正式存储模块。

Codex 沙箱中的服务可能已监听端口但无法被 Windows 浏览器访问。此时应在本机 PowerShell 启动，或由 Codex 在经批准的主机环境中启动服务。端口占用时先检查对应进程，不关闭未知进程。

### 本机 Agent 联调

仅在本机联调模式下，Vite 将 `/api` 代理到 loopback Agent HTTP 服务。准备一个仓库外的可信 JSON 配置，并设置 `COMPANY_AGENT_HOST_CONFIG` 为其绝对路径：

```json
{
  "root": "C:/CompanyAgentMemoryData",
  "auth": {
    "principal_id": "local-operator",
    "actor_type": "human",
    "authorized_company_ids": ["cmp_example"],
    "capabilities": ["read"]
  },
  "managed_companies": [
    { "company_id": "cmp_example", "company_name": "本机测试企业", "aliases": [] }
  ]
}
```

配置中的公司必须同时出现在可信 `AuthContext` 授权列表中。`allow_model_outbound` 默认 `false`；需要聊天模型或云端 Embedding 时，可信操作员必须在配置中显式开启，并按现有 Provider 要求配置凭据。关闭时请求不会建立聊天/Embedding Provider。

在 PowerShell 运行 `pnpm workbench:dev`，服务只绑定 `127.0.0.1`，Vite 固定使用 `127.0.0.1:5173`，Agent API 使用 `127.0.0.1:4318`。本机页面会话令牌在进程内生成、只存于浏览器内存，重启后失效。不要把真实企业资料放入未获许可的云端模型请求。

### JSON 展示与 DeepSeek 实时问答

需要保留本地 JSON 展示并启用真实 Agent 问答时，将 `scripts/start-workbench.ps1.example` 复制到 `.local-sim-data/start-workbench.ps1`，只在复制件中填写 `DEEPSEEK_API_KEY`，再运行该 PowerShell 脚本。脚本使用本机可信宿主配置中的 Storage root、AuthContext 和企业授权，启用模型外发门禁，并在退出后删除它生成的临时配置文件；API Key 仅注入 Agent 宿主，不传给 Vite 或浏览器。没有预设配置路径时，脚本会询问可信配置 JSON 文件的绝对路径（不是 Storage 文件夹）。

该脚本默认加载 `.local-sim-data/all_four_companies_viewmodel.json`，页面和记忆面板继续使用这份演示数据；聊天则通过本机 AgentRuntime 检索可信记忆库，再调用 DeepSeek，演示 JSON 不会发送给模型。可见企业 ID 必须存在于可信宿主授权目录中，否则聊天会返回未授权错误。前端默认监听 `127.0.0.1:5175`，Agent API 默认监听 `127.0.0.1:4325`，可通过 `WORKBENCH_WEB_PORT` 与 `WORKBENCH_API_PORT` 修改。默认启动不会请求模型；只有发送问题后才会产生 API 调用和费用。

本机联调模式连接可信后端的企业目录、Profile、Synthesis（派生分析）、Memory 版本与演进事件、来源目录及证据解析，并保留历史截止时点。页面只读：不写入研究记录或正式 Memory，不提供人工修订/核验、附件上传或 PDF 代理。对话仅在页面内临时保存，不会自动沉淀记忆。综合观察不会随页面加载自动调用模型；用户点击“按需生成综合观察”后会先看到外发与授权提示，再通过可信宿主的既有模型门禁请求。外发技术门禁不替代组织数据政策授权。演示模式仍使用明确标记的虚构案例。

## 目录

参阅 [`AGENTS.md`](./AGENTS.md) 中的模块归属和工程规则，以及 [`docs/architecture/public-contracts.md`](./docs/architecture/public-contracts.md) 中的公共契约。

### PR #1 第二轮契约整改（历史记录，冻结前）

过滤条件与来源一一对应，明确条件不可软化；端口完成状态与结果联合校验，Retrieval NO_MATCH 保留诊断。Candidate/Update 状态建议携带 origin、理由与父级来源子集证据；[Sn] 映射到版本内有序 source_refs。SKIP 可无版本重放；commit PARTIAL 仅代表正式发布后索引待恢复，发布未知不能重发 ADD。D01–D13 全部 pending，未启用正式策略，未修改 contractVersion 为 1.3.0。

2026-11-26 本地实际执行：pnpm typecheck、pnpm test（5 文件、66 项）、pnpm build 均成功；其中 59 项 Schema、3 项演示检索、4 项 React/jsdom 交互。没有新增依赖。测试不覆盖真实鉴权、存储恢复、模型、数据库迁移或 T01–T21。

### 1.3.0 冻结

正式版本与全部默认导出已统一使用 formalPolicy；pendingPolicy 仅显式保留。Read 资料兜底走独立 Agent/resolveSources 路径，不冒充旧 Memory。确认引用及冻结范围见决议文档。冻结不实现四个正式模块，不变更需求原文、main 或 Storage stash；PR #1 仍待维护者决定合并。

冻结验证（2026-11-26）：pnpm install --frozen-lockfile、pnpm typecheck、pnpm test（6 文件、86 项）、pnpm build 均成功；其中新增 20 项正式策略默认入口测试，另有全 41 主题类别映射测试。此结果不是正式模块集成或 T01–T21 验收。

### Storage 阶段 1–2（方案 A）

已实现内部安全 Markdown/YAML 编解码、确定性 Memory 路径与符号链接边界检查、SQLite 初始化和事务迁移。运行时采用 Node 24 内置 node:sqlite（本机 24.22.3 / SQLite 3.54.1 已验证 FK、JSON 和 FTS5）；新增 yaml 2 直接依赖用于 core schema、重复键/标签/别名限制与序列化，避免使用 gray-matter 默认引擎处理权威元数据。

数据库包括六张业务表、两张当前向量表、双 FTS5 及 schema_migrations 工程表。迁移默认读取仓库 migrations 目录；打包部署需连同该目录分发。按版本记录 SQL 校验和，换行统一为 LF，已执行迁移不可修改。未知旧库/未知版本拒绝自动接管，需要备份及单独迁移方案。

基础 API 位于 src/storage。阶段1–2时尚无正式Writer；当前已有来源、Memory发布恢复、权限检查及自动索引同步。临时数据库直接 SQL 的测试只是结构与故障验证，当前Writer已执行domain和实际来源/关联查询校验。

路径检查假设 data 根目录由可信进程独占管理，拒绝已有符号链接/junction，不能防御本机恶意进程并发替换路径；后续 Writer 必须结合锁与原子写入，不能把本组件单独视为完整安全落盘协议。

方案与采纳差异见 [Storage 实施方案](./docs/architecture/storage-implementation-design.md)。

本轮实际验证：pnpm install --frozen-lockfile、pnpm typecheck、pnpm test（9 文件、101 项，其中 15 项 Storage）、pnpm build 通过。独立复核未发现严重或重要问题；不表示 Writer/恢复或 T01–T21 已通过。

### Storage 来源端口（阶段 3）

SourceStorage 实现 ingestDocument、appendContext、resolveSources、commitMemory、getMemory 与 rebuildIndexes。通过 SourceStorage.open(root, db, options) 打开（db 必须来自 root/memory.db），所有请求结束后 close() 关闭，db 所有权交给服务；Company 需可信管理流程预先登记。AuthContext 由可信编排注入，不得从网页客户端直接采信。

- txt/md 严格 UTF-8 解析，按1600个 Unicode码点顺序分块；保存真实原件及完整解析文本，来源页码/章节未知为 null。其他格式保持原件并返回 PARTIAL/pending，未配置 PDF/DOCX 解析器。无模拟解析数据。
- Context 采用 YAML Frontmatter 保存完整消息/角色/来源、occurred_at 与系统 available_at，消息 ID 只追加、同 ID 异内容拒绝；不靠正文标题猜测消息边界。旧消息的回溯不因后续追加而改变。
- source_operations 为工程幂等/恢复日志，第二个版本迁移不修改001。规范摘要包含主体、操作者身份、业务输入，排除 request_id/授权列表；同操作重放原ID，不覆盖后续追加内容。成功物化后清除日志中的待写文件字节，保留操作摘要及回执。
- 文件物化异常返回 ERROR/INCONSISTENT_STORAGE；启动或后续请求先恢复日志，再开放来源读取。部分缺引用为 PARTIAL，全部不存在/时间不可用为 NO_MATCH；原件/解析文件/Context 哈希异常不能当 NO_MATCH。

运行限制：单宿主独占数据目录、同进程单实例串行请求；宿主须防止多进程同时使用同一 root。本阶段没有提供跨进程锁或完整电源故障恢复保证；Windows 文件替换使用同目录临时文件、文件 fsync 与 rename，不能宣称目录 fsync 已验证。不要在请求执行期间 close，不要通过外部 db handle 并发修改资料。PDF/DOCX provider 接入仍待后续，Memory发布/恢复及索引同步见后续章节。

验证：typecheck、110项测试（含24项 Storage，其中9项来源端口实际文件/DB测试）、build 通过；不等于端到端模型或 T01–T21 验收。初版已推送 PR #2，本轮为其限定审阅整改。

来源写入 ERROR/INCONSISTENT_STORAGE 或响应丢失时，保留原 operation_id 和原 payload，排除故障后重开恢复或提交同一请求；retryable=false 表示不能盲目重试或换 ID 再导入。历史 Context 回溯返回目标消息正文和原 message ID，relative_path 指向追加式 Context 文件，展示端需按目标消息及 available_at 渲染，不能把整份当前文件作为历史证据全文。

### PR #2 审阅整改规则

- operation_id 表示请求幂等，company_id + file_sha256 表示同公司原件去重。新操作导入相同原件，校验原件/解析文件/全部 Chunk 后，复用原 Document/Chunk 并记录新操作回执。首个登记的 filename/业务元数据/解析状态/时间保持不变；不同 filename 只是新请求属性，不改变旧登记。document_type/published_at/report_period 任一业务元数据冲突返回 INVALID_INPUT，不合并元数据，不因换扩展名重新解析 pending/failed 来源。不同公司同内容独立登记。
- 旧库若已存在同公司同哈希的多份登记，返回 ERROR/INCONSISTENT_STORAGE，需人工备份后明确修复；不自动合并 ID 或删除来源。单宿主串行边界下保留非唯一 hash 索引，未新增 UNIQUE 去强制丢弃旧数据。
- 保留原始业务 ID。所有 data-root 以下路径逐层执行 ASCII ID 对应的大小写别名冲突拒绝，Linux/Windows 同规则；Context 在 DB 中另做大小写别名拒绝。新文件不覆盖无属主目标；替换已登记 Context 前验证旧文件哈希，恢复物化前验证规范路径/企业及唯一对象归属。既有 v002 库已发生的大小写覆盖无法凭空修复，检测后隔离并人工恢复，不静默重命名/合并 ID。
- 回执返回 reused=true 前重新验证真实 Document/Chunk 或 Context/message。Context 使用当前文件核对原消息 ID、完整内容及 session/source_type，可保留后续追加消息；不重写旧快照到当前文件。文件丢失/损坏且无待恢复日志时返回 ERROR/INCONSISTENT_STORAGE，不自动创建新来源。
- 003_source_integrity.sql 新增可空 Chunk.chunk_hash 与 Document.chunk_manifest_json。逐 Chunk 校验 ID、序号、内容和哈希，对照原操作回执的 ID 顺序及真实原件的确定性解析。旧数据仅在全部验证后补齐，不能只对旧行做哈希便认定真实；缺原回执/未知解析器或不一致即报错。001/002 保持原字节和执行校验和。

信任边界：这不是数据库密码学防篡改日志。若攻击者能同时改写原件、所有哈希、manifest 和原操作回执，当前方案无法证明历史真实性；但普通文件损坏、单行内容/ID/序号修改或引用错绑会校验失败。完整电源故障及多进程写入保证仍未实现。

后续 Writer/索引要求：正式发布时确定整份 Markdown 字节哈希及已发布版本；FTS/Embedding 即便只存当前索引，也必须绑定 memory_id + 已发布 version + 输入/文件 hash，并保存 tokenizer/model 版本。检索须核验绑定，不匹配应降级/重建；历史检索从相应快照生成，不能用当前索引冒充旧版本。具体列和升级迁移留后续 Writer/索引阶段，不在本轮实现。

本轮整改验证：typecheck、124项测试（38 Storage，其中23来源端口）、build、git diff --check 成功。新增14项回归；独立复核发现的请求/回执错绑已先复现失败再修复。旧库升级测试实际从001/002数据库执行003并校验原ID/时间保持。

### Memory Writer 与历史读取（阶段4）

commitMemory/getMemory 已实现。普通ADD生成 unverified/active V1；UPDATE/FLAG_DISPUTE/INVALIDATE按预期版本CAS生成完整after快照与正式事件，SKIP只记幂等回执，无Memory/Event。来源与关联在真实库中核验企业/存在性，来源正文与hash校验沿用来源端口。部分/失败检索不能支持ADD。

SourceStorage.open(root,db,{approveStates}) 可注入可信状态确认器，类型 StateApprover 位于 src/storage/memory-store.ts。确认器接收隔离副本的提案、前快照、真实证据、可信Auth及reconfirmation_required；须明确返回请求状态及需要保留的既有结论。默认无确认器时拒绝状态建议，不静默忽略或自动提升verified/resolved。新增或重分类为独立risk另须 independent_risk_approved=true，由宿主确认身份/长期价值/来源，不采信模型自我批准。用户已在本会话确认此方案。FLAG_DISPUTE与INVALIDATE的确定动作按冻结契约执行。

迁移004提供Memory hash/work_time和操作日志；本次PR #3整改新增005待发布意图/准备时间/协议版本。新版本先持久化工程意图，审批与异步准备完成后进入同步最终发布临界区，统一确定正式时间、Markdown/hash、SQL投影和完整快照，成功提交后才开放读取。失败只恢复未发布意图，已发布历史不重写；旧004待发布数据不能自动猜测时间，明确隔离。详细协议及维护者批准记录见 [PR3-publication-proposal.md](./docs/architecture/PR3-publication-proposal.md)。所有已发布版本在索引未实现前仍为PARTIAL/indexes_pending。

getMemory支持当前、精确version或系统as_of。完整验证事件链、snapshot/事件身份、原文件字节hash及SQL投影；当前读取另验证实际Markdown文件。历史从对应快照读取，不用当前版本替代，历史缺失MISSING_SNAPSHOT；当前文件损坏INCONSISTENT_STORAGE。旧操作重放验证原事件与最新文件，不覆盖后续正式版本。

当前仍采用单可信宿主独占/进程内串行边界；跨进程锁、完整电源故障保证、真实模型实测及T01–T21未完成。getMemory不自动回溯证据正文，调用方用snapshot.source_refs走resolveSources；work_time保存在Frontmatter/快照及SQL投影。

阶段4验证：锁定依赖安装、typecheck、138项测试（11文件，52 Storage，含14 Writer）、build及diff检查通过。没有新增依赖。独立复核的重放证据边界已加失败回归并修复；独立risk重分类也需可信准入。尚未推送本阶段。

### PR #3 限定整改

四维状态独立：生命周期仅按INVALIDATE等既定动作变化；FLAG_DISPUTE仅强制核验disputed。正文、证据或业务字段实质变化时，旧verified以及非空风险/跟踪结论必须由可信确认器按维度明确再确认；没有建议字段也不能绕过。默认拒绝而非机械清空各状态。未改内容/证据（如只维护关联）的合法状态可保留；unverified/pending/disputed保守保留，不自动升级。新增risk仍须准入。该“实质变化”采用保守的结构比较，不能自动证明正文改写只是格式调整。

status_change只允许实际tracking/risk值变化，或跟踪状态相同而status_as_of严格向后形成新观察；仅核验状态或完全相同状态/时间拒绝。观察时间倒退使用纠错提案，不能假作正常进展。确认器不得夹带未请求、未要求再确认的状态变更。

跨版source_refs要求完整保留旧列表前缀，新来源追加。删除/重排暂不支持；无法用结构规则证明局部正文的标记重写安全时拒绝，不做LLM语义裁决。FLAG_DISPUTE的来源必须同时包含旧来源及本次冲突evidence_refs，历史快照不改。

重放绑定完整业务字段（含省略可选字段）、actor/action/subtype/版本/证据/原因。SKIP还须原操作确为SKIP、published=1、无待写文件且无对应正式事件，不能用伪造skipped回执掩盖ADD。恢复重新验证待发布业务字段及强制批准，不重复调用确认器。

兼容风险：旧004已发布历史保持不变，当前/精确版本可读，但旧as_of时间未经证明时明确报错；旧未发布行需人工审计。新协议遵循单宿主逻辑串行线性化，不提供文件系统+SQLite物理原子事务；时钟回拨暂停而非生成未来时间。同一毫秒事件按版本排序。该阶段尚未实现rebuildIndexes/检索；索引当前状态见下节。

本轮实际验证：typecheck、158/158项测试（11文件、72 Storage、34 Writer）、build、git diff --check 成功。首次6项失败及独立复核新增3项失败均已复现并修复。发布协议调整由维护者明确批准，未修改公共契约。整改推送后暂停复审。

### PR #3 第二轮：连续失败恢复

仅新增006 retained_candidate_hash及候选身份切换修正。记录新候选时同时保留本次核验到的实际文件hash，直到后续替换完成；成功发布后清空。ADD/UPDATE均覆盖“rename A后失败→记录B后rename前失败→重开成功”，验证旧历史、截止时间、固定操作/event/version及幂等重放；未知文件仍拒绝。001–005、冻结契约与既有通过规则不改。旧版若已丢失候选证明仍需显式审计，不能自动认定未知文件合法。

### Storage 索引管理与重建（阶段5）

SourceStorage 已实现第六端口 rebuildIndexes，并在 Memory 正式发布及 Document 完成解析后同步当前派生索引。FTS5 使用 NFKC、运行时 ICU `Intl.Segmenter`、领域/企业名称及别名词典；真实 SQLite 测试已验证中文 MATCH 与 BM25 技术可行性，但不代表检索排序质量或业务验收。安全查询入口逐 token 引用并使用 AND，不把用户输入作为原始 FTS 表达式执行。

Memory FTS/向量绑定 company、memory_id、version、content_hash、input_hash、recipe；Chunk 绑定 company、document/chunk ID、index、chunk/input hash 和 recipe。向量另绑定模型不可变 revision、runtime 和实际维度，L2 归一化后保存 Float32LE BLOB。仅索引当前版本；相同输入及完全一致的编码条件可复用向量并重绑新版本，旧版本/哈希不能读取新绑定。历史正文仍来自不可变 snapshot，本阶段没有实现 Retrieval 排序或历史向量检索。

- commitMemory 只有在当前 FTS 与向量均验证可用后才对外返回 OK/recovery=none；已发布但任一索引未完成时为 PARTIAL/indexes_pending。原 Writer 操作日志和回执不改写，同 operation 重放在故障排除后可派生为 OK/replayed，不新增事件或版本。
- 未配置模型时 FTS 可独立 OK；all 部分可用为 PARTIAL，embeddings 全不可用为 ERROR/MODEL_UNAVAILABLE。Document 的解析回执不因索引或模型故障改变。SKIP 不调用模型。
- rebuildIndexes 需要 rebuild_indexes capability，按单企业 scope=fts/embeddings/all 检查并修复。共享 FTS integrity-check 失败、权威文件/来源损坏或跨企业绑定异常时停止相应修复，不从索引覆盖正文。孤立派生行只报告并排除，不擅自清理未知归属。
- 新迁移 007 隔离旧无绑定 FTS/向量并建立完整绑定列；001–006 未修改。索引重建及稍后完成不改变 Markdown 字节、版本、正式事件、snapshot_json、发布时间或历史 as_of。

本机/私网 `Qwen/Qwen3-Embedding-0.6B` Provider 使用 Node 内置 HTTP/HTTPS 直连（agent:false），拒绝公网端点、URL 凭据及重定向。独立 DashScope Provider 仅允许 `https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings`，使用可信进程环境中的 API Key，通过可信宿主配置 `allow_model_outbound=true` 且 `embedding_provider="dashscope"` 明确启用，拒绝重定向，并校验响应模型、index、维度和非零向量。默认兼容已有宿主配置：未指定选择器且只配置 `qwen` 时走私网Provider；DashScope 环境变量不能静默覆盖私网配置，若两者冲突则必须在可信宿主配置中明确选择，无法判断时失败关闭。两者均校验并绑定模型、向量代际/revision、runtime、维度和输入 recipe；本阶段无新增依赖。通过 `SourceStorage.open(root, db, { embeddingProvider })` 注入；open 不自动联网，网络调用不置于 SQL 事务或 Writer 最终发布临界区。

真实模型烟测 `tests/providers/qwen-live.test.ts` 需要显式 `RUN_LIVE_LLM_TEST=1`。DashScope 请求使用 `QWEN_EMBEDDING_MODEL=text-embedding-v4`，而 `QWEN_EMBEDDING_REVISION` 是可信宿主指定的向量代际标签（例如 `text-embedding-v4-generation-2026-12`），与请求模型别名分开；endpoint、dimensions、runtime 及未提交的 `QWEN_EMBEDDING_API_KEY` 也必须配置。标签表达运维方已知的代际变更，不是不可变权重哈希；供应商若在别名不变时静默更新权重，当前API无法自动检测，必须由维护者按供应商变更信息调整代际标签。标签切换后旧 Memory/Chunk 向量不参与当前召回，需在重新启用向量召回前运行已有 `rebuildIndexes(scope="embeddings")` 重建。真实烟测只发送固定非敏感虚构样例，并验证真实响应落盘及版本/模型绑定。未显式启用或缺配置时烟测跳过；HTTP 夹具和 ControlledProvider 仅证明适配/故障逻辑，不能记为真实模型验收。技术外发开关不代替组织的数据外发审批；真实企业资料只有在适用的数据政策及授权许可后才可发送至云服务。

PowerShell 一键真实烟测（每位 Windows 用户首次执行时，在隐藏提示中输入自己的 Key；脚本以 DPAPI 加密保存在当前账户，并在运行后恢复原进程环境变量。不要把 Key 写入仓库、脚本或 `.env`）：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\scripts\run-live-model-smoke.ps1" -SetupSecrets
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\scripts\run-live-model-smoke.ps1"
```

同事在自己的 Windows 账户和仓库工作区中运行真实模型烟测时，不要把 Key 写入脚本、仓库文件或聊天记录。首次在仓库根目录执行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\scripts\run-live-model-smoke.ps1" -SetupSecrets`，按提示输入自己的 DeepSeek 和 DashScope Key；脚本通过 Windows DPAPI 将凭据加密保存在当前用户的 `%LOCALAPPDATA%\CompanyAgentMemory`。之后执行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\scripts\run-live-model-smoke.ps1"` 即可一键运行四项真实模型烟测。加密文件按 Windows 用户保护，不能在不同账户或设备间共享；每位同事必须自行获得并配置有权限使用的 Key。该命令会调用云端模型并可能产生费用，测试使用固定合成样例，不发送企业资料。

本次完整工程验证：typecheck、build、git diff --check 通过；16 个测试文件中 15 个通过、1 个真实模型文件按配置跳过，共 207 项通过、1 项跳过。独立审阅发现的向量孤立/跨企业错绑报告、orphan-only 状态、失败检查计数及 live 烟测 SQL 均已补充回归并修复；未知派生行仍只报告、不删除。冻结 src/domain、REQUIREMENTS.md 与迁移 001–006 相对 PR #3 基线 diff 为空，main 未修改，Storage stash 仍为原 `storage-wip-before-demo-ui`。以上不是 T01–T21 或真实模型服务验收。


## PR #4 限定审阅整改

端点只允许明确的本机/私有IP字面量；DNS名称（含localhost/internal/local）、公网IPv6、IPv4-mapped IPv6均拒绝。禁止重定向，直连不使用环境代理或全局fetch dispatcher。保留超时及凭据保护，不输出正文/密钥/原始响应。

迁移008为Memory/Chunk向量增加可空vector_digest，摘要绑定float32原始字节、对象身份、规范input_hash、模型revision/runtime/维度及编码recipe。exact读取、旧向量复用、新向量落盘和重建统一验证；NULL旧记录须由Provider重新生成，不能直接补签。摘要只检测普通损坏/错绑，不抵御同时篡改数据及摘要，也不能证明模型语义。

IndexManager.readBoundEmbedding及readCurrentFts为内部、当前版本专用入口；调用方仍须经过可信授权/串行门禁。二者核验可信当前Snapshot、SQL head、content_hash和规范input_hash；历史请求返回不可用，不借用当前索引。权威损坏抛错，索引缺失/损坏返回null。词法recipe升级fts-zh-v2，词典与正文统一小写，旧FTS需要重建。

真实Qwen烟测仍待部署后验收，本地HTTP夹具和ControlledProvider仅为工程测试。

本轮实际验证：typecheck、build、git diff --check通过；238项测试通过、1项真实Qwen烟测因未配置跳过（15个文件通过、1个跳过）。


PR #4第二轮限定整改：Memory/Chunk统一在INSERT前用可信Float32字节及完整预期绑定计算vector_digest，随行写入；同一事务内回读并逐字段核对预期绑定、字节与摘要，checkedVector仅验证真实持久化记录，失配回滚。新增两项真实SQLite AFTER INSERT替换合法单位向量回归：修复前均错误返回ready，修复后拒绝并回滚，移除触发器可正常重建。继续使用008，无新迁移；不改正式正文/事件/版本及此前已通过功能。实际typecheck/test/build/diff检查通过：240项通过、1项真实Qwen烟测未配置跳过。


## Retrieval R1（元数据阶段）

公共基线cc12ab9，实施路线见docs/superpowers/plans/2026-11-27-retrieval.md。
`RetrievalFilterBuilder`（src/retrieval/filter-builder.ts）已实现buildRetrievalFilter，输入/输出沿用冻结1.3.0。支持业务明确条件和受控查询，例如`主题:主营业务 报告期:2025Q1`、`生命周期:invalidated`、`事件起:2025年2月 事件止:2025-03`；值列表用逗号分隔，字段子句用空白或分号分隔。查询中的日期是业务时间，系统截止as_of由可信调用方显式提供UTC毫秒时间；不自行猜测用户时区。业务参数与查询条件矛盾返回INVALID_INPUT；无法确定的明确限制（含否定、历史截止语句、空条件）要求改为明确参数，不静默执行另一查询。

普通话题词仅为soft主题偏好。当前Read默认active；history/as_of及Update不预先排除invalidated。Update复用同公司Candidate主题作soft偏好，不匹配或修改旧记忆。复杂语义/LLM辅助解析尚未接入，不生成模型结果。

`SourceStorage.selectRetrievalCandidates({request_id,subject,auth,filter})`是兼容内部读取能力，不增加公共Storage端口。结果OK/data.snapshots可为空，只表达元数据筛选，不能用作完整Retrieve结果或更新提案依据。该方法复用Storage授权、恢复与串行门禁；先通过原getMemory验证该公司权威文件/历史链，再执行白名单参数化SQL。历史先选截止时点最后版本，再按快照元数据筛选；报告期按规范编码集合精确相交，事件时间按年/月/日区间重叠，不宣称命中的跨期Memory全文均属于一个报告期。soft不进入WHERE，没有Top-K截断。

内部检查发现同企业Memory事件按实际提交顺序出现系统时钟回退时，as_of请求保守返回ERROR/INCONSISTENT_STORAGE；当前读取不依赖该历史时间顺序。没有增加持久化全局时间水位，不保证检测已被外部删除的事件或跨进程墙钟精确性。旧legacy历史仍按Storage规则拒绝。全公司权威核验优先保证正确性，未宣称大规模性能目标；真实SQLite EXPLAIN验证使用既有公司复合索引。

R1阶段后续计划中的R2两路召回和R3历史快照回溯现已实现为内部能力；可选reranker、完整双模式结果及Agent资料兜底仍待后续。索引读取始终须在Storage串行边界内。真实Qwen/LLM/BGE及T01–T21仍待相应阶段验收。

R1交付检查：typecheck、test、build和git diff --check均通过；265项通过、1项真实Qwen烟测未配置跳过（17个测试文件通过、1个跳过），其中R1新增25项。


PR #5限定审阅整改：R1增加有限自然语句规则，例如“2024年度现金流”“2025Q1营业收入”“2024H1/2024年上半年现金流”“已验证的现金流”“只看已失效记忆”，以及“不包括争议记录”（只排除disputed，不提升其余记录核验状态）。自然明确条件进入conditional_filters并标user/explicit，与可信业务或受控语法矛盾时INVALID_INPUT；相同条件保留原业务顺序和来源。普通主题/任意数字/纯偏好不被强制为硬条件。

这不是通用自然语言理解：不支持的日期/状态表达、复杂期间范围、多期间组合、否定或偏好混合范围明确拒绝，要求结构化输入；例如“2025年现金流”“核验通过的现金流”暂不猜测。解析在消费正向条件前检查否定，防止“不需要已验证记忆”反向变成verified；未接入LLM。

事件筛选改为数值Julian日半开区间：合法四位年/月/日转起点，并按公历闰年规则计算长度，避免SQLite date()生成10000年返回NULL及ISO扩展年份字符串错误排序。真实SQLite覆盖9999年/12月/12月31日、跨年及闰日，当前与历史快照过滤使用同一规则。两条不同年度的真实Memory已验证自然年份在SQL候选范围生效。

本轮实际验证：typecheck、test（304通过、1真实Qwen未配置跳过）、build、git diff --check；没有更改冻结日期Schema或Storage/Writer/索引架构，没有新增依赖/迁移。R2–R4和真实模型验收仍未实现。


PR #5第二轮限定收口：自然语句仅支持单个标准报告期及此前已支持的独立状态短语，不支持自由语句事件日期、开放时间范围或并列/备选状态条件。受控field:value先完整解析；在消费任何自然正向短语之前检查这些超范围结构并返回INVALID_INPUT，不能截断后返回OK。小写q/h报告期也要求显式改为标准大写或结构化参数。例如“2024-02-01发生的重大事件”“2024年度及以后现金流”“只看已验证或待核验记录”“2025q1营业收入”均明确拒绝；事件起/止字段和verification_status结构化列表仍可完整表达需求。本轮不扩大到通用自然语言理解；单年度/单状态/普通主题/普通数字/纯偏好保持原行为，复杂范围由调用方澄清并结构化。

本轮实际检查：typecheck、test、build及git diff --check通过；316项通过、1项真实Qwen未配置跳过。新增12项回归，其中11个反例在修复前实际返回OK而失败；结构化日期和多状态对照保持通过。


## Retrieval R2（内部混合召回）

基线d4562c4，计划见docs/superpowers/plans/2026-11-27-retrieval-r2.md。`SourceStorage.recallCurrentCandidates`接受R1同形输入，在同一可信read授权、恢复及串行门禁内完成R1筛选→FTS与向量验证/读取→查询编码→两路排名→RRF；不能在候选释放锁后直接访问IndexManager。Provider网络等待期间Writer也排队，返回前再校验全部候选权威，防止通道失败掩盖正文损坏。

IndexManager只扩展只读rankCurrentFts/explainUnavailableEmbedding适配器，不改变已审阅的索引写入/摘要/迁移。FTS复用fts-zh-v2、企业名/别名/领域词典及safeMatch；有效rowid白名单和企业条件绑定在MATCH SQL内，真实bm25升序。BM25使用SQLite共享FTS表的全表语料统计，未承诺企业独立统计；候选与结果仍严格企业隔离。

只调用既有Qwen Provider编码本次query，复用qwenQueryText及固定英文研究检索instruction，L2归一化后对readBoundEmbedding验证通过的合法向量进行真实内积Exact Search。不重新编码Memory，不写入/重建任何索引。模型revision/runtime/dim/recipe、版本及content/input/digest失配均拒绝；诊断区分missing、binding_mismatch、integrity_failure。查询instruction/recipe为当前实现，不声称已由真实模型效果验收。

两路先过滤、后按各自Top-K截断，RRF以(memory_id,version)融合真实排名，默认k=60；ASCII ID/version稳定平局，soft主题只辅助RRF同分。显式可信memory_ids在合法候选内优先保留，可超过普通Top-K；RRF贡献为0时也不伪造通道得分。分数是相关性信号，不是事实置信度。宿主可通过`SourceStorage.open(root, db, {embeddingProvider,retrieval:{keyword_top_k:30,vector_top_k:30,top_k:10,rrf_k:60}})`配置，模型不由客户端或LLM选择。

内部封套的hits包含完整已验证snapshot、exact标记和真实scores；diagnostics包含候选数及两路state/missing/code/reason。单路故障或覆盖不全为PARTIAL，保留真实结果，即使hits为空也不解释为NO_MATCH。两路全不可用且无精确命中为ERROR；有权威精确命中可PARTIAL，不能伪造关键词或向量分数。空候选OK只表示内部完整元数据筛选，不能授权ADD。空查询不伪造排名；as_of/history索引召回明确ERROR/SOURCE_UNAVAILABLE，即使目标仍是当前版本也不借用当前索引，留R3处理。

R2阶段未实现正式retrieveForRead/retrieveForUpdate、历史安全召回、来源组装和Agent资料兜底；其中历史快照与来源的内部路径由R3补齐。排序模块独立，后续可接可选Reranker，尚未部署或启用BGE。无新增依赖/迁移，真实Qwen烟测仍未配置待验收；可控Provider/HTTP夹具仅供测试。R1已通过的解析、SQL、日期边界及Writer发布协议保持不变。

R2实际检查：typecheck、test、build、git diff --check通过；355项通过、1项真实Qwen烟测未配置跳过（19文件通过、1跳过），新增39项。独立复核无剩余阻断；模型IO期间权威消失的NO_MATCH误传播已以失败回归复现并修复。

PR #6 限定整改：R1 有限语法解析同时提供 R2 内部相关性文本；原始 `query_text`、明确条件及来源保持不变。已解析的字段、报告期、状态和 ID 不作为 FTS/Embedding 查询词；自由问题保留原文本，纯单主题可用标准主题标签。只有报告期/状态或多个主题而无可用语义文本时，R2 不伪造排名，完整元数据路由留 R4。手工构造的 Filter 若缺失查询中明确限制则返回 INVALID_INPUT。整改后实测 typecheck、test（360通过、1真实Qwen烟测跳过）、build、diff check 均通过。P2 待 R4 处理精确 ID 部分未命中的诊断；向量容差一致性、共享 BM25 统计及规模性能另行评估。

## Retrieval R3（内部历史召回与证据回溯）

从合并基线7112b721启动，计划见 `docs/superpowers/plans/2026-11-27-retrieval-r3.md`。`SourceStorage.recallHistoricalCandidates` 在同一可信read门禁内复用R1的as_of版本选择与权威校验，然后对目标快照正文做确定性词法扫描；先选版本及按其元数据过滤，再执行词法排名和Top-K。扫描使用现有fts-zh-v2企业词典、标准主题标签和R1/R2共用相关性文本；排序以实际词项计数和稳定身份为依据，分数字段为`term_frequency`，**不是BM25**。历史向量不持久化，明确标为不可用；不借用当前FTS/Embedding、不调用模型、不改变当前索引。

命中从目标快照的有序source_refs生成`[Sn]`，直接复用Storage的来源解析逻辑并传入相同as_of，验证Document Chunk/Context Message归属、文件和可用时间；缺失证据逐项标记并返回PARTIAL，损坏或跨公司来源拒绝。此路径仍是内部结果，纯元数据完整结果路由、精确ID部分未命中诊断及正式retrieveForRead/retrieveForUpdate留R4。Exact Search现在按Storage同一范数容差接受近似单位向量，并在内积前安全归一化、限制余弦范围；摘要、维度和非有限值检查不变。无新依赖或迁移，真实Qwen烟测仍待配置验收。

R3交付前全量检查：typecheck、test（375通过、1真实Qwen烟测未配置跳过）、build、git diff --check均通过；相对R2基线新增14项历史集成回归和1项向量容差回归，含截止后来源直接返回UNAVAILABLE_AS_OF。当前仅支持同宿主串行门禁，历史快照词法扫描需要逐条读取权威内容，未作大规模性能承诺；真实Qwen、可选BGE及完整R4端口仍未验收。

## Retrieval R4（正式双模式端口）

`RetrievalService` 实现三个 Retrieval 公共端口。Read 先复用 R1 权威候选选择：纯元数据、精确 ID、profile/synthesis 完整读取不受普通 Top-K 截断；有限语法“列出/展示/显示/查看全部或所有…”仅在主题等范围已明确结构化时走完整读取，其中明确的单主题要求可信 topic_keys 恰为该主题；范围不一致或未结构化时返回 INVALID_INPUT。普通 focused 语义查询仍复用 R2，历史语义查询复用 R3。直接传入合法 Filter 时，当前 Read 仍默认只读 active；历史查询按所选快照元数据和同一 as_of 取证。来源由 Storage 验证，缺失证据返回 PARTIAL，跨企业来源返回 FORBIDDEN，损坏权威返回 ERROR。多 ID 部分未命中只报告请求 ID 在本企业及条件范围未返回，不透露其他企业归属。

Update 验证候选来源在操作截止时间可用，再读并保留全部合法历史候选。可信目标 ID、同主题、关联 ID、来源、主体、报告期及 R3 历史词法命中只决定排序；零权重旧记忆仍作为完整确定性比较范围返回，并注明历史向量不可用、排序不是事实等同判定。它不生成提案、不执行 ADD。明确目标缺失、候选标题不适用有限词法语法或历史通道故障时仍安全降级。读取前后复核 Storage 候选身份，避免跨门禁 Writer 变更混入结果。Document/Context 证据保持独立来源，不包装成正式 Memory。

R4 仍没有真实 Qwen 服务验收、可选 BGE 重排序或 T01–T21 全场景验收。前端演示数据仍未接入正式 Memory 库；Profile/Synthesis 与 Agent 的 D12 资料兜底状态见后续章节。

R4 本地完整验证：`pnpm typecheck`、`pnpm test`（398通过、1项真实Qwen烟测因未配置跳过）、`pnpm build` 和 `git diff --check` 均通过。新增23项真实SQLite、文件与Writer集成回归；可控测试Provider不代表真实模型验收。无新增依赖或迁移。

PR #8 限定整改：Update 返回全部已验证合法旧快照，匹配线索只决定顺序；有限且明确的完整列举语句在结构化范围下走全量读取，否则返回 INVALID_INPUT；来源授权拒绝保持 FORBIDDEN。整改后本地测试 402 通过、1 项真实 Qwen 烟测跳过，新增 4 项 R4 回归。未改冻结契约、迁移或依赖。

PR #8 最后限定整改：单主题完整列举要求可信结构化 topic_keys 只有对应主题；额外主题返回 INVALID_INPUT，保持原明确条件不变。新增当前及历史真实 SQLite 回归；普通 focused 和合法结构化多主题读取保持原行为。

## PR #9/#10 后跨模块安全整改

Extraction 的 Context role、source_type 与底层来源通过 SourceStorage 的内部授权读取适配器验证；未知、AI 或合成消息不能作为正式事实引用，具备底层原始资料时须引用已验证来源。候选去重保留数值、否定、时间与独立引用；不一致重试保留既有合法候选及失败诊断。

Update 与 Retrieval 共享确定性完整比较诊断常量，核对全量候选数量与唯一 ID；历史向量不可用但全部旧快照已提供时可继续关系判断，PARTIAL、缺证据和缺目标仍阻断不安全决策。明确不同 subject_key 的普通原地更新或同身份争议被拒绝。

`tests/integration/four-module.test.ts` 使用真实 SourceStorage、RetrievalService、Extraction、Update、SQLite、Markdown 和测试可控模型响应串联调用。工程测试不等于真实模型烟测或 T01–T21 完整业务验收。

## Profile / Synthesis

`DefaultCompanyProfile` 通过正式完整范围 Read Retrieval 生成前五类确定性 Profile，并按需生成只读的第六类 Synthesis。消费边界核对候选计数、active 范围、历史快照、企业身份与来源证据；权威来源损坏直接失败。PARTIAL Profile 保留正式正文并逐条标记不可追溯，Synthesis 仅向模型发送来源完整的 Memory，零安全可用 Memory 时不调用模型。

Profile 与 Synthesis 共用冻结 41 主题的确定性覆盖分析，并分别保留 verification、tracking、risk、lifecycle 限定。Synthesis 的每个事实或归纳段落必须使用可信宿主分配的请求级 `MREF_n` 引用键，适配器再绑定到精确 Memory ID/version 并核对引用清单；该结构校验不等于完整语义事实核验。Profile 不调用模型，两个入口均不写入 Memory、MemoryEvent 或正式状态。

Synthesis 默认最多重试 1 次、硬上限 2 次；可信宿主的完整模型输入预算默认 64,000 UTF-8 字节、硬上限 256,000 字节。每次调用前核算 system、user、全部安全 Memory、围栏、确定性限定及重试反馈；超预算明确失败且不静默裁剪。UTF-8 字节数不是精确 Token 数。真实模型烟测与 T01–T21 完整业务验收仍未完成。

## Agent A1–A2（开发中）

`src/agent/runtime.ts` 提供可信宿主装配与文档、Context、已有 SourceRef 的正式记忆处理入口。宿主固定 AuthContext、模型外发许可、Provider、可选业务主体映射及 StateApprover。Agent 逐候选调用真实 Retrieval → Update → Writer；Storage 是唯一正式写入入口。报告区分提取失败、候选决策、已发布但索引待恢复的版本与事件 ID，并保留提交原始 payload 供可信宿主跨重启重放。普通日志不得记录该 payload。重复来源不会自动再次提取，需由可信宿主以新请求显式处理已有 SourceRef。

Agent 不提供跨多候选原子事务或任务持久化日志；可信宿主须持久保存请求身份、提交 payload 和报告。`retryCommit` 只接受 Storage 已记录的操作，并由 Writer 再核对原 payload。若进程在来源发布后、候选提交操作记录前退出，来源重放会停在待处理状态；宿主须以新请求显式处理已有 SourceRef，不能声称自动恢复整个批次。Agent 的真实模型烟测与 T01–T21 业务验收仍待执行。

## Agent A3–A5（开发中）

`AgentRuntime.ask` 使用正式 Read Retrieval、版本级状态和有序来源证据构建研究上下文；每个 Memory 的局部 `[S1]` 映射到本次不与输入材料碰撞的 `[C数字]`，引用格式校验不等于事实核验。Agent 与 Retrieval 复用同一有限查询解析和完整列举判定，结构化条件位于列举语句前后均不会转入普通模型回答；完整列举由已验证的全部命中确定性组织。完整模型输入受可信宿主预算限制，超预算返回 `PARTIAL`。Read `NO_MATCH` 时，Storage 内部只读定位器检查当前文档 FTS 与权威原件，随后通过正式 `resolveSources` 读取资料；资料结果标记为“资料证据，非长期记忆”，不进入 Update。显式条件无法可靠映射到资料元数据时返回 `INVALID_INPUT`。

`researchSession` 保存普通研究提问和 AI 回答为 Context，但普通提问不作为独立企业事实证据；即使显式交给 Extraction 处理，也只作为辅助上下文，只有可信 `independent_refs` 明确包含自身的人工 Context 才能被候选直接引用。只有可信宿主配置 `allowHumanFeedbackExtraction`、请求明确 `extract_human_feedback: true` 且提供独立 `human_feedback` 人工记录时才处理反馈。可信宿主必须安全持久保存完整原请求（含查询条件、会话及消息 ID、时间、反馈内容和来源）、原回答、`answer_kind`、完整有序引用映射和原始 Context 回执；重放时传入原 `recovery` 回执。运行时将 `answer_kind` 及每项 citation ID、来源类型、Memory/version、SourceRef 和证据绑定到可信 Context 操作回执，恢复时精确核验；缺少该绑定的旧会话记录保守拒绝恢复。显式恢复需要写权限，权限不足时不会退回重新生成回答。已记录操作不重新调用模型或自动重提取；缺失原回执返回 `recovery_required`，与已记录内容冲突返回错误。回执含敏感正文，不得写入普通日志。尚无跨进程整批任务日志；只读身份可研究，但不保存对话。

Pi Agent SDK 使用 `@earendil-works/pi-agent-core` 与 `pi-ai` 的 DeepSeek 模型适配器。模型回合的工具列表为空，所有 Storage、Retrieval、权限和 Writer 调用均留在确定性 TypeScript 运行时。宿主必须明确设置 `allow_model_outbound=true` 并提供 `DEEPSEEK_API_KEY`；默认不向外发送企业资料。Qwen Embedding 由可信宿主配置 `embedding_provider="qwen"` 或 `embedding_provider="dashscope"` 明确选择；DashScope 云端 `text-embedding-v4` 的 Key 由可信进程环境提供，且仍受同一个外发技术门禁控制。该门禁不替代组织数据政策对真实企业资料外发的许可。未配置模型、真实模型烟测和完整业务验收不得视为通过。

最小本地 CLI：`pnpm agent <command> <company_id> ...`，支持 `init-company`、`ingest`、`append-context`、`ask`、`inspect-memory`、`resolve-source`、`rebuild-indexes`。运行进程需由可信本地宿主设置绝对路径 `COMPANY_AGENT_HOST_CONFIG`，该 JSON 文件和数据根目录 `inbox/` 均由可信本地操作员管理，包含 `root`、`auth`、`allow_model_outbound`、可选 `deepseek_model`、可选 `embedding_provider`（`qwen` 或 `dashscope`）、`qwen` 以及用于 `init-company` 的 `managed_companies`。若要使用DashScope，须显式设 `embedding_provider: "dashscope"`；保留旧 `qwen` 配置且未选择云端时继续使用私网Provider。CLI 参数不构造授权身份；`init-company` 仅注册配置中预置的企业；`ingest` 在读取 `inbox/` 字节前校验公司、读写权限和文件参数。本地 CLI 未提供操作系统级多用户隔离，不能直接暴露给非可信用户。不要将宿主配置、API Key、真实资料或运行数据提交到仓库。

PR #13 限定整改：同一 AgentRuntime 内按企业串行化每条候选的完整 Retrieval→Update→Writer 决策区间及提交重放，不同企业仍可并行；不提供跨宿主分布式锁。禁止模型外发时，运行时不向业务模块或 Storage 装配 Chat/Embedding Provider，已发布版本可保守保留索引待恢复。可信授权使用不可变内部快照和调用/回执副本。新正式提交 ID 绑定企业及可信 actor；原恢复 payload 的 ID 不重算。提交后事件回执核验异常标记为 `published_receipt_pending`，保留已发布 ID/version 并停止后续候选。

当前 Update 决策在企业门禁内先通过受授权的 Storage 只读准备入口完成未发布操作恢复，再采样 `as_of`；若截止时间早于该企业最新正式发布时间，停止决策并报告一致性错误，不把旧历史范围当作 NO_MATCH。
