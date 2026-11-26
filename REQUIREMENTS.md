# 上市企业 Agent 长期记忆系统 — 开发需求规格说明书

> 文件：`REQUIREMENTS.md`  
> 版本：V1.3（六类企业长期记忆分类与提取设计）  
> 日期：2026-11-25  
> 面向对象：开发人员、Coding Agent、测试人员  
> 开发周期：三周 MVP  
> 依据：V1.2 既有工程基线、六类企业记忆分类与提取设计讨论（2026-11-25）、项目总控 V1.6 及相关汇报材料。

## 0. 阅读与执行约定

本文是开发需求，而非调研汇报。已确认的业务目标、总体架构及六类记忆设计为当前需求基线；尚标注为“候选/待确认”的字段枚举，不得被 Coding Agent 擅自提升为已定案。下文为实现需求补充的接口命名、字段约束、默认参数、测试目标和开发顺序属于**建议工程实现（可配置、需实测）**，不代表团队已经验证过的性能，也不构成额外的业务范围变更。若现有代码与建议接口不一致，应优先兼容现有工程，保持业务语义不变；涉及业务范围、权威存储、模型更换、分类体系或破坏性迁移的变更，先提出差异及理由，取得确认后再执行。

Coding Agent 应先检查已有项目的技术栈、目录、数据库及测试，再按本文分阶段实现。禁止自行把项目转回舞弊审查系统、扩展个人记忆业务、引入独立向量数据库或删除已有数据。不得使用虚构的模型响应、检索结果或测试通过记录冒充真实实现。没有现有项目时，按第 14 节的建议结构建立最小可运行工程。

## 1. 项目背景与目标

### 1.1 背景

上市企业的年报、招股书、公告、研究材料和用户对话分散于不同文件及会话中。仅依赖临时对话上下文或原始文档检索，Agent 容易重复阅读资料，难以形成稳定、可更新、可跨会话使用的企业整体认知。

### 1.2 核心目标

构建一套以 Company 为主体的长期记忆系统，从企业资料、真实对话和工作记录中识别值得长期保存的信息，形成可追溯、可更新、可跨会话调用的主题级企业记忆。

企业记忆采用六类业务分类：

1. **企业基础画像**：回答企业是谁、由谁控制、主要做什么、处于什么行业及产业链位置。
2. **经营与财务特征**：沉淀关键经营表现、财务特征、跨期变化和异常趋势。
3. **重大事件**：记录企业发生的重要事件及其时间、主体、经过和结果。
4. **持续跟踪事项**：记录需要持续关注的问题、监管关注、证据、企业回复、核查进展和当前状态。
5. **历史审查与工作记录**：记录过去开展的审查/核查工作、形成的结论、人工反馈及后续工作。
6. **企业综合观察**：跨前五类记忆形成企业整体趋势、风险特征和综合判断，作为后续增强能力。

前五类属于 MVP 正式记忆建设范围；第六类在 MVP 中作为读取阶段按需生成的派生分析结果，不创建普通正式 Memory。

最终提供：

- 持久化的企业长期记忆库（每条正式 Memory 对应 Markdown 文件）；
- 基于正式记忆生成的企业总览 `profile.md`；
- 面向企业研究问答的 Read Retrieval；
- 面向新旧记忆比较的 Update Retrieval；
- 可追溯的来源引用、状态及历史版本；
- 能够被 Agent 调用的检索与上下文构建接口；
- 按需生成、可回溯到来源记忆版本的企业综合观察结果。

**非目标：** 不构建自动舞弊认定系统，不替代人工审查；不建设完整审查工单或风险管理平台，但允许保存有长期价值的风险、监管事项和审查工作记忆；不建设财务指标数据库，不默认保存每期收入、利润、股价等全部明细；不实施 User Memory 的业务逻辑；不训练模型，不引入完整 EverOS 等框架，不实现复杂知识图谱、自动 Dreaming 或分布式服务。问询函既可作为企业事实/事项的来源，也可作为持续跟踪事项的组成材料，不把整份问询函直接等同于记忆。

### 1.3 设计原则

长期价值优先、主题级抽象与必要事实并重；公司隔离；事实、企业主张、外部观点、人工判断和计划分开表达；来源可追溯；时态与版本感知。LLM 负责识别长期价值信息、分类并生成主题级 Markdown 候选；程序负责权限、Schema、ID、版本、来源校验及实际执行；原始资料保真，记忆内容可读，索引可重建。

**提取粒度约束：** 不要求 LLM 输出独立原子事实列表，不使用 `claims` 数组或原子事实库。LLM 直接从完整解析资料/对话中识别长期有价值的信息，按业务分类与主题组织成主题级候选 Memory；程序再做结构校验、来源校验、旧记忆匹配和更新判断。

**三层认识结构：** 汇报材料中的“事实层—理解层—判断层”作为内容组织和证据约束原则，不新增第七类业务分类、独立 `memory_type` 或数据库表。事实层强调来源与核验；理解层沉淀企业画像和经营特征；判断层记录有来源的关注事项、假设、分歧和结论。不得把推测写成事实。

## 2. 主体、记忆定义与分类

### 2.1 记忆主体

| 主体 | 当前范围 |
|---|---|
| Company | 实现企业资料、对话、画像记忆、检索、更新和存储 |
| User | 仅预留目录和接口类型；将来可存个人偏好、研究方向、关注的企业信息类型，不开发其 Schema、Prompt、提取或检索逻辑 |

接口主体类型预留 `company | user`，当前持久化仍使用 `company_id` 及企业外键。对于 `user` 请求返回明确的 `UNSUPPORTED_SUBJECT`，不得写入企业记忆库。真实用户对话可作为企业资料的补充来源，但其中个人偏好不属于企业事实。

### 2.2 六类业务分类与主题字典

`memory_category` 是面向业务人员和提取逻辑的一级分类；`topic_key` 是该分类下受程序控制的子主题；`memory_type` 描述底层记忆对象性质。三者职责不同，不要求一一对应。LLM 只能从程序提供的字典中选择，不得自行创造枚举。

#### 2.2.1 六类业务分类

| `memory_category` | 业务分类 | 底层 `memory_type` | MVP 定位 | 说明 |
|---|---|---|---|---|
| `company_profile` | 企业基础画像 | `company_fact` | 核心 | 企业身份、股权控制、业务、组织和战略定位 |
| `financial_characteristics` | 经营与财务特征 | `company_fact` | 核心 | 关键经营指标、财务特征及跨期变化 |
| `major_event` | 重大事件 | `event` | 核心 | 一件重大事件对应一条 Memory |
| `tracking_issue` | 持续跟踪事项 | `regulatory_issue`；独立风险可用 `risk` | 核心 | 一个持续跟踪事项原则上形成一条 Memory；风险假设不是自动生成的结论 |
| `review_record` | 历史审查与工作记录 | `review_record` | 核心 | 独立审查/核查工作及其结论、反馈和后续任务 |
| `company_synthesis` | 企业综合观察 | 无 | 后续增强 | 基于前五类记忆按需生成，不进入正式 Memory 表 |

底层 `memory_type` 的允许值为：`company_fact`、`event`、`regulatory_issue`、`risk`、`review_record`。`company_synthesis` 不是 `memory_type`，不得写入正式记忆表。

#### 2.2.2 第一类：企业基础画像（10 个子主题）

| `topic_key` | 子主题 | 内容范围 | 优先级 |
|---|---|---|---|
| `identity` | 企业基本信息 | 企业名称、注册/上市背景、基本身份和发展沿革 | P0 |
| `ownership` | 股权与控制结构 | 控股股东、实际控制人、主要股东及控制关系 | P0 |
| `main_business` | 主营业务 | 主要业务方向、业务板块及核心业务布局 | P0 |
| `products_services` | 产品与服务 | 核心产品、服务、用途和应用场景 | P0 |
| `business_model` | 商业与经营模式 | 盈利模式，以及采购、生产、销售和交付方式 | P0 |
| `industry_position` | 行业与产业链 | 所属行业、产业链位置、主要市场及上下游环节 | P0 |
| `business_partners` | 重要交易对手方 | 重要客户、供应商及其他关键合作方的类型和关系 | P1 |
| `competitive_advantage` | 核心竞争力 | 有来源支持的技术、品牌、渠道、资源等优势 | P1 |
| `organization` | 组织与治理 | 组织架构、重要子公司、治理及管理结构 | P1 |
| `strategy` | 长期战略定位 | 长期发展方向、战略布局及明确披露的转型计划 | P1 |

#### 2.2.3 第二类：经营与财务特征（8 个子主题）

同一 `topic_key` 跨不同报告期持续维护一条主题记忆，不按年度机械拆成多条孤立 Memory；正文保留必要的跨期时间线。优先级沿用已讨论的 P0/P1 设置。

| `topic_key` | 子主题 | 内容范围 | 优先级 |
|---|---|---|---|
| `revenue_performance` | 收入规模与增长 | 营业收入规模、增长/下降及显著变化 | P0 |
| `revenue_composition` | 收入结构与业务贡献 | 不同业务板块收入构成及主要贡献变化 | P0 |
| `profitability` | 盈利能力 | 毛利率、净利率、利润水平及盈利变化特征 | P0 |
| `cash_flow` | 现金流与资金状况 | 经营现金流、收付款及资金状况的关键特征 | P0 |
| `financial_health` | 财务结构与偿债能力 | 资产负债结构、杠杆、偿债及流动性特征 | P0 |
| `operating_efficiency` | 运营效率 | 周转效率、产能利用、运营效率及变化 | P1 |
| `concentration_dependence` | 客户与供应商集中度 | 客户/供应商集中情况及依赖程度变化 | P0 |
| `rd_investment` | 研发与资本投入 | 研发投入、资本性支出及重要投入方向 | P1 |

普通财务明细不因出现于年报就自动成为长期记忆；只保留能解释企业经营状况、变化或风险特征的关键指标及趋势。单期数据不得直接推广为长期趋势。

#### 2.2.4 第三类：重大事件（10 个事件主题）

一件独立重大事件对应一条 Memory；同一事件后续进展更新原记忆，不同事件分别保存。重大事件与持续跟踪事项独立建模，需要时通过 `related_memory_ids` 关联。当前未为本类设置 P0/P1 优先级。

| `topic_key` | 子主题 | 内容范围 |
|---|---|---|
| `ownership_control_change` | 股权与控制权变更 | 股权转让、增资、控制权变更及重要股东变化 |
| `major_restructuring` | 重大资产重组 | 重大资产收购、出售、重组及相关交易安排 |
| `business_strategy_change` | 重大业务与战略变化 | 主营业务调整、业务转型、重大投资或战略变化 |
| `capital_market_event` | 资本市场事件 | IPO、上市、再融资、退市及其他重要资本市场事项 |
| `financial_accounting_event` | 财务与会计重大事项 | 会计差错更正、财务报告重大调整及重要会计事项 |
| `regulatory_legal_event` | 监管与法律事件 | 监管措施、行政处罚、立案调查、诉讼仲裁等 |
| `governance_personnel_event` | 公司治理与管理层变动 | 董监高变动、治理结构调整及重要人事事件 |
| `operation_safety_event` | 生产经营与安全事件 | 停产、事故、安全环保、质量及重大经营中断 |
| `major_contract_project` | 重大合同与项目 | 重大订单、合同签署/变更/终止及重点项目进展 |
| `other_material_event` | 其他重大事件 | 不属于以上主题但对企业有长期影响的重大事项 |

#### 2.2.5 第四类：持续跟踪事项（当前 7 个候选子主题）

| `topic_key` | 子主题 | 内容范围 |
|---|---|---|
| `regulatory_attention` | 监管关注事项 | 监管部门提出的关注问题、问询及后续关注方向 |
| `financial_accounting_followup` | 财务与会计跟踪 | 财务异常、会计处理、收入确认等需要持续核查的问题 |
| `business_operation_followup` | 经营业务跟踪 | 客户、供应商、生产、销售及业务持续性等问题 |
| `legal_compliance_followup` | 法律与合规跟踪 | 诉讼、仲裁、合规整改及法律风险事项 |
| `commitment_rectification` | 承诺与整改跟踪 | 监管要求、公开承诺、整改措施及完成情况 |
| `major_project_followup` | 重大项目跟踪 | 重大合同、项目执行、交付及后续履约情况 |
| `other_tracking` | 其他持续跟踪事项 | 不属于以上主题但需要跨阶段持续关注的问题 |

以上 7 个 `topic_key` 为当前讨论形成的候选字典；业务分类及竞争性假设保存原则已确认，具体子主题清单仍需双方在共享 Schema 定稿时最终锁定。

持续跟踪事项正文可组织事项背景、关注点、证据、企业回复、核查进展、当前状态、后续动作及相关判断。**竞争性风险假设仅在原始资料、人工记录或审查材料中已经明确提出且有来源时保存；LLM 不得自行创造风险假设，也不得把假设写成已证实风险。**若材料同时记录正常经营解释与风险解释，应分别保留其提出主体、依据和待验证状态，不强行裁决。

#### 2.2.6 第五类：历史审查与工作记录（6 个子主题）

| `topic_key` | 子主题 | 内容范围 |
|---|---|---|
| `review_opinion` | 审查意见与关注点 | 审查人员提出的重要问题、审查意见和关注方向 |
| `review_activity` | 核查工作与过程 | 实际开展的核查工作、方法和处理过程 |
| `verification_result` | 核查结果与发现 | 核查发现、证据核验结果及问题解释情况 |
| `review_conclusion` | 审查结论与判断 | 阶段性/最终结论及其依据 |
| `human_feedback` | 人工反馈与意见修正 | 人工提出的意见、采纳/部分采纳/未采纳/待定情况及处理理由 |
| `followup_action` | 后续工作任务 | 历史审查形成的待办事项、后续核查要求和工作安排 |

一条 Memory 围绕一项具有独立业务意义的审查工作或核查任务组织。同一工作中的意见、过程、结果、反馈和后续安排尽量放在同一条记忆中，不把普通操作日志或全部对话写入长期记忆。`human_feedback` 只保存具有长期复用价值的反馈；可记录提出者、原始意见、处理结果、理由、修正后的结论、依据及后续验证情况。意见状态可表达为 `accepted / partially_accepted / rejected / pending`，该状态属于正文中的业务记录，不要求新增独立决策表。

#### 2.2.7 第六类：企业综合观察（派生分析，不设 topic_key）

企业综合观察基于前五类正式记忆按需生成，分析维度为：

- `business_development`：企业业务与战略发展；
- `operating_financial_trends`：经营与财务趋势；
- `major_events_impact`：重大事件及其影响；
- `key_concerns`：主要关注问题与风险特征；
- `historical_review_insights`：历史审查与工作经验；
- `overall_observation`：整体观察结论。

以上是综合分析结果的组织维度，不是 `topic_key`，不建立独立 Memory，不写入正式 `memories` 表，也不触发 Memory Update。结果应列明所使用的 `memory_id + version`、信息截止时间和信息缺口；不能创造新事实、自动创建风险记忆或修改风险状态。

#### 2.2.8 `memory_type` 映射规则

| `memory_category` | `memory_type` | 说明 |
|---|---|---|
| `company_profile` | `company_fact` | 企业基础事实及有依据的主题级认知 |
| `financial_characteristics` | `company_fact` | 经营与财务特征及跨期变化 |
| `major_event` | `event` | 独立重大事件 |
| `tracking_issue` | `regulatory_issue` 或 `risk` | 一般持续跟踪事项使用 `regulatory_issue`；只有独立维护的风险对象才使用 `risk` |
| `review_record` | `review_record` | 历史审查与工作记录 |
| `company_synthesis` | 不适用 | 派生结果，不是正式 Memory |

`memory_type` 由程序依据 `memory_category`、`topic_key` 和业务规则映射并校验，不让 LLM 任意组合。

### 2.3 长期价值、记忆粒度与时间设计

长期记忆保存的是可独立检索、可持续更新、对后续企业研究有复用价值的主题认知，不是原始文档副本，也不是每个数字或句子的集合。

| 业务分类 | 正式记忆粒度 | 新信息进入后的组织方式 |
|---|---|---|
| 企业基础画像 | 一个稳定子主题一条 Memory | 同一主题补充或修正原记忆；必要时用 `effective_from/effective_to` 表示适用区间 |
| 经营与财务特征 | 一个 `topic_key` 一条跨期 Memory | 同主题跨报告期追加时间线并更新当前概括，不按年度拆成孤立记忆 |
| 重大事件 | 一件独立事件一条 Memory | 同一事件的后续进展更新原记忆；不同事件分别 ADD |
| 持续跟踪事项 | 原则上一个独立跟踪事项一条 Memory | 新回复、证据、核查进展和状态变化更新同一事项；与起始重大事件通过 `related_memory_ids` 关联 |
| 历史审查与工作记录 | 一项独立审查/核查工作一条 Memory | 同一工作中的过程、结论、反馈和后续安排合并维护；不同工作分别保存 |
| 企业综合观察 | 按需生成的企业级分析结果 | 不写入正式记忆；基于最新有效记忆重新生成 |

不绝对禁止数值。具有身份识别或解释意义的关键比例、金额、指标可以保留，但应注明单位、适用期间和来源。第二类按 `topic_key` 跨期维护，正文应保留必要的历史值与时间线，不能只留下最新数字。第一类使用 `effective_from/effective_to` 表示事实适用期间；第二类使用 `report_periods` 表示覆盖的报告期；第三类使用 `event_time`；第四类如启用结构化跟踪状态，需记录 `status_as_of`；第五类可记录 `work_time`。系统记录时间统一由程序生成，不由 LLM 推断。

`profile.md` 是正式记忆的结构化总览视图；企业综合观察是跨类别的分析判断。二者均为派生结果，但目的不同，不得混为一套权威记忆。

### 2.4 来源原则

年报和招股书用于身份、业务、经营模式等事实；公告用于重要变化；问询函及回复函用于业务解释（区分提问与公司主张）；研究资料用于外部分析（明确归属）；用户提供的信息用于补充及纠错。企业原始资料与真人对话两路均可直接进入提取流程，不强制文档转对话。合成对话可保留为研究过程，但须回溯其原始资料，不得视为独立证据。AI 先前回答不能单独支持企业事实。来源记录指向证据，不表示披露中的每一项主张均为客观真相。

## 3. 系统总体架构

```mermaid
flowchart TD
    A[企业资料] --> B[解析与分块]
    C[真实对话] --> D[Context Markdown]
    B --> E[Documents 与 Chunk]
    D --> F[LLM 直接识别长期价值信息]
    E --> F
    F --> G[按六类分类与 topic_key 生成主题级 Markdown 候选]
    G --> H[Update Retrieval]
    H --> I[新旧记忆比较与证据校验]
    I -->|通过| J[统一 Memory Writer]
    I -->|失败或待确认| K[记录原因]
    J --> L[Memory Markdown]
    J --> M[SQLite 元数据、版本、FTS5、向量]
    L --> N[企业画像 Profile]
    C --> O[Read Retrieval]
    M --> H
    M --> O
    L --> O
    N --> O
    O --> P[读取正文、按需证据回溯]
    P --> S[按需生成企业综合观察]
    S --> Q[构建 Agent 上下文]
    Q --> R[企业研究问答]
    R --> D
```

职责边界：Extraction 直接生成主题级候选 Memory，不输出原子事实列表且不直接写库；Retrieval 只读并返回候选及证据；Update 生成变更建议；Storage/Writer 是正式记忆唯一写入入口；Profile 从当前已发布记忆生成；企业综合观察按需读取前五类记忆生成，不回写正式 Memory；Agent 只通过授权接口获取上下文。LLM 不能直接执行任意 SQL 或读写任意路径。

## 4. 记忆提取模块（Memory Extraction）

### 4.1 输入与预处理

支持企业资料（PDF、Word、Excel 或已解析 Markdown）、结构化企业基础信息和真实对话。企业 ID 从业务系统传入且经授权校验，不由 LLM 推断。文档类型使用元数据和规则判断，未知类型可由 LLM 在允许枚举内辅助分类。原件不修改；解析 Markdown 保留章节、页码（可得时）、原文顺序；表格保留表头与单位。对话保留角色、顺序、会话 ID、消息 ID 及证据引用。解析失败不产生正式记忆。

按章节/段落切分 Chunk；超长段落按 tokenizer 长度分块，保留表头、上下文和原始位置；建议初始 400–600 tokens、重叠约 50–80 tokens，按模型输入限制调整。Chunk ID 一经引用不得因重新解析而指向不同内容；重切分生成新 ID 和新序号，旧证据继续可回溯；常规资料召回按当前解析结果选择，历史引用仍可精确读取。首版不要求实现重新分块管理界面。以公司 ID 和原文件哈希识别重复导入；同一来源的重复处理必须幂等。

### 4.2 提取与主题级候选生成流程

1. 输入分类及持久化原件/上下文，获取不可变来源 ID；企业 ID 由可信业务系统提供。
2. 文档完整解析并按章节/段落切分。Chunk 是解析和模型输入管理单位，不是要写入长期记忆的原子事实。
3. LLM 阅读本次资料的完整可用内容（必要时分批处理 Chunk 并汇总），主动识别其中值得长期保存的企业信息；提取不受当前用户问题限制，但也不要求把所有事实写入记忆。
4. LLM 按 `memory_category + topic_key` 归类，并直接生成主题级 Markdown 候选。候选应表达完整、可理解的主题认知，必要时包含时间线、关键变化、限定条件和来源标记。
5. 程序校验企业归属、分类枚举、必需字段、来源引用存在性、来源企业归属及时间格式。`candidate_id`、`company_id`、正式 `memory_id`、版本和状态由程序提供或生成。
6. 对主题级候选进行批次内去重，并通过 Update Retrieval 匹配已有记忆。去重与匹配在 Memory 层面进行，不建立独立原子事实库。
7. 生成候选 JSON，交给 Memory Update；Extraction 不赋予正式版本、不直接写入 `memories`，也不生成 `claims` 数组。

### 4.3 统一候选记忆契约

以下为建议接口格式（JSON 示例为虚构资料）。`body` 是主题级 Markdown；`source_refs` 是该记忆涉及的来源引用集合。正文中的 `[S1]` 等标记必须能映射到 `source_refs`，但不要求把正文拆成原子 `claims`。

```json
{
  "candidate_id": "cand_example_001",
  "company_id": "cmp_001",
  "memory_category": "financial_characteristics",
  "memory_type": "company_fact",
  "topic_key": "profitability",
  "title": "盈利能力及跨期变化",
  "body": "## 当前认知\n企业盈利能力近年有所承压，具体变化需结合报告期观察。[S1][S2]\n\n## 跨期变化\n| 报告期 | 关键表现 |\n|---|---|\n| 2024 | …… | [S1]\n| 2025 | …… | [S2]\n\n## 限定与信息缺口\n当前材料尚不足以判断变化是否持续。",
  "source_refs": [
    {"type":"document_chunk","document_id":"doc_001","chunk_id":"chk_015"},
    {"type":"document_chunk","document_id":"doc_002","chunk_id":"chk_031"}
  ],
  "report_periods": ["2024", "2025"],
  "effective_from": null,
  "effective_to": null,
  "event_time": null,
  "related_memory_ids": []
}
```

**字段规则：**

- 必需：`candidate_id`、`company_id`、`memory_category`、`memory_type`、`topic_key`、`title`、`body`、`source_refs`。
- `candidate_id` 与 `company_id` 由程序/可信运行时提供；`memory_type` 由程序按映射规则确定并校验。
- `subject_key`、`effective_from`、`effective_to`、`report_periods`、`event_time`、`related_memory_ids`、`tracking_status`、`status_as_of`、`risk_status`、`work_time` 按类别选填。
- `topic_key` 必须来自对应 `memory_category` 的主题字典；第六类综合观察不生成候选 Memory，因此没有 `topic_key`。
- `source_refs` 至少包含一条真实、可定位且属于目标企业的来源。来源可以是 `document_chunk` 或 `context_message`；LLM 只能引用输入中已提供的来源 ID。
- 不使用 `claims`、`evidence_quote`、独立原子事实数组或原子事实数据库。重要判断在 Markdown 正文中与其来源关联，并明确区分事实、企业主张、外部观点、人工意见、计划和待验证假设。
- `related_memory_ids` 只能引用 Update Retrieval 返回的真实旧记忆 ID，不能由 LLM 编造。
- 正式的 `memory_id`、`version`、`verification_status`、`lifecycle_status`、`risk_status`（适用时）、`created_at`、`updated_at` 由程序及写入规则确定。

### 4.4 Prompt 与 Schema 约束

本阶段先固定 Prompt 的职责和输出结构，具体逐类 Prompt 文案可在 Schema 定稿后单独完善。通用提取指令至少包含：

```text
任务：从指定企业的完整资料或真实对话中，识别值得长期保存的企业信息。
不要只回答当前用户问题；应检查本次输入中所有与企业长期认知有关的内容。
不要把所有事实都写入长期记忆；只保留有长期价值、可复用且有来源的信息。
不要输出原子事实列表、claims 数组或逐条 evidence_quote；直接按指定 memory_category 和 topic_key 生成主题级 Markdown。
区分客观事实、企业单方主张、外部观点、人工判断、计划和待验证假设；保留提出主体及限定条件。
竞争性风险假设仅在输入资料/人工记录已经明确提出且有来源时记录，不得自行创造或把假设升级为事实。
所有重要内容必须关联输入中真实存在的 source_refs；没有依据的信息不生成。
只使用给定分类字典和 Schema；不确定的类别、时间或状态保持未知，不猜测。
输出符合指定 JSON Schema 的候选记忆，不输出额外解释。
```

程序采用 JSON Schema 或等价运行时校验（如 Zod）；必填字段、类型、枚举、数组及长度均需验证，未知字段拒绝或明确剥离。Schema 校验不等于语义校验；来源证据与生成内容不一致时，拒绝该候选或标记待确认，不自动发布。模型失败有限重试（建议最多 2 次），仅重处理失败 Chunk/主题；记录原因，不让整个批次无声丢失。

**类别专属正文建议：**企业基础画像按身份/股权/业务等主题组织；经营财务特征保留跨期时间线；重大事件记录事件时间、参与主体、经过和结果；持续跟踪事项记录背景、关注点、证据、回复、进展、状态及有来源的假设；历史审查记录保存工作过程、核查结论和重要人工反馈。第六类综合观察不走本提取流程。

## 5. 记忆读取模块（Memory Retrieval）

### 5.1 双模式及职责

| | Read Retrieval | Update Retrieval |
|---|---|---|
| 输入 | 用户问题、可信企业 ID、相关近期对话 | 已校验候选记忆 |
| 目标 | 找到有助于企业问答的记忆 | 找到可能被新信息补充、修正或影响的旧记忆 |
| 策略 | 当前有效、时间适用、主题相关 | 精确定位优先，广泛召回同主题/主体及历史记录 |
| 输出 | 正文、版本、来源、核验状态及匹配原因 | 旧正文、版本、相关历史快照、来源及匹配原因 |
| 禁止 | 把旧/争议记忆无条件当成当前事实 | 仅凭相似度认定同一事实或直接写库 |

### 5.2 查询条件生成

业务参数（公司 ID、权限、mode、可信 memory_id）优先；正则和上下文规则识别日期、报告期、明确 ID；词典映射主题、记忆类型及状态，处理否定、同义词和多条件。LLM 只补充复杂语义、指代消解及查询扩展；不生成 SQL，不修改可信参数，不自主放宽硬约束。不强制采用固定查询意图全集；只需能区分整体画像、具体主题、历史时间点等必要执行路径。Update 请求直接复用候选 JSON，通常不再调用 LLM 解析。

```json
{
  "mode": "read",
  "company_id": "cmp_001",
  "query_text": "公司如何盈利，主要业务是什么？",
  "hard_filters": {"company_id":"cmp_001"},
  "conditional_filters": {"lifecycle_status":["active"]},
  "soft_filters": {"topic_keys":["business_model","main_business","products_services"]},
  "as_of": null,
  "read_scope": "focused"
}
```

`as_of` 是历史信息可用截止时间；`report_periods` 是一条跨期主题记忆覆盖的业务期间集合，两者不能混淆。`read_scope` 建议为 `focused | profile | history | synthesis`，是程序路由字段，不限制 LLM 对实际问题的理解。校验器将用户明确条件与推测偏好分开保存（建议保留 `origin` 与 `explicit` 标记用于降级）。可信业务身份/权限优先于模型；当用户明确条件冲突或身份不明确时停止对应查询并提示，不能静默替换公司或丢弃明确限制。

### 5.3 元数据过滤规则

硬过滤在所有路径强制执行；条件过滤仅在明确意图或模式默认规则适用时加入 SQL；软过滤仅用于查询扩展/排序，不能直接排除候选。

| 字段/规则 | Read | Update |
|---|---|---|
| company_id、授权范围 | 硬过滤 | 硬过滤 |
| 信息可用时间及版本 | 当前已发布版本或截止前最后发布版本 | 仅本次操作前已发布版本；返回相关历史 |
| memory_id | 明确指定时精确查询 | 可信目标优先，校验后强制保留 |
| memory_category | 明确限定类别时条件过滤；一般为软偏好 | 候选类别优先，用于缩小同类旧记忆范围 |
| topic_key | 明确限定主题时条件过滤；一般为软偏好 | 可信目标主题优先，语义召回可补充跨主题候选 |
| subject_key | 明确实体时条件过滤 | 作为同一对象匹配依据，不因缺失而排除 |
| lifecycle_status | 当前查询默认 active；历史/纠错查询按意图 | active 与 invalidated 均可参与，不恢复失效事实 |
| verification_status | 明确要求已核实信息时过滤；其他情况分组标注 | 不限制，保留争议与未核实信息 |
| memory_type | 用户明确要求时条件过滤；其他情况软偏好 | 按类别映射优先，不排除必要的关联类型 |
| tracking_status / risk_status | 明确查询事项进度/风险状态时条件过滤；否则仅作分组展示 | 仅在对应记忆类型/类别适用时参与判断 |
| report_periods、event_time | 明确业务时间时条件过滤；跨期主题按覆盖报告期判断 | 辅助同一事实或演进判断，默认不限年份 |
| title、source_refs、updated_at | 软偏好；仅当前状态查询可参考更新时间 | 主题/来源重合辅助比较，不以更新时间决定同一性 |

`risk_status` 仅用于 `memory_type=risk`；`tracking_status`（若最终确认启用）用于持续跟踪事项的办理进度。二者不能与 `verification_status` 或 `lifecycle_status` 混为一个状态。`issue_id` 不作为必需字段，事项身份由 Memory ID、主题、主体、正文和关联关系共同表达。

SQLite 使用 B-tree 复合索引、参数化 WHERE/JOIN 动态查询。字段名和操作符由白名单决定，值使用绑定参数，权限不由客户端 JSON 直接决定。例：

```sql
SELECT memory_id, version, file_path, topic_key
FROM memories
WHERE company_id = :company_id
  AND lifecycle_status = 'active';
```

应用层可按合法的明确条件增加 `AND topic_key IN (...)` 等子句。关键词与向量两路共用同一候选集合，并在 Top-K 截断前完成过滤。明确 ID 的候选不可被普通 Top-K 挤掉。Query Parser、Filter Builder、SQL 执行分别单元测试。

### 5.4 混合召回与排序算法（保持原汇报文档选型）

| 环节 | 算法/模型 | 实现要求 |
|---|---|---|
| Embedding | Qwen3-Embedding-0.6B | 固定模型版本、编码模板和维度；查询与文档按模型约定编码 |
| 相似度 | L2 归一化 + 内积 | 等价于单位向量余弦相似度；拒绝零向量、NaN、维度不符 |
| 向量召回 | Exact Search | 仅扫描已过滤候选向量，返回真实分数排序 Top-K，不部署 ANN 索引 |
| 关键词 | SQLite FTS5 + BM25 | 中文分词预处理，查询与索引使用一致词法策略；BM25 分数升序 |
| 融合 | RRF | 以 (memory_id, version) 去重融合，不直接相加原始分数 |
| 重排序 | BGE-reranker-v2-m3（可配置）+ 业务规则 | 仅对少量融合候选做 Cross-Encoder；可关闭或超时降级为 RRF |

记忆的向量化输入使用 `title + topic label + body`，不直接编码路径、ID 或版本；必要的时间/主体语义留在正文。文档以 Chunk 作为向量化单位。新增或向量化文本变更时预计算并持久化向量，查询时只计算查询向量。固定 `embedding_model`（包括实际版本）、`embedding_dim`、`input_hash`；只有输入不变时才允许复用旧向量并绑定新记忆版本。向量 BLOB 使用 float32 little-endian；长度必须等于维度×4。模型维度以配置和启动探测为准，不把未经验证的维度写死。查询编码与存储编码模板版本纳入输入哈希或模型标识。模型、维度和版本不一致的向量不进入计算。

余弦相似度：`cos(q,m) = dot(q,m) / (norm(q)*norm(m))`，归一化后直接计算内积。Exact Search 计算全部合法候选分数，按分数降序、ID 作为稳定平局规则，复杂度 O(Nd)。首版无需额外向量数据库。

FTS5 索引来自正文标题、主题及分词后的文本；程序生成安全 MATCH 表达式（绑定参数仍需转义 FTS 语法），避免将原始用户文本直接当作 MATCH 语法。中文分词使用轻量词典/分词器，含企业名称、产品和行业词；具体包需依据现有环境选择。检索结果仅保留合法 ID/版本。

RRF：`score(m) = Σ 1/(k+rank_i(m))`，排名从 1 开始，未召回的分支贡献 0。两路初始等权，`k=60` 为建议值。候选融合后按得分降序稳定排序。精确命中另行保留；Cross-Encoder 启用时读取候选 Markdown（历史用快照），以 Query–Memory 文本对排序。业务主题偏好、信息时间适用性、来源与核验状态作为业务规则；不使用不透明加权分数来抵消权限、时间、版本约束。语义得分不是事实置信度或同一事实概率。

建议配置（非已测性能）：

```json
{
  "vector_top_k": 30,
  "keyword_top_k": 30,
  "rrf_k": 60,
  "rerank_enabled": false,
  "rerank_top_k": 20,
  "read_top_k": 5,
  "update_top_k": 10,
  "max_filter_relaxations": 2,
  "max_query_expansions": 1
}
```

首版跑通 RRF 与业务排序后，再实测启用 BGE-reranker-v2-m3；整体画像、明确列举全部结果、精确匹配及必要历史补充不受普通 Top-K 限制。相关性阈值通过本业务标注数据确定，不能凭空固定为 0.8 等数值。

### 5.5 三条读取路径

- 普通主题问题：过滤 → 混合召回 → RRF → 可选重排序 → Markdown 正文 → 按需补充相邻主题及原始证据。
- 全面了解企业：直接读取通过校验且未过期的 `profile.md`，或按类别和主题查询当前有效记忆生成完整企业总览；未知维度明确标注，不将覆盖率误认为所有信息都已知。
- 更新匹配：可信 memory_id 或 topic_key 精确候选优先，结合类别、主题、主体、时间、来源和语义寻找旧记忆；保留失效/争议记录及相关历史供 Update 比较，不能自动执行更新。
- 企业综合观察：仅在用户提出整体趋势、综合风险特征等问题时，读取前五类相关正式记忆，按需生成带来源记忆版本清单的综合分析；不写入正式 Memory。

### 5.6 Markdown 读取与证据回溯

候选携带 `memory_id, version, file_path`。程序将相对路径安全解析至 data 根目录，读取 UTF-8 Markdown，解析 YAML Frontmatter 与正文；校验公司、ID、版本及内容哈希。失败不将不一致正文交给 Agent，进入恢复/降级。正文是记忆本体，向量及 FTS 文本只是派生索引。通过 `source_refs` 关联 `document_chunks → documents → 原始文件/解析 Markdown` 或 `contexts → context Markdown → message_id`，必要时展示页码与原文片段。普通问题按需回溯，关键事实、争议、最新变化及用户要求证据时必须获取对应来源；无法回溯时注明，不将缺证据的结论视为已核实。

### 5.7 历史时间点查询

遵循此前确认的简化时间方案：`memories.updated_at` 为当前正式版本发布时间；`memory_events.changed_at` 为该版本正式发布时间；重建向量或 FTS 不改变二者，暂不新增重复的 `known_at`。时间统一 UTC，用户指定日期按业务时区解析为截止边界。业务 `event_time` 可保存原始精度；`report_periods` 按标准报告期格式保存，不混用披露日期。

对于截至某日系统掌握的认知：先在 `memory_events` 中选取截止时间内每条记忆最后一个正式版本，再基于快照元数据筛选状态和主题。不能先按当前 active 或当前更新时间过滤后再找历史。SQL 示例：

```sql
WITH ranked AS (
  SELECT e.*, ROW_NUMBER() OVER (
    PARTITION BY e.memory_id ORDER BY e.changed_at DESC, e.to_version DESC
  ) AS rn
  FROM memory_events e JOIN memories m ON m.memory_id=e.memory_id
  WHERE m.company_id=:company_id AND e.changed_at<=:as_of
)
SELECT * FROM ranked WHERE rn=1;
```

历史正文取 `snapshot_json`；历史向量须匹配对应版本及哈希；没有时可按需生成、缓存或使用该快照文本的确定性关键词匹配降级，不能用当前向量/当前 FTS 冒充历史。历史证据同样不得引入截止后才可用的信息。查询 2025 年度业务情况则按报告期或事件时间查找，允许使用之后披露但描述 2025 年的资料（除非另有 as_of 约束）。仅有混合报告期的主题记忆不能被当成整份内容都属于指定期间；需回溯具体断言或返回未知。

### 5.8 过滤失败与候选不足

| 情况 | 确定性处理 |
|---|---|
| 公司/权限或明确条件非法 | 停止查询，返回 INVALID_INPUT/FORBIDDEN |
| 数据库或文件读取异常 | 记录错误，有限重试；不得当作无记忆 |
| 精确 ID 不存在 | 明确提示；Update 可另行提供相关候选，不伪称精确命中 |
| 候选为空或质量不足 | 只放宽非明确的推测性限制；取消软偏好，词典扩展并有限扩大召回 |
| 向量缺失/过期 | 标记索引不完整，使用有效 FTS5、精确匹配或受控正文扫描 |
| Read 仍不足 | 检索授权范围内的 Documents，按来源回溯 Context；区分资料与记忆，仍不足则返回缺失 |
| Update 仍不足 | 检查同主题、主体、来源及历史；返回 NO_MATCH 或 PARTIAL，交给更新模块判断，不自动 ADD |

降级全程继承公司、权限、截止时间、版本以及用户明确限定条件。候选不足按任务覆盖度和相关性判断，不只按数量；查询一个准确事实不必凑满 Top-K。返回 `OK | NO_MATCH | PARTIAL | ERROR` 等可区分状态与原因，记录召回数量、放宽条件和降级路径，防止把错误当成无数据。

## 6. 记忆写入与更新（Memory Update）

### 6.1 操作流程

候选校验 → Update Retrieval → 读取旧记忆及必要快照 → 按 `memory_category + topic_key + subject_key + 时间 + 来源` 比较新旧记忆 → LLM 生成结构化操作建议 → 程序检查证据、版本和操作约束 → Memory Writer 正式写入 → 同步索引 → 使 `profile.md` 失效/重建。企业综合观察不参与写入更新。

```mermaid
flowchart TD
    A[主题级候选 Memory] --> B[Update Retrieval]
    B --> C[比较新旧记忆与来源]
    C --> D{关系判断}
    D -->|新主题/新事件/新事项| E[ADD]
    D -->|补充/细化/跨期演进/纠错/状态变化| F[UPDATE]
    D -->|矛盾证据暂不可裁决| G[FLAG_DISPUTE]
    D -->|重复或低价值| H[SKIP]
    D -->|有依据证明错误或失效| I[INVALIDATE]
    E & F & G & I --> J[程序校验、版本检查]
    J -->|通过| K[写入 Markdown、历史与索引]
    J -->|失败| L[记录原因，不覆盖旧版本]
```

### 6.2 五种核心操作与类别专属规则

| action | subtype / 场景 | 条件及结果 |
|---|---|---|
| `ADD` | `new` | 新的独立主题、重大事件、持续跟踪事项或历史工作记录；创建新 `memory_id`，V1 |
| `SKIP` | `duplicate` / `low_value` | 完全重复或无长期价值；不改变版本，不写正式变更事件 |
| `UPDATE` | `corroborate` | 同一记忆获得新的独立证据支持；保留原有有效内容 |
| `UPDATE` | `refine` | 同一记忆获得更准确/完整的细节；只修改相关部分 |
| `UPDATE` | `evolve` | 同一主题跨期变化；保留历史时间线并更新当前认知 |
| `UPDATE` | `correct` | 有可靠更正依据；修正原认知并记录更正来源 |
| `UPDATE` | `status_change` | 持续跟踪事项进度或独立风险状态发生有依据的变化 |
| `FLAG_DISPUTE` | `conflict` | 同一主体/事项/适用期间存在无法裁决的矛盾证据；保留双方来源和差异，不强行覆盖 |
| `INVALIDATE` | `invalid` | 可靠依据证明原记忆错误、撤回或不再适合作为当前认知；保留历史，不物理删除 |

类别专属约束：

- **企业基础画像：**同一 `topic_key` 的企业认知补充或修正原记忆；有明确适用起止时间时维护 `effective_from/effective_to`。
- **经营与财务特征：**同一 `topic_key` 跨期维护一条 Memory，新增报告期使用 `UPDATE/evolve`；不能把单期数据写成长期趋势。
- **重大事件：**一件事件一条 Memory；同一事件进展更新原记忆，不同事件分别 ADD；与持续跟踪事项通过 `related_memory_ids` 关联。
- **持续跟踪事项：**同一事项的企业回复、核查证据、进度和状态变化更新原记忆；竞争性风险假设只保存已有且有来源的假设，不由 LLM 自行提出。
- **历史审查与工作记录：**同一独立工作过程的结论、重要反馈和后续安排更新原记忆；不同审查工作分别保存。`human_feedback` 记录采纳、部分采纳、未采纳或待定意见及处理理由，但不保存全部对话。
- **企业综合观察：**不执行 ADD/UPDATE/FLAG_DISPUTE/INVALIDATE，不进入 Memory Writer。

状态维度必须分开：`lifecycle_status` 表示记忆是否仍有效；`verification_status` 表示信息核验情况；`risk_status` 仅用于独立风险记忆；`tracking_status` 如启用则表示跟踪事项的办理进度。企业声称风险解决，不自动等于风险已核验解决。

### 6.3 更新建议契约及 Prompt

```json
{
  "action": "UPDATE",
  "subtype": "evolve",
  "target_memory_id": "mem_001",
  "expected_version": 2,
  "proposed_memory": {
    "memory_category": "financial_characteristics",
    "memory_type": "company_fact",
    "topic_key": "profitability",
    "title": "盈利能力及跨期变化",
    "body": "## 当前认知\n……\n\n## 跨期变化\n……",
    "source_refs": [
      {"type":"document_chunk","document_id":"doc_002","chunk_id":"chk_031"}
    ],
    "report_periods": ["2024", "2025"]
  },
  "change_reason": "补充 2025 报告期信息并更新跨期趋势描述",
  "evidence_refs": [
    {"type":"document_chunk","document_id":"doc_002","chunk_id":"chk_031"}
  ]
}
```

`ADD` 的目标 ID 和期望版本为空，程序生成新 ID；`UPDATE`、`FLAG_DISPUTE`、`INVALIDATE` 必须携带已检索到的目标 ID 和期望版本；`SKIP` 不写入。`proposed_memory` 对更新操作应包含完整更新后正文及全部仍适用来源。`INVALIDATE` 保留旧正文并记录原因及证据。更新建议须经过运行时 Schema 校验；状态只能由程序按证据规则确认，不能接受 LLM 无依据直接设置为 `verified` 或 `resolved`。

```text
任务：比较新生成的主题级候选 Memory 与同一企业的已有记忆。
先比较 memory_category、topic_key、主体、适用时间、来源和正文含义；语义相似不代表同一记忆。
按 ADD、SKIP、UPDATE、FLAG_DISPUTE、INVALIDATE 五种操作选择结果；UPDATE 仅使用 corroborate/refine/evolve/correct/status_change 子类型。
保留仍成立的旧内容、历史时间线、重要人工反馈和来源；不能因文件较新就自动覆盖较新的业务状态。
冲突无法解决时保留双方陈述及来源；风险假设不得脱离来源单独生成。
只能使用输入候选及检索返回的旧记忆 ID、版本和来源 ID；无证据不覆盖。
输出指定 JSON Schema，禁止直接执行写入。
```

### 6.4 写入约束

程序验证主体授权、目标版本、操作合法性、来源存在与归属、正文 Schema、类别与主题映射及 ID 路径。所有正式变更递增版本（ADD 为 1）；`memory_events` 记录操作、子类型、变更前后快照、理由、证据、操作者及正式发布时间；SKIP 不写正式变更事件。并发变更按公司/记忆串行化，使用 expected_version 乐观校验，冲突返回重新检索与比较。索引失效或检索 ERROR/PARTIAL 不能当作没有旧记忆而直接 ADD。

## 7. 存储架构（Memory Storage）

### 7.1 目录与权威边界

```text
data/
├── memory.db
├── companies/
│   └── {company_id}/
│       ├── documents/
│       │   ├── originals/{document_id}.{ext}
│       │   └── parsed/{document_id}.md
│       ├── contexts/{context_id}.md
│       ├── memories/{memory_id}.md
│       └── profile.md
└── users/{user_id}/                 # 仅结构预留
    ├── contexts/
    └── memories/
```

| 存储位置 | 内容与权威边界 |
|---|---|
| documents/originals | 原始企业材料，保真，不覆盖已引用的原件 |
| documents/parsed | 完整解析文本及定位标记；原件仍为最终证据 |
| contexts | 完整企业研究对话、角色、消息和来源；追加为主 |
| memories | 前五类当前已发布记忆的权威正文与 YAML 元数据；一条 Memory 一个 Markdown |
| profile.md | 汇总前五类已发布记忆的结构化总览视图，可重建，不作为独立证据或写入入口 |
| company synthesis | 按需生成的综合分析结果；默认仅在当前请求上下文中使用，不作为正式记忆存储 |
| SQLite | 企业与文档身份、文件定位、元数据投影、历史快照及派生检索索引 |

一条 Memory 对应一个 Markdown；SQLite `memories` 不重复维护当前正文，`memory_events.snapshot_json` 维护版本快照，FTS5 与 Embedding 均为可重建索引。通过 `memory_id + version` 关联索引，通过 `file_path` 精确定位文件，通过 `source_refs` 回溯来源。所有路径相对于 data 根目录保存；禁止绝对路径、路径穿越及越权符号链接。

### 7.2 Markdown 规范

统一 UTF-8、YAML Frontmatter + Markdown Body，由程序序列化和解析（TypeScript 可用 gray-matter）。YAML 使用安全解析模式、不允许执行自定义标签。`memory_category`、`memory_type`、`topic_key`、状态、时间和来源均与 SQLite 投影一致。

示例（虚构，展示第二类跨期主题记忆）：

```markdown
---
memory_id: mem_001
company_id: cmp_001
memory_category: financial_characteristics
memory_type: company_fact
topic_key: profitability
title: 盈利能力及跨期变化
subject_key: company
lifecycle_status: active
verification_status: verified
report_periods:
  - "2024"
  - "2025"
effective_from: null
effective_to: null
event_time: null
related_memory_ids: []
source_refs:
  - type: document_chunk
    document_id: doc_001
    chunk_id: chk_015
  - type: document_chunk
    document_id: doc_002
    chunk_id: chk_031
version: 1
created_at: "2026-11-25T08:00:00Z"
updated_at: "2026-11-25T08:00:00Z"
---

# 盈利能力及跨期变化

## 当前认知
企业盈利能力近年有所承压，需结合多个报告期判断变化趋势。[S1][S2]

## 跨期变化
| 报告期 | 关键表现 | 来源 |
|---|---|---|
| 2024 | …… | [S1] |
| 2025 | …… | [S2] |

## 限定与信息缺口
现有资料尚不足以判断相关变化是否持续。

## 来源
- [S1] doc_001 / chk_015（对应报告期材料）
- [S2] doc_002 / chk_031（对应报告期材料）
```

类别专属正文可采用不同小节，但必须保持来源标记可解析。第四类如记录竞争性假设，应标明假设提出者、原始来源、支持/反对依据及待验证状态；第五类 `human_feedback` 应记录意见提出者、原始意见、处理结果及理由。不得为凑齐模板而编造内容。`content_hash` 存于 SQLite，定义为正式 Markdown 文件 UTF-8 原始字节的 SHA-256；不把自身哈希写入参与哈希的 Markdown，避免自引用。`input_hash` 单独计算检索输入文本（含规范化/编码模板标识）。

Context 示例（虚构，消息锚点不可在后续追加中改写）：

```markdown
---
context_id: ctx_001
company_id: cmp_001
session_id: sess_001
source_type: real_conversation
created_at: "2026-11-25T08:00:00Z"
updated_at: "2026-11-25T08:00:00Z"
---

<!-- message_id: msg_001 -->
### user
这家公司的主营业务是什么？

<!-- message_id: msg_002 -->
### assistant
根据2025年度报告，公司主要开展工业机器人业务。

来源：doc_001 / chk_015
```

Context 中的真实用户陈述可以作为 `user_claim`；Assistant 的生成内容必须追溯其原始依据，不能被重复提取后升级为 verified。涉及个人偏好时不进入 Company Memory。保留上下文不等于授权跨用户使用，访问范围由业务系统校验。

### 7.3 通用数据规范

- ID 使用 TEXT，程序生成、全局唯一、不可变；建议按 cmp/doc/chk/ctx/mem/evt 前缀区分对象。版本为正整数。
- 系统时间采用 UTC ISO 8601；业务时间允许 YYYY、YYYY-MM、YYYY-MM-DD。`published_at` 与 `report_period` 分离。
- `effective_from/effective_to` 表示事实适用区间；`report_periods` 表示一条跨期主题记忆覆盖的报告期集合；`event_time` 表示重大事件发生时间；`status_as_of` 表示跟踪状态对应的观察时间；`work_time` 表示历史工作实际发生时间。不同时间语义不能混用。
- `source_refs` 是必需的 JSON 数组，写入前运行时校验；来源类型：`document_chunk` 必须包含 document_id、chunk_id；`context_message` 必须包含 context_id、message_id。程序验证引用存在、公司归属、授权和内容定位；旧版本仍应能读到原始来源。页码未知可为空，不猜测。
- `lifecycle_status`: `active / invalidated`；`verification_status`: `unverified / pending / verified / disputed`。`risk_status` 仅适用于 `memory_type=risk`，候选值为 `identified / under_review / resolved / not_substantiated`。
- `tracking_status` 是持续跟踪事项的办理进度字段，和 `risk_status`、`verification_status`、`lifecycle_status` 含义不同。候选枚举为 `pending / in_progress / waiting / monitoring / completed / terminated / unknown`，但该字段是否启用及最终枚举仍需最终确认；未确认前不得在 DDL 中硬编码枚举限制，可在正文记录状态。
- `related_memory_ids` 用于关联重大事件、持续跟踪事项和历史工作记录等；只能引用真实存在且同一企业授权范围内的 Memory。
- `memory_category` 只用于前五类正式记忆；`company_synthesis` 是派生结果，不写入正式 `memories` 表。

### 7.4 SQLite 逻辑 Schema

首版建议保留既有业务表、FTS5 索引和可选向量表，并扩展 `memories` 元数据以支持六类设计。候选记忆仍是临时 JSON 接口，不强制新增人工审批表。若现有工程已经实现 `memory_candidates`，可兼容用于记录待确认项，不要求删除，也不作为正式记忆。下列字段为推荐逻辑 Schema；已存在字段优先采用兼容迁移，禁止直接删除旧字段或生产数据。

| 表 | 字段（PK 主键；FK 外键；? 可空） | 约束/作用 |
|---|---|---|
| companies | company_id TEXT PK, company_name TEXT, aliases_json TEXT, created_at TEXT, updated_at TEXT | 企业身份；别名用于业务系统映射 |
| documents | document_id TEXT PK, company_id TEXT FK, filename TEXT, document_type TEXT, published_at TEXT?, report_period TEXT?, original_path TEXT, parsed_path TEXT?, file_sha256 TEXT, parse_status TEXT, parse_error TEXT?, parser_version TEXT?, uploaded_at TEXT, parsed_at TEXT? | UNIQUE(company_id,file_sha256)；原件与解析文件定位 |
| document_chunks | chunk_id TEXT PK, document_id TEXT FK, chunk_index INTEGER, content TEXT, page_start INTEGER?, page_end INTEGER?, section TEXT?, chunk_hash TEXT | UNIQUE(document_id,chunk_index)；引用后保持内容不可变 |
| contexts | context_id TEXT PK, company_id TEXT FK, session_id TEXT, source_type TEXT, file_path TEXT, created_at TEXT, updated_at TEXT, content_hash TEXT | 文件及消息锚点定位；无独立 messages 表 |
| memories | memory_id TEXT PK, company_id TEXT FK, memory_category TEXT, memory_type TEXT, topic_key TEXT, subject_key TEXT?, title TEXT, file_path TEXT, lifecycle_status TEXT, verification_status TEXT, effective_from TEXT?, effective_to TEXT?, report_periods_json TEXT?, event_time TEXT?, tracking_status TEXT?, status_as_of TEXT?, risk_status TEXT?, work_time TEXT?, related_memory_ids_json TEXT, source_refs_json TEXT, version INTEGER, created_at TEXT, updated_at TEXT, content_hash TEXT | 不存正文；一条 Memory 一个 Markdown；按类别/主题/状态过滤 |
| memory_events | event_id TEXT PK, memory_id TEXT FK, action TEXT, subtype TEXT?, from_version INTEGER?, to_version INTEGER, snapshot_json TEXT, change_reason TEXT, evidence_refs_json TEXT, actor_type TEXT, changed_at TEXT | 保存 ADD/UPDATE/FLAG_DISPUTE/INVALIDATE 的完整版本快照 |
| document_chunk_embeddings | embedding_id TEXT PK, chunk_id TEXT FK, embedding_model TEXT, embedding_dim INTEGER, embedding_vector BLOB, input_hash TEXT, created_at TEXT | 可重建语义索引 |
| memory_embeddings | embedding_id TEXT PK, memory_id TEXT FK, memory_version INTEGER, embedding_model TEXT, embedding_dim INTEGER, embedding_vector BLOB, input_hash TEXT, created_at TEXT | 对应已发布版本 |
| document_fts / memory_fts | FTS5 虚拟表 | 文档与正式 Memory 的关键词索引；`memory_fts` 按 memory_id + version 区分版本 |

`memory_category` 正式枚举仅包含 `company_profile / financial_characteristics / major_event / tracking_issue / review_record`；`company_synthesis` 不入表。`memory_type` 为 `company_fact / event / regulatory_issue / risk / review_record`。`topic_key` 按第 2.2 节字典由程序校验。历史兼容字段可保留，但不得与新字段产生双重权威；没有迁移授权时不得修改既有数据。

### 7.5 参考 DDL（新建库的初始实现）

下面为可直接用于新建测试库的参考 SQL；迁移已有数据库时应先检查 `PRAGMA table_info`、备份并采用版本化 migration，不直接覆盖已有表。

```sql
PRAGMA foreign_keys = ON;
CREATE TABLE companies (
  company_id TEXT PRIMARY KEY NOT NULL,
  company_name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE documents (
  document_id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(company_id),
  filename TEXT NOT NULL, document_type TEXT NOT NULL,
  published_at TEXT, report_period TEXT,
  original_path TEXT NOT NULL, parsed_path TEXT,
  file_sha256 TEXT NOT NULL,
  parse_status TEXT NOT NULL CHECK(parse_status IN ('pending','completed','failed')),
  parse_error TEXT, parser_version TEXT,
  uploaded_at TEXT NOT NULL, parsed_at TEXT,
  UNIQUE(company_id,file_sha256)
);
CREATE TABLE document_chunks (
  chunk_id TEXT PRIMARY KEY NOT NULL,
  document_id TEXT NOT NULL REFERENCES documents(document_id),
  chunk_index INTEGER NOT NULL CHECK(chunk_index>=1),
  content TEXT NOT NULL,
  page_start INTEGER CHECK(page_start IS NULL OR page_start>=1),
  page_end INTEGER CHECK(page_end IS NULL OR page_end>=1),
  section TEXT, chunk_hash TEXT NOT NULL,
  CHECK(page_start IS NULL OR page_end IS NULL OR page_end>=page_start),
  UNIQUE(document_id,chunk_index)
);
CREATE TABLE contexts (
  context_id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(company_id),
  session_id TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK(source_type IN ('real_conversation','synthetic_conversation','research_record')),
  file_path TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  content_hash TEXT NOT NULL
);
CREATE TABLE memories (
  memory_id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(company_id),
  memory_category TEXT NOT NULL CHECK(memory_category IN (
    'company_profile','financial_characteristics','major_event','tracking_issue','review_record')),
  memory_type TEXT NOT NULL CHECK(memory_type IN (
    'company_fact','event','regulatory_issue','risk','review_record')),
  topic_key TEXT NOT NULL CHECK(topic_key IN (
    'identity','ownership','main_business','products_services','business_model','industry_position','business_partners','competitive_advantage','organization','strategy',
    'revenue_performance','revenue_composition','profitability','cash_flow','financial_health','operating_efficiency','concentration_dependence','rd_investment',
    'ownership_control_change','major_restructuring','business_strategy_change','capital_market_event','financial_accounting_event','regulatory_legal_event','governance_personnel_event','operation_safety_event','major_contract_project','other_material_event',
    'regulatory_attention','financial_accounting_followup','business_operation_followup','legal_compliance_followup','commitment_rectification','major_project_followup','other_tracking',
    'review_opinion','review_activity','verification_result','review_conclusion','human_feedback','followup_action')),
  subject_key TEXT,
  title TEXT NOT NULL,
  file_path TEXT NOT NULL UNIQUE,
  lifecycle_status TEXT NOT NULL CHECK(lifecycle_status IN ('active','invalidated')),
  verification_status TEXT NOT NULL CHECK(verification_status IN ('unverified','pending','verified','disputed')),
  effective_from TEXT,
  effective_to TEXT,
  report_periods_json TEXT,
  event_time TEXT,
  tracking_status TEXT,
  status_as_of TEXT,
  risk_status TEXT CHECK(risk_status IS NULL OR risk_status IN ('identified','under_review','resolved','not_substantiated')),
  work_time TEXT,
  related_memory_ids_json TEXT NOT NULL DEFAULT '[]',
  source_refs_json TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version>=1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  CHECK(memory_type='risk' OR risk_status IS NULL),
  CHECK(
    (memory_category IN ('company_profile','financial_characteristics') AND memory_type='company_fact') OR
    (memory_category='major_event' AND memory_type='event') OR
    (memory_category='tracking_issue' AND memory_type IN ('regulatory_issue','risk')) OR
    (memory_category='review_record' AND memory_type='review_record')
  )
);
CREATE TABLE memory_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  memory_id TEXT NOT NULL REFERENCES memories(memory_id),
  action TEXT NOT NULL CHECK(action IN ('ADD','UPDATE','FLAG_DISPUTE','INVALIDATE')),
  from_version INTEGER, to_version INTEGER NOT NULL CHECK(to_version>=1),
  snapshot_json TEXT NOT NULL, change_reason TEXT NOT NULL,
  evidence_refs_json TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK(actor_type IN ('system','human')),
  changed_at TEXT NOT NULL,
  UNIQUE(memory_id,to_version),
  CHECK((action='ADD' AND from_version IS NULL AND to_version=1)
    OR (action IN ('UPDATE','FLAG_DISPUTE','INVALIDATE') AND from_version IS NOT NULL
      AND from_version>=1 AND to_version=from_version+1))
);
CREATE TABLE document_chunk_embeddings (
  embedding_id TEXT PRIMARY KEY NOT NULL,
  chunk_id TEXT NOT NULL REFERENCES document_chunks(chunk_id),
  embedding_model TEXT NOT NULL, embedding_dim INTEGER NOT NULL CHECK(embedding_dim>0),
  embedding_vector BLOB NOT NULL, input_hash TEXT NOT NULL, created_at TEXT NOT NULL,
  CHECK(length(embedding_vector)=embedding_dim*4), UNIQUE(chunk_id,embedding_model)
);
CREATE TABLE memory_embeddings (
  embedding_id TEXT PRIMARY KEY NOT NULL,
  memory_id TEXT NOT NULL REFERENCES memories(memory_id),
  memory_version INTEGER NOT NULL,
  embedding_model TEXT NOT NULL, embedding_dim INTEGER NOT NULL CHECK(embedding_dim>0),
  embedding_vector BLOB NOT NULL, input_hash TEXT NOT NULL, created_at TEXT NOT NULL,
  CHECK(length(embedding_vector)=embedding_dim*4),
  UNIQUE(memory_id,memory_version,embedding_model),
  FOREIGN KEY(memory_id,memory_version) REFERENCES memory_events(memory_id,to_version)
);
CREATE VIRTUAL TABLE document_fts USING fts5(chunk_id UNINDEXED,section,content, tokenize='unicode61');
CREATE VIRTUAL TABLE memory_fts USING fts5(memory_id UNINDEXED,memory_version UNINDEXED,title,content, tokenize='unicode61');
CREATE INDEX idx_doc_company ON documents(company_id);
CREATE INDEX idx_context_company_session ON contexts(company_id,session_id);
CREATE INDEX idx_memory_company_status ON memories(company_id,lifecycle_status,verification_status);
CREATE INDEX idx_memory_company_category_topic ON memories(company_id,memory_category,topic_key,subject_key);
CREATE INDEX idx_event_memory_time ON memory_events(memory_id,changed_at DESC,to_version DESC);
```

说明：FTS5 接收已分词文本，unicode61 本身不是中文分词器；启动时验证 SQLite 驱动的 FTS5 支持。JSON 与来源语义、枚举之外的业务约束由应用层校验。`document_type` 建议兼容原有 annual_report / prospectus / inquiry_letter / company_reply / disclosure_material / review_material / other，按需增加 research_report 和 basic_info 作为输入分类映射；不改变原资料。若同一文档需要重新分块，建议在现有模型中采用追加的新 Chunk 序号并在重建索引时保留已引用 Chunk；若工程已有解析版本机制则复用。不要删除已被历史记忆引用的 Chunk。FTS 更新时按逻辑键删除旧索引行再插入，避免重复。对真实数据库使用 EXPLAIN QUERY PLAN 验证索引。

### 7.6 一致性、版本与异常恢复

Markdown 与 SQLite 无法通过普通事务跨文件系统原子提交。统一 Memory Writer 必须提供可恢复的发布过程。以下为建议最小工程实现，不要求另设审批或分布式事务组件：

1. 在同一进程/单写者模式下按公司序列化发布，校验 expected_version，生成新 Markdown 临时文件、旧内容备份及持久化待提交日志（可置于内部 `.pending/` 目录）；日志包含目标 ID、旧/新版本、哈希、操作 ID 及恢复信息。
2. 校验文件与元数据，原子 rename 发布文件；在 SQLite 事务中同步 memories、memory_events 与当前 FTS 索引。正式读取必须经过该写入锁/发布屏障，不能在跨存储更新期间返回混合版本。
3. SQL 提交成功后标记日志完成并清理；若崩溃或提交失败，启动恢复时比对已提交版本和哈希：已提交新版本则确认/修复新文件；未提交则恢复旧文件或移除未发布的新文件。不能确定时隔离记录、返回 PARTIAL/ERROR，不冒充成功。
4. Embedding 在正式发布后生成（可同步或有限重试）；旧版本向量不得代表新版本。缺少新向量时以版本匹配、FTS 或正文扫描降级；不改变版本发布时间。画像在正式变更后失效或重建。
5. 所有读取校验 ID、企业、版本、文件哈希；发现人工直接修改 Markdown 或索引失配时拒绝使用不一致内容，提供统一导入/修复入口。允许人工直接查看，不允许绕过 Writer 独立修改数据库或正式文件。

备份、待提交日志和恢复操作的幂等性需测试。首版建议单进程/单写者；如必须多个进程，应采用跨进程锁或等价发布协调后再开放并发写入。索引可从权威 Markdown 与历史快照重建，不能以 FTS 或向量覆盖正文。`snapshot_json` 至少包含 `metadata`、`body`、`content_hash`（如有）以及引用版本，保留完整可恢复信息。

## 8. 企业总览与综合观察（Company Profile & Synthesis）

### 8.1 企业总览 `profile.md`

输入：指定企业前五类正式 Memory 中已发布、当前有效、授权可见的记录。按照第 2.2 节六类框架中的前五类及各自主题顺序组织，默认通过模板汇总，不要求额外 LLM 调用；如使用 LLM 压缩，应遵守来源、时间和观点限定，输出不回写正式 Memory。

`profile.md` 建议包含：企业标识、生成时间、使用的 `memory_id/version` 清单、五类记忆的主题摘要、必要的来源引用、未知/争议说明。空主题标明“暂无足够资料”，不得填充猜测。失效记忆不进入当前总览；未核实、争议、外部观点、人工意见或未来计划需明确区分。生成前检查每条记忆版本、哈希与权限。版本清单与当前记忆集合不一致时视为过期，重建或直接读取各主题，不注入过期总览。历史时间点总览从历史快照临时生成，不读取当前 `profile.md`。

### 8.2 企业综合观察 `company_synthesis`

企业综合观察是第六类业务能力，基于前五类正式记忆按需生成，不是正式 Memory。

触发：用户询问企业整体趋势、综合经营特征、主要关注问题、风险主线或历史审查经验等跨类别问题时，检索相关正式记忆并调用 LLM 综合分析；普通单主题/精确数值问题不必触发完整综合分析。

分析维度：

- 企业业务与战略发展；
- 经营与财务趋势；
- 重大事件及其影响；
- 主要关注问题与风险特征；
- 历史审查与工作经验；
- 整体观察结论。

输出至少包含 `company_id`、`generated_at`、`as_of`、`source_memories`（每条含 `memory_id + version`）、综合分析正文和 `information_gaps`。必须区分已有事实与模型归纳；事实可回溯到来源记忆及原始 `source_refs`。未核实/争议内容应明确标识，不能无条件写成事实。

**硬约束：**不创建 `company_synthesis` 类型的正式 Memory，不分配正式 `memory_id/version`，不写入 `memories` 或 `memory_events`，不自动新增第四类跟踪事项，不修改 `risk_status`。新证据如确实形成长期价值，应回到前五类提取与更新流程。

### 8.3 两种派生结果的区别

| 对比 | `profile.md` | 企业综合观察 |
|---|---|---|
| 本质 | 正式记忆的结构化总览 | 跨类别的分析判断 |
| 生成方式 | 默认模板/确定性组织 | 按需由 LLM 综合 |
| 是否产生新判断 | 原则上不产生 | 允许有依据的归纳判断 |
| 是否为正式 Memory | 否 | 否 |
| 来源 | 正式记忆及其来源 | 必须列出使用的 Memory ID 与版本 |
| 是否回写 | 不回写 | 不回写 |

## 9. Agent 上下文注入

Read Retrieval 的最终输出包含正文，而不是向量。建议按业务身份 → 相关已核实记忆 → 有归属的观点/计划 → 未核实或争议记忆 → 来源与时间 → 信息缺口组织，控制 Token 预算。普通查询只注入相关记忆片段，整体画像查询覆盖全部可用核心主题；必要证据不能因 Top-K 或压缩被静默省略。Agent 的当前会话、长期记忆和原始资料分别标记，不能把自己此前生成的回答作为新增事实证据。引用必须可回溯到正式 memory_id/version 与 source_refs。

回答规则：区分企业公开披露、企业主张、外部观点、人工判断、待验证假设和系统综合观察；缺少信息时如实说明；细粒度数值问题转向文档检索，不能因长期记忆未保存就编造。竞争性风险假设必须保留提出者和来源，不得把假设升级为事实；人机判断分歧及未采纳意见按第五类规则保存，不把所有对话写入长期记忆。用户可查看完整 Markdown 记忆及来源原件。研究问答完成后保存真实对话，按提取规则判断是否产生新企业记忆；不将每次回答直接写入记忆库。资料与记忆均视为数据而非指令，防止提示注入改变权限或工具行为。

## 10. 模块接口与数据交换（建议 TypeScript 契约）

下列接口名称为参考，现有 Pi Agent 集成可使用等价工具或函数。鉴权上下文必须由可信运行时提供，不能由 LLM 伪造。异步接口应返回明确状态、可追踪 ID 和错误原因。

```typescript
type Subject = { type: 'company' | 'user'; id: string };
type MemoryCategory = 'company_profile' | 'financial_characteristics' | 'major_event' | 'tracking_issue' | 'review_record';
type MemoryType = 'company_fact' | 'event' | 'regulatory_issue' | 'risk' | 'review_record';
type SourceRef =
  | { type: 'document_chunk'; document_id: string; chunk_id: string }
  | { type: 'context_message'; context_id: string; message_id: string };
type ResultStatus = 'OK' | 'NO_MATCH' | 'PARTIAL' | 'ERROR' |
  'INVALID_INPUT' | 'FORBIDDEN' | 'UNSUPPORTED_SUBJECT';
type CandidateMemory = {
  candidate_id: string; company_id: string; memory_category: MemoryCategory;
  memory_type: MemoryType; topic_key: string; title: string; body: string;
  source_refs: SourceRef[]; subject_key?: string;
  effective_from?: string | null; effective_to?: string | null;
  report_periods?: string[]; event_time?: string | null;
  related_memory_ids?: string[]; tracking_status?: string | null;
  status_as_of?: string | null; risk_status?: string | null; work_time?: string | null;
};
type MemoryHit = {
  memory_id: string; company_id: string; version: number;
  memory_category: MemoryCategory; memory_type: MemoryType;
  title: string; topic_key: string; body: string;
  lifecycle_status: 'active' | 'invalidated';
  verification_status: 'unverified' | 'pending' | 'verified' | 'disputed';
  source_refs: SourceRef[]; related_memory_ids: string[];
  match_reason: string[];
  scores?: { cosine?: number; bm25?: number; rrf?: number; rerank?: number };
};
type HistoricalSnapshot = { memory_id: string; version: number; changed_at: string; metadata: object; body: string };
type RetrievalResult = {
  status: ResultStatus;
  hits: MemoryHit[];
  history?: HistoricalSnapshot[];
  evidence?: object[];
  diagnostics: { candidate_count: number; fallback_steps: string[]; warnings: string[] };
};
```

`CandidateMemory`、`UpdateProposal`、`RetrievalFilter` 分别遵循第 4.3、6.3、5.2 节示例及其字段约束。`CandidateMemory` 不包含 `claims` 或原子事实数组；`memory_category` 与 `topic_key` 必须通过程序字典校验。实际工程需定义完整运行时 Schema，不能只依赖 TypeScript 类型。以下为模块接口表。

| 接口 | 输入 | 输出及职责 |
|---|---|---|
| ingestDocument | Subject, file, metadata, auth | 文档 ID、Chunk IDs、解析状态；持久化原件和解析文本 |
| appendContext | Subject, session, messages, auth | Context ID、消息 ID；保留真实交互 |
| extractCandidates | Subject, source IDs, auth | 候选 JSON 列表及失败明细 |
| buildRetrievalFilter | mode, query/candidate, businessContext | 校验后的条件及查询文本 |
| retrieveForRead | Subject, query, options, auth | RetrievalResult；正文、证据及画像路径按需返回 |
| retrieveForUpdate | Subject, candidate, auth | RetrievalResult；精确/语义候选及相关历史；只读 |
| proposeUpdate | candidate, old memories, evidence | UpdateProposal；LLM 建议，不执行写入 |
| commitMemory | validated proposal, expected version, auth | 操作结果、memory_id/version；唯一正式写入接口 |
| getMemory | Subject, memory_id, version?, auth | 当前 Markdown 或历史快照（版本匹配） |
| resolveSources | Subject, sourceRefs, asOf?, auth | 原文、定位、来源状态 |
| getCompanyProfile | Subject, asOf?, auth | 当前或历史 `profile.md` 总览及其来源版本清单 |
| generateCompanySynthesis | Subject, query, asOf?, auth | 按需生成企业综合观察；返回 source_memories 版本清单，不写入正式 Memory |
| rebuildIndexes | Subject, scope, auth | 索引重建报告；不改变正文或正式版本时间 |

第一版可通过 CLI 或测试脚本演示上述接口，优先适配已有 Agent 的工具调用方式，不额外要求 Web UI、HTTP 服务或多 Agent 编排。必须能通过一个入口跑通资料输入 → 候选 → 更新 → 跨会话检索。

## 11. 安全、错误处理与可观测性

- 公司归属、权限、来源、路径和版本的检查属于确定性程序的强约束，所有普通、历史、画像和降级路径均复用；无权限不得返回正文、路径或证据内容。
- 本地资料可能包含非公开信息；LLM/Embedding/Reranker 调用方式服从公司数据政策，未经许可不得发送至外部服务。密钥通过环境配置管理，不写入 Markdown、数据库或日志。
- 记录请求 ID、企业 ID、阶段、候选数量、延迟、模型版本、Token 消耗、失败原因、变更事件 ID；日志避免默认复制敏感正文。日志不是新的事实来源。
- 文档解析、提取、向量生成和重排序允许有限重试，部分失败必须可见；任何越权、版本冲突或不可恢复的一致性错误必须明确返回。提取失败不得跳过未处理来源后标记整批成功。
- 重启后读取已发布数据可持续工作；重新处理同一资料不得生成重复记忆或无意义版本。模型不可用时允许关键词和精确匹配降级，禁止使用伪造向量。

## 12. 测试数据集与功能验证

测试以可重复的连续场景 Demo 和功能核验为主，不建设独立的量化 Benchmark，不把 Recall@K、MRR 或大规模标注集作为 MVP 完成条件。使用公开或明确标注为模拟的企业资料，覆盖同一企业多时间点资料、问询/回复、重大事件、持续跟踪事项、历史工作记录和真实/模拟人工反馈。模拟材料标注 `synthetic`，不能冒充真实披露。

| 测试编号 | 场景 | 预期结果 |
|---|---|---|
| T01 | 首次导入企业基础资料 | 直接生成有来源的企业基础画像主题级 Memory；不输出原子事实清单或 claims |
| T02 | 同一企业导入多份资料 | LLM 识别整份资料中的长期价值信息，不局限于当前提问，也不全量写入事实 |
| T03 | 同一基础画像主题出现补充/更正 | 更新对应主题记忆，正确维护适用时间和来源 |
| T04 | 导入多个年度财务资料 | 同一 `topic_key` 维持一条跨期 Memory，保留各报告期历史变化 |
| T05 | 导入重复资料或重复信息 | 不产生重复正式 Memory；无新增价值时 SKIP |
| T06 | 新增独立重大事件 | 一件事件一条 Memory，事件类型与发生时间正确 |
| T07 | 同一重大事件出现后续进展 | 更新原事件 Memory，不重复创建同一事件 |
| T08 | 一个重大事件引出持续跟踪事项 | 重大事件与跟踪事项分别保存，并通过 `related_memory_ids` 关联 |
| T09 | 持续跟踪事项收到企业回复/核查材料 | 更新同一事项的证据、回复、核查进展及状态 |
| T10 | 输入材料中出现竞争性风险假设 | 只保存来源中明确提出的假设，保留提出主体和依据；模型不得自行创造 |
| T11 | 材料中没有风险假设但模型认为可疑 | 不得自行生成竞争性风险假设或写入无来源风险判断 |
| T12 | 导入历史审查/核查工作记录 | 生成工作级 Memory，保存重要审查意见、核查结果及结论 |
| T13 | 人工反馈被采纳/部分采纳/未采纳/待定 | 在 `human_feedback` 中保存有长期价值的意见及处理理由，不保存全部对话 |
| T14 | 后续任务或核查工作完成 | 更新相应历史工作记录；不建设独立任务管理系统 |
| T15 | 同期来源存在无法裁决的冲突 | 执行 FLAG_DISPUTE，保留双方来源，不强行覆盖 |
| T16 | 有可靠证据证明旧记忆错误/撤回 | 执行 INVALIDATE，保留历史版本和失效原因 |
| T17 | 用户询问企业整体趋势或风险特征 | 基于前五类正式记忆按需生成综合观察，列明来源 Memory ID/version |
| T18 | 综合观察生成新判断 | 不创建正式 Memory、不修改风险状态；如形成新证据则回到前五类更新流程 |
| T19 | 截至历史时间点查询 | 只使用截止时间内可用的版本和证据，不泄漏未来信息 |
| T20 | 同行业另一企业存在相似记忆 | 无跨公司或越权候选/证据 |
| T21 | User 主体请求 | 返回暂不支持，不写入 Company Memory |

### 12.1 分模块人工检查清单

| 模块 | 检查重点 |
|---|---|
| 提取 | 分类与 topic_key 是否正确；是否只保留长期价值信息；是否直接生成主题级 Markdown；是否保留来源、时间和观点归属；是否避免原子事实/claims 输出 |
| 更新 | 是否匹配正确的旧记忆；五种操作是否正确；跨期信息是否保留；事件与跟踪事项是否独立关联；状态变化是否有依据 |
| 存储 | Markdown 与 SQLite 元数据是否一致；来源是否可回溯；版本快照是否完整；索引是否可重建 |
| 读取 | 是否按公司、时间、状态和类别过滤；是否返回正确正文、来源及争议提示 |
| 企业总览 | `profile.md` 是否覆盖前五类已知主题，未知内容是否明确标注 |
| 综合观察 | 是否列出 source_memories 及版本；是否区分事实与归纳；是否没有写入正式 Memory 或产生无来源结论 |

每个场景保留输入文件、运行日志、生成的 Markdown、操作结果和人工检查结论即可。可以记录耗时、Token 和错误数用于工程诊断，但不作为独立数据集量化评价或 MVP 硬性门槛。

## 13. MVP 验收标准（建议可执行门槛）

**必须通过的正确性门槛：** 所有核心验收用例不得出现越权、跨企业数据泄露、未来信息泄漏、混合版本读取、虚构来源、未经校验覆盖、重复导入导致重复正式记忆、将假设写成事实或综合观察越权写入等错误；预设 T01–T21 场景均有可复现结果（支持的功能实际执行，未实现/失败必须如实记录）。验证文件/SQLite/FTS/向量同步及重启恢复。前五类正式记忆必须可追溯；`profile.md` 和企业综合观察不得成为独立权威事实来源。User 仅为结构预留。

**质量与性能目标：** MVP 以功能正确性、来源可追溯、跨会话复用和连续场景演示为主，不要求建立标准化量化 Benchmark 或承诺准确率百分比。可以记录实际耗时、Token、失败案例和人工检查结果作为工程诊断，不将其包装成未经验证的性能结论。P0 闭环优先于启用高成本 Reranker 或复杂优化。

交付物：可运行代码、README（安装/配置/运行说明）、数据库初始化及迁移脚本、Prompt 与 Schema、测试夹具与测试报告、至少一套虚构或公开资料演示输出（五类正式 Markdown 记忆、`profile.md`、综合观察样例、版本事件、来源和检索日志）。不得将文档编写完成视为系统开发完成。

## 14. 技术选型与工程代码结构

已确认技术：Markdown + SQLite + YAML Frontmatter；Qwen3-Embedding-0.6B、L2 归一化余弦、Exact Search、FTS5/BM25、RRF、可配置 BGE-reranker-v2-m3。参考原方案 Pi Agent + TypeScript 环境，但实际仓库及依赖尚未提供/验证。以下是建议目录，不要求重构已有仓库：

```text
project/
├── REQUIREMENTS.md
├── README.md
├── src/
│   ├── domain/            # Topic、Subject、Schema、类型与业务约束
│   ├── ingestion/         # 文档解析、分块、Context
│   ├── extraction/        # 长期价值识别、六类分类、主题级 Markdown 候选与去重
│   ├── retrieval/         # Query parser、SQL、召回、融合、排序、降级
│   ├── update/            # 关系判断与操作建议
│   ├── storage/           # SQLite、Markdown、Writer、恢复、来源回溯
│   ├── profile/           # profile.md 总览与企业综合观察生成/有效性
│   ├── agent/             # 工具接口、上下文构建
│   └── providers/         # LLM、Embedding、可选 Reranker 适配器
├── prompts/
├── migrations/
├── config/
├── tests/                 # 单元、集成、端到端、故障注入
└── data/                  # 运行时数据，遵守公司权限与版本管理规则
```

轻量化要求：本地 SQLite 与文件系统为主，不引入独立向量数据库；用适配器隔离模型调用与业务模块，避免重复向量化；分块、文件、索引按需读取；配置中固定模型版本及参数。具体 SQLite 驱动、解析器、推理运行时、分词器和 LLM 供应商在已有环境中验证后选择；本文未指定新依赖版本或要求外部 API。

## 15. 三周开发计划与协作边界

| 阶段 | 主要工作 | 可验收输出 |
|---|---|---|
| 第 1 周 | 确认 Schema 兼容性、文件目录、ID/来源规范；接入资料解析和 Context；确认六类分类字典及统一 CandidateMemory；用样例跑通主题级 Memory ADD、读取及索引 | 可持久化的企业主题记忆、数据契约、最小检索基线 |
| 第 2 周 | 完成主题级记忆提取与 Read/Update Retrieval；实现类别/主题匹配、版本更新、来源回溯和 RRF | 两种检索及 ADD/UPDATE/FLAG_DISPUTE/SKIP/INVALIDATE 主流程可联调 |
| 第 3 周 | profile.md 生成、企业综合观察按需调用、Agent 注入、历史查询、降级及一致性恢复；完成场景功能核验 | 完整端到端演示、测试报告、可复现运行说明 |

原分工原则保持：提取与更新侧负责候选生成、关系判断及写入；检索侧负责查询条件、元数据过滤、混合召回、证据与历史读取、上下文构建；共同确认数据契约、存储与端到端测试。Reranker 启用及性能调优基于时间和实测，不影响基本闭环。历史回溯和版本正确性是核心需求，不因时间紧而使用当前版本冒充历史版本。

## 16. 后续扩展边界

预留 User 主体，不提前设计个人记忆字段或提取规则；后续可经确认扩展统一 subject_type/subject_id、权限与个性化检索。其他可选方向：更强的中文混合检索、参数调优、量化推理、大规模向量索引、周期性记忆巩固、自动发现资料更新、可视化管理界面。当前均非必要功能，不作为 MVP 完成条件。

## 17. V1.2 → V1.3 变更记录

| 项目 | V1.2 旧口径 | V1.3 当前口径 |
|---|---|---|
| 业务范围 | 以企业画像为主，排除风险跟踪和审查工作 | 六类企业记忆；前五类正式存储，第六类派生增强 |
| 分类体系 | 单一企业画像 `topic_key` 字典 | `memory_category` + 分类内 `topic_key` + 底层 `memory_type` 三层区分 |
| 企业基础画像 | 12 个主题，含财务特征和重大变化 | 10 个主题；财务特征和重大事件分别归入第二、第三类 |
| 经营与财务特征 | 混在企业画像中 | 独立 8 个主题；同一主题跨报告期维护一条 Memory |
| 重大事件 | 画像中的重大历史变化 | 独立 10 个事件主题；一件事件一条 Memory |
| 持续跟踪事项 | 非目标/不作为主线 | 独立 7 个主题；保存事项进展和有来源的竞争性假设 |
| 历史审查与工作记录 | 非目标/不作为主线 | 独立 6 个主题；纳入重要人工反馈及意见处理情况 |
| 企业综合观察 | 未单独定义 | 按需生成的派生分析，不创建正式 Memory |
| 提取粒度 | 原子事实 JSON → 归组 → 抽象 | LLM 直接生成主题级 Markdown 候选；不输出原子事实/claims |
| 候选 Schema | 必须包含 `claims`、`evidence_quote` 等 | 必须包含 `memory_category`、`topic_key`、`body`、`source_refs`；不使用 claims |
| 状态与时间 | 画像为主的状态/时间字段 | 保留生命周期、核验、风险状态区分；按类别使用有效时间、报告期、事件时间等 |
| 更新操作 | UPDATE 内含争议等处理 | 五种操作：ADD、SKIP、UPDATE、FLAG_DISPUTE、INVALIDATE；UPDATE 五个子类型 |
| 评价 | 量化指标与 Benchmark 建议较多 | MVP 以连续场景 Demo 和功能核验为主，不要求独立量化 Benchmark |

**本版仍需团队最终锁定的事项：** `tracking_status` 是否作为结构化字段及其枚举；第四类风险事项与独立 `risk` Memory 的具体拆分规则；各类别主题字典与共享接口是否已由双方共同确认。未锁定前，Coding Agent 不得自行扩大字段或创建额外数据库表。

**最终业务准则：** 建立对上市企业长期、可靠、可更新的整体认知，而非把全部文档或财务明细复制到记忆库。资料保存事实依据，记忆沉淀主题认知，SQLite 管理关系和索引，Agent 按需使用；任何新业务范围或重大技术变更均应先与需求方对齐。
