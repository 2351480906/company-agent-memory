# 演示记忆库与 DeepSeek 对话接入设计

## 意图

启动本地工作台后，继续用用户提供的四家企业 JSON 展示页面；对话请求改由本机可信 Agent 后端处理，并通过已授权记忆检索后调用 DeepSeek V4.1 Flash。

## 范围与非目标

- 保留 DemoMemoryClient 提供的页面、画像和预设会话数据，仅覆盖 `agent.runAgentTurn` 为 HTTP 实现。
- 本机脚本启动 Agent HTTP 宿主和 Vite；密钥仅注入 Node 进程环境变量，不进入浏览器、日志或 Git。
- 保留既有可信宿主授权、`allow_model_outbound`、Retrieval、来源引用和 Storage 边界。
- 支持最多 8 条先前 user/assistant 消息用于多轮理解；事实依据仍限于本轮后端检索上下文。
- 不将演示 JSON 或全部记忆直接发送给模型；不调用付费模型做工程验证；不写入正式记忆。

## 方案

采用混合服务组合：演示查询服务继续驱动静态企业页面，本机 HTTP Adapter 只负责对话轮次。DeepSeek 请求由本机 AgentRuntime 经 Retrieval 组装上下文后发出。这样保留用户当前页面和数据包，同时沿用可信宿主权限与外发门禁；浏览器直连 DeepSeek 会暴露密钥并绕过授权，因此不采用。

## 约束和验收

- 默认演示启动不启用真实对话；只有本地脚本显式设置标志、密钥和可信宿主配置时启用。
- PowerShell 启动脚本采用 ASCII 字符，密钥以占位符留在被 Git 忽略的 `.local-sim-data` 文件。
- 服务端 model id 使用 DeepSeek 当前 API 别名 `deepseek-flash`；可信宿主配置显式允许外发。
- 测试验证演示 query 与 HTTP chat 的组合、多轮消息传递、8 条上限、可信上下文隔离和默认关闭外发；测试不调用真实 API。
- 真实模型烟测与业务验收另行进行，不纳入工程测试结论。
