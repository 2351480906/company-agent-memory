# 本机工作台 HTTP 联调设计

日期：2026-12-02
基线：`origin/develop` @ `0529ee49ded57976db8d3240dfbe752ff144a8d4`

## 目标

将 PR #17 的 `WorkbenchServices` 从演示实现接到现有 Agent、Profile、Synthesis、Retrieval 和 Storage 能力，供用户在本机运行的 React 工作台使用。HTTP 只作为浏览器到可信 Node 宿主的传输层，不新增第二套记忆业务规则。

## 范围与非目标

- 提供仅监听 `127.0.0.1` 的本机 HTTP 服务，由 Vite 开发代理转发 `/api`。
- 增加生产服务适配器，实现前端的 Query、Mutation、Agent 三组服务接口；保留 Demo 服务供演示和测试。
- 复用 `AgentRuntime`、Profile/Synthesis、Retrieval 和 Storage Writer；HTTP 控制器不直接操作 SQLite、Markdown 文件或索引。
- 不提供远程部署、账号体系、跨机器访问、任意路径/SQL、通用文件服务或新业务记忆语义。
- 只接入已有后端能力；不存在安全后端入口的 UI 操作返回明确的未支持结果，不能用演示数据假装成功。

## 方案

采用独立 Node HTTP 进程，Vite 代理 `/api`。相比把业务 API 放进 Vite 插件，该方式可独立管理可信宿主配置、AgentRuntime 生命周期和 HTTP 安全检查，也可由本机工作台启动脚本统一启动；浏览器仍通过同源相对路径调用。

## 信任与安全边界

- 监听地址固定为 `127.0.0.1`；不接受命令行/配置中的任意公网或局域网 bind 地址。校验 Host 与 Origin，仅接受工作台本机来源，不开放通配 CORS。
- 服务启动时从绝对路径的可信宿主配置读取 Storage root、可信 `AuthContext`、管理企业及 Provider 配置。请求体不能指定或覆盖身份、权限、公司授权列表、模型 Provider、外发许可、Storage 路径或 Retrieval 结果。
- 每次请求在服务端校验会话令牌、Company subject、公司授权和所需 capability，再调用 AgentRuntime；无授权不探测数据。User subject 按既有契约返回 `UNSUPPORTED_SUBJECT`。
- 写入仅调用 AgentRuntime 已有编排或经审核的受控工作流，最终 Memory 发布仍经 Storage Writer。浏览器不能调用 commit/retry 原始接口、任意 SourceStorage 方法或状态批准器。
- `allow_model_outbound` 默认 `false`。聊天模型与云端 Embedding 分别只按可信配置选择和构造；关闭时，在任何网络调用前拒绝。Embedding 本机/私网限制沿用现有 Provider 校验。HTTP 层不代替现有外发门禁。
- 请求体、附件大小、并发/超时受限；日志仅记录 request ID、操作名、主体 ID、状态、耗时和错误码，不记录正文、来源文本、密钥、会话令牌或提交 payload。错误响应不暴露本机路径和堆栈。
- 本机服务不视为天然可信：回环绑定仍需校验 Origin/Host 和不可预测会话令牌，以降低恶意网页发起本机请求的风险。

## 接口映射

- `AgentConversationService`: 会话预置/运行轮次映射到 `AgentRuntime.researchSession` 或 `ask`；使用服务端配置的公司目录解析企业，不信任浏览器提交的企业授权。上传资料只进入受限 ingestion 流程。
- `MemoryQueryService`: Profile/Synthesis、记忆读取、来源解析复用 AgentRuntime。公司列表、记忆事件、来源目录及前端视图模型由新的只读 Agent 工作流提供；不允许 HTTP 控制器自行拼 SQL 或遍历任意目录。
- `MemoryMutationService`: 编辑与核验请求映射到服务端校验后的 Update/Storage 流程，携带 expected version；状态提升须经过可信 `StateApprover`，默认拒绝。PR #17 UI 的人工修订请求不能直接变成 Writer 命令。
- 所有请求/响应使用版本化的本机 Workbench DTO；契约校验失败返回既有状态语义。`PARTIAL` 保留有效 data 与 error，不能伪装为成功或无匹配。

## 明确的能力缺口与 HTTP 行为

- 当前 `AgentTurnRequest.onStage` 是进程内回调，不能跨 HTTP。首版仅提供请求完成后的最终结果，不伪造后端阶段；UI 显示通用进行中状态。服务端请求 ID 和临时 turn/session ID 由宿主生成，不承诺跨进程持久会话。
- 当前没有可信人工编辑/核验业务入口。首版在 production UI 明确禁用 `editMemoryVersion`、`confirmMemoryVerification`；不得把浏览器的 `reviewer_id` 当可信 actor、不得直接调用 Writer。后续需单独定义人工审批流程。
- `createPresetSessions` 不对应正式后端会话存储；production 服务返回空列表。浏览器本地对话状态不能冒充持久会话记录。
- 仅映射可由现有服务安全支持的 UI 操作。公司目录可来自可信 host config；Memory/Profile/Synthesis/Research 优先复用现有 AgentRuntime 工作流。事件、资料目录和锚点视图如暂缺安全业务读取入口则返回 `UNSUPPORTED_OPERATION`，不得 HTTP handler 直读 SQL/任意文件。

## 本机令牌及资源限制

- HTTP 服务启动时生成 256-bit 随机内存令牌，服务退出即失效；同源 `/api/session` 只向精确允许的 Vite Origin 提供短期页面会话令牌。令牌只保存在页面内存，不进 URL、localStorage、日志或配置文件。
- Host/Origin 允许值精确限定为配置的 `127.0.0.1:<vite-port>` 与 API 自身 loopback 地址；不接受 `localhost`、任意端口、`null` Origin 或无 Origin 的浏览器请求。API 不启用 CORS。所有非 GET 请求要求 JSON content-type、合法 Origin 和 Bearer token。
- 一般 JSON 请求体上限 1 MiB；上传请求上限 20 MiB；每个请求最多执行 120 秒，客户端断开时取消仍可取消的工作。具体限制集中配置并由测试覆盖。
- 宿主配置的 `AuthContext` 固定为当前可信操作者，浏览器字段不能修改 actor 或 capabilities；事件审计始终记录该可信身份。

## 验收

- 使用真实临时 SQLite、Markdown、AgentRuntime 与本地 HTTP 服务器，验证授权、公司隔离、历史 `as_of`、读写、来源回溯、版本冲突及恢复语义。
- 验证错误 Origin/Host、无效/缺失 token、越权公司、超大请求和未授权外发均在业务读取/写入/Provider 网络调用前失败。
- 验证人工编辑/核验、持久会话、未支持的事件/来源目录能力会明确禁用或返回未支持，不发生数据副作用。
- 使用受控 Provider 做工程集成测试；不调用付费/真实模型，不把 mock 结果记为真实模型验收。
- 保留现有 Demo 服务和测试；运行项目 typecheck、test、build、agent build 及 diff 检查。

## 待实现者决定

- 新增 `src/agent/http-server.ts` 与 `src/agent/workbench-workflows.ts`（或按现有结构调整），前端新增 HTTP WorkbenchServices adapter，并通过 Vite server proxy 连接。
- 本机令牌通过启动器生成并只传递给浏览器端受控配置；令牌不进入 URL、日志或持久化存储。
- 对没有安全服务入口的前端操作逐项明确降级/禁用行为，不返回虚构业务数据。
