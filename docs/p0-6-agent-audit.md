# P0-6 主 Agent 架构审查与能力清单

2026-12-15 · [已确认的六项决策](development-plan.md#p0-6-主-agent-与按需调度) · [现有执行流程](p0-5-agent.md) · [工具与验收](agent-tools.md)

**审查范围**　基于本地 `967843f` 和工作区尚未提交的布局验收改动。覆盖首页、讨论、工作台自然语言入口、专用操作、候选确认和发布。本文记录现状和迁移建议，未更改运行逻辑。文中的行号以本次审查快照为准。

**后续设计**　[P0-6 主 Agent 与自主任务执行架构设计方案](p0-6-agent.md)将下列发现转化为目标架构、首批只读查证流程和验收用例。

## 1. 先处理什么

用户说“刚才那个怎么又失败了”，平台应该先弄清用户指的是哪次操作。若上次任务因构建失败而停止，读取该次错误就可能足够。若用户问运行时现象，再沿着对应版本、控件和运行记录调查。当前平台已有这些能力，各入口却分别决定何时取证、执行什么操作、何时反馈。

| 优先级 | 用户受到的影响 | 主要原因 | 第一个可验收的改变 |
|---|---|---|---|
| P0 | 同一意思换个说法会改变处理结果 | 入口、编辑器和验收器各自解释原话 | 输入经过真实模型理解后，所有下游使用同一份目标和授权范围。换说法不改变验收标准 |
| P0 | 简单咨询也可能经过版本读取、源码分析 | 首轮意图调用依赖完整项目上下文构造器 | 只问上次任务结果时，首轮不提取组件、不截屏，后续能只读对应任务 |
| P0 | 等待期间只能看到“正在处理本轮消息” | 普通修改要等候选准备完成才返回，工作台同时禁止继续发送 | 提交后能追踪本次请求。模型返回后展示理解结果，长任务允许补充 |
| P0 | 已做过的工作无法安全续用，失败归因困难 | 调试结果、提案、普通运行各有记录，缺少贯穿整轮的关联 | 能说明哪个目标已通过、哪个未核实、下一步依据是什么。无新证据时停止重复执行 |
| P0 | 两位作者能否同时调试取决于额外限制 | 开发并发与全站调试互斥分别检查 | 在资源允许时并行工作，确实繁忙时及时说明。不能将两个开发名额当作两个调试名额 |

## 2. 现有调用链

图中实线是现有代码调用或结果流转。普通修改在请求内等待候选，首次创建和确认候选会启动 Run，调试还使用单独的 DebugJob。

```mermaid
flowchart TD
  N[首页] -->|直接开发| T[creationIntent]
  N -->|先讨论| D[设计会话]
  T -->|需要讨论| D
  D -->|方案确认| C[createInitial]
  T -->|直接创建| C
  C --> R[startRun / execute]
  W[工作台] -->|自动发送| A[runs 路由]
  W -->|显式调试| H[debug.dispatch]
  A -->|已有草稿普通输入| H
  A -->|讨论或回复追问| I[discussEdit]
  H -->|非修复意图返回 runs| Q[问答、讨论、保护或修改]
  H -->|排障| J[enqueue / runDebug]
  Q -->|讨论| I
  Q -->|只读| E[回复或澄清]
  Q -->|修改| P[propose]
  I -->|可执行指令| P
  I -->|只读或待澄清| E
  R -->|首版| G[prepareWeb / prepareData]
  P --> G
  G --> V[构建与 checkDelivery]
  V -->|首版| S[commitVersion]
  V -->|修改| B[差异与保护检查 / saveReview]
  J -->|复测通过或符合试用条件| B
  B -->|作者确认| R
  R -->|确认后重建或恢复快照| S
  S -->|作者另行发布| L[发布版本 / 访客访问]
```

### 2.1 入口与交付方式

| 场景 | 现有执行路径 | 边界与缺口 |
|---|---|---|
| 首页直接开发 | [NewProject](../src/components/NewProject.tsx#L49) → [项目 API](../src/app/api/projects/route.ts#L19) → [creationIntent](../src/lib/agent-intent.ts#L46) → [createInitial](../src/lib/design/handoff.ts#L17) | 先推断应用类型。收到讨论提示后前端再提交设计会话，传递原文，未直接复用完整决策 |
| 首页讨论、换题、整理方案 | [applyCommand](../src/lib/design/service.ts#L26) → [changesProduct / productManager](../src/lib/design/agent.ts#L64) → 保存会话 → 确认后交接 | 新讨论直接调 PLAN。后续消息可能先调 INTENT 判断换题，选项回复和整理方案有例外。换题隔离、追问和确认事务要保留 |
| 工作台普通输入 | [send](../src/components/Workspace.tsx#L467) → [runs](../src/app/api/projects/%5Bid%5D/runs/route.ts#L66) → [detectDebug / dispatch](../src/lib/debug/http.ts#L45) → [iterationIntent](../src/lib/agent-intent.ts#L56) | 有草稿且启用模型的普通请求经过调试入口分流。客户端自动模式的 `debug:true` 表示允许检测，并不等于已请求修复。无首版时另走创建重试 |
| 工作台讨论、回复追问 | [discussEdit](../src/app/api/projects/%5Bid%5D/runs/route.ts#L23) → [discussChange](../src/lib/design/iteration.ts#L58) → 回复、追问或 `propose` | 显式讨论与回复先于自动路由，首个模型为 ITERATION。自动判断为讨论则先有 TASK。讨论已能给出指令，后续仍会再整理需求 |
| 问原因、问实现、查版本 | [runs 分支](../src/app/api/projects/%5Bid%5D/runs/route.ts#L100) → [能力说明](../src/lib/chat/capabilities.ts#L84)、[历史诊断](../src/lib/chat/answer.ts#L70)、[decide](../src/lib/dialogue.ts#L11) 或 [answerQuestion](../src/lib/chat/answer.ts#L100) | 部分问题本地回答。一般 Web 答疑会调用 QUESTION 并核对证据。数据应用主要按结构和文字规则回答。诊断复用还受措辞和历史词组命中影响 |
| 修改、继续优化候选 | [propose](../src/lib/orchestrator.ts#L46) → [prepareWeb](../src/lib/web/engine.ts#L150) 或 [prepareData](../src/lib/debug/data-delivery.ts#L14) → [checkDelivery](../src/lib/debug/delivery.ts#L32) → 差异审查 → 保存提案 | 同版本普通 LLM 提案可作为编辑基准，最终差异对照已保存草稿。调试提案不能直接沿用这条补充路径。需要区分用户正看的是草稿、候选还是历史版本 |
| 仅复现、修复 | [dispatch](../src/lib/debug/http.ts#L45) → [enqueue](../src/lib/debug/store.ts#L155) → [runDebug](../src/lib/debug/service.ts#L139) → 复现、诊断、按需修改和复测 | 仅复现不进入修改。修复可以产生自动复测通过的候选，或有源码依据且经复核的待试用候选。已知失败不能标记为通过 |
| 确认、取消、恢复、发布 | [提案操作](../src/app/api/projects/%5Bid%5D/proposals/%5BproposalId%5D/route.ts#L8) → [startRun](../src/lib/orchestrator.ts#L122) → [commitVersion](../src/lib/store.ts#L615)。另有[恢复](../src/app/api/projects/%5Bid%5D/restore/route.ts)与[发布](../src/app/api/projects/%5Bid%5D/publish/route.ts) | 确认代码候选复用服务端保存的内容，重建并核对版本与证据。确认需求方案才会开始首次开发。恢复使用已有产物。发布是独立授权动作 |

还需单独保留三个入口，避免在迁移时把专用操作都转成普通聊天。

- **视觉检查**　[截图与分析 API](../src/app/api/projects/%5Bid%5D/visual/route.ts#L18) 在隔离浏览器中截取当前首屏，选区绑定作者、项目、版本、视口和有效期。仅在请求分析且模型启用时向 VISION 提供图片。未配置时可显示本地测量，不能冒充模型。当前[建议回填](../src/components/VisualCheck.tsx#L126)把用户话语和视觉意见拼成文本，后端再解析，丢失了原本可传递的结构。
- **异常面板**　[diagnostics](../src/app/api/projects/%5Bid%5D/diagnostics/route.ts#L24) 区分上报、引用、解释与修复。点击修复走 [proposeRepair](../src/lib/web/repair.ts#L99)，自带日志定位、回放和候选复验，独立于自然语言调试。诊断按钮的本地事实说明应保留来源标记。
- **草稿验收**　[acceptance](../src/app/api/projects/%5Bid%5D/acceptance/route.ts#L10) 按指定版本提交或查询报告，独立于生成中执行的 `checkDelivery` 和调试复测。已有同版本验收可合并查询。

### 2.2 模型调用与等待位置

下表是代码可达的典型路径。假设模型已配置、首次计划有效、无重复请求、无工具追加或纠错。各阶段共用[模型客户端](../src/lib/llm.ts#L2)，不同阶段可能使用同一模型。表中的数字按模型请求计，不含本地数据库、编译和浏览器操作。

| 路径 | 典型模型阶段 | 首次能看到实质结果的时机 |
|---|---|---|
| 首页直接创建 Web | TASK → PLAN → WEB_GENERATE → ACCEPTANCE，约 4 次 | 入口识别后即可进入工作台，通过 Run 事件跟进 |
| 工作台普通 Web 修改 | TASK → PLAN → WEB_EDIT → ACCEPTANCE，约 4 次 | 通常要等提案生成、构建和验收完成。简单样式也可能走全程 |
| 数据应用创建或修改 | TASK → PLAN → DEVELOPMENT → ACCEPTANCE，约 4 次 | 结构化方案还需经代码生成、构建和独立临时库验证。讨论后交接时入口阶段不同 |
| 普通 Web 应用问答 | TASK → QUESTION，约 2 次。命中本地诊断或版本回答时可只调 TASK | 等本轮回复。没有统一的中途取证反馈 |
| 已有应用先讨论再生成 | ITERATION → PLAN → WEB_EDIT 或 DEVELOPMENT → ACCEPTANCE。自动转入讨论会再多一次 TASK | 若给出可执行指令，同一请求继续准备候选。只讨论或需澄清时提前返回 |
| 首次自动布局修复，首个候选通过 | TASK → PLAN → ACCEPTANCE 规划 → DIAGNOSIS → REPAIR → ACCEPTANCE 补充复核，约 6 次 | 入队前先等待意图判断。入队后可轮询状态，最终得到提案或诊断 |
| 代码候选确认、已保存版本恢复 | 无需重新生成，0 次 | 仍需等待一致性检查、构建或快照读取 |

**适合合并的工作**　TASK 已提取目标和保留项，[productAgent](../src/lib/agents/team.ts#L40) 常会再次整理同一段需求。讨论已经明确结果时也有这个问题。优先复用有证据的决定，缺信息才继续提问或查证。首轮不承担完整技术规划。

**不能按角色名称直接合并的工作**　调试前的 ACCEPTANCE 负责设计检查，候选后的 [reviewUncovered](../src/lib/debug/source-review.ts#L23) 核对未覆盖目标。两者证据不同。重新观察已改变的候选、核实数据读回和确认前的摘要校验也有独立价值。

**一次未通过后，先查新增了哪些工作。** [生成验收](../src/lib/debug/delivery.ts#L97)和[调试规划](../src/lib/debug/plan.ts#L383)在工具返回后可再次请求模型。[诊断](../src/lib/debug/service.ts#L349)可能因缺少源码依据而补查。[未完整复现的候选](../src/lib/debug/service.ts#L540)可能经历源码复核、产品复核异议和再次审查。优先记录每次调用解决了哪个未决问题，避免只按调用总数设限。

## 3. 哪些信息取得太早

### 3.1 已有项目的一次普通问答

```mermaid
sequenceDiagram
  participant U as 工作台
  participant H as runs 与 debug.http
  participant C as 项目记忆与存储
  participant M as 模型
  opt 有可上报的预览错误
    U->>H: 先上报同版本分类与源码位置
  end
  U->>H: 提交本轮输入
  H->>C: 读运行、提案、版本链和近期调试记录
  H->>C: projectContext 读取草稿、历史并分析组件
  H->>M: TASK 原话、控件标签、计划、历史摘要
  M-->>H: 意图、目标与保留项
  alt 本地诊断或版本事实已命中
    H-->>U: 回复
  else 进入 Web 项目答疑
    H->>C: questionContext 再读版本和记忆
    H->>M: QUESTION 问题、记忆、源码片段
    M-->>H: 回答与证据引用
    H-->>U: 核对引用并保存回复
  end
```

需要区分服务器读取过什么、实际发给模型什么，以及是否真的运行过浏览器。**已有项目的 TASK 通常不发送完整源码和截图，但在发出前已发生版本读取和组件提取。**

| 阶段 | 当前实际开销与信息边界 | 建议 |
|---|---|---|
| 前端提交前 | [sendPreviewEvidence](../src/components/Workspace.tsx#L340) 可等待最多 3 个并行上报，每个超时 1.8 秒。无可用错误时没有这些网络请求。只上传分类与源码位置 | 上报与意图判断可并行。需要这些证据的诊断在使用前再核对同一版本 |
| 服务器准备 TASK | [previousIssues](../src/lib/debug/store.ts#L99) 沿当前版本链过滤最近最多 64 条调试记录。[projectContext](../src/lib/context/project.ts#L116) 读取已提交需求、计划、对话、保护规则及当前版本。[getVersion](../src/lib/store.ts#L594) 解码文件，[componentFacts](../src/lib/context/components.ts#L110) 在 Web 项目解析 TSX | 提供轻量会话查询，按需获取更早的对话和问题详情。用户问任务失败时不必先分析组件 |
| TASK 实际输入 | [iterationIntent](../src/lib/agent-intent.ts#L56) 包括原始需求、控件名称、最多 6 条变更、4 条相关问答、约束、方案、待确认请求及最多 3 个问题摘要。Web 控件最多选取 36 项。数据应用从字段提取 | 将稳定的项目状态与近期交谈分开。当前 `recent` 只取合格的历史问答，不能代表最近连续的讨论、纠正和取消。保留版本链过滤，不把未确认内容当作已实现事实 |
| QUESTION | [questionContext](../src/lib/chat/answer.ts#L30) 默认准备约 24,000 字符组件代码、5,000 字符样式的截取预算，另带最近问答与项目记忆。两组问答可能重叠 | 概念问题直接解释。项目事实先查索引，需证明具体行为时再搜局部源码，保留 [assessAnswer](../src/lib/chat/evidence.ts#L225) 引用核验 |
| 调试规划、诊断与交付 | [buildPlan](../src/lib/debug/plan.ts#L350) 可预装 20,000 字符 TSX、14,000 字符 CSS、预览、记忆与工具记录。[evidenceFiles](../src/lib/debug/diagnosis.ts#L65) 为诊断和交付提供总计最多 42,000 字符的文件摘录。工具请求后可能重复发送 | 先提供结构和测量摘要，再补充相关片段。保留文件、版本、位置及来源。以上数字是字符截取范围，不能换算成实际 Token 或费用 |
| 开发与复测 | [webPrompt](../src/lib/web/model.ts#L362) 可能发送完整当前 TSX 与 CSS。调试每轮 [debugWeb](../src/lib/web/engine.ts#L136) 又组装项目记忆。首屏检查、临时测量、正式复测和失败探针分别启动隔离检查 | 只在需要精确编辑时给足源码。相同版本、产物、视口、操作和观测条件可复用只读证据。改变候选、启用探针、切换视口或临时库后须重新核对 |

### 3.2 等待、重复执行与恢复

- **同一轮答疑可能查两遍诊断。** [工作台路由](../src/app/api/projects/%5Bid%5D/runs/route.ts#L103)先查，未命中后若进入 [answerQuestion](../src/lib/chat/answer.ts#L100) 会再查一次。两次判定均在本地完成，可能重复读取证据。同轮可复用相同版本和证据范围的查询结果。
- **普通提案没有中间结果通道。** [工作台](../src/components/Workspace.tsx#L467) 设置忙碌状态后等待 POST。创建与确认有 [Run 事件流](../src/app/api/runs/%5Bid%5D/stream/route.ts#L13)，调试有 [轮询](../src/components/debug/useDebug.ts#L41)，活跃时约每 1.25 秒一次。普通提案即使内部已完成部分工作，也只能先展示通用等待文案。[发送条件](../src/components/Workspace.tsx#L196) 会阻止用户中途发送补充。
- **模型判断发生在部分容量检查之前。** [调试入口](../src/lib/debug/http.ts#L64) 先获得意图，随后 [enqueue](../src/lib/debug/store.ts#L155) 才检测全站调试互斥。普通讨论也会先申请[提案租约](../src/lib/store.ts#L372)。同一请求重发、同一内容的新一轮对话和明确重放应分别处理。不要让已经完成的决策随繁忙响应一起丢失。
- **执行进度和取消能力不一致。** [Run 取消](../src/app/api/runs/%5Bid%5D/cancel/route.ts#L7) 终止存储状态，调试取消还会调用 [abortDebug](../src/lib/debug/http.ts#L135)。普通提案没有对等的在途取消入口。终止写入和中断正在进行的模型请求需要分别验证。
- **工具有调用上限，未统一说明停止原因。** [workbench](../src/lib/debug/workbench.ts#L60) 单个实例最多保留 3 次工具执行，重复请求、格式错误和达到上限均可返回 `false`。[规划端](../src/lib/debug/plan.ts#L398) 对尚未完成的工具请求可能转入源码核实。应区分已有结果可复用、能力不支持、预算不足和证据缺失。
- **失败会触发多类重试。** [observe](../src/lib/debug/service.ts#L165) 对未通过的检查在剩余时间允许时再跑带探针的观察。结果状态一致才采信探针。[修复循环](../src/lib/debug/service.ts#L405) 检查重复失败和相同代码，局部补丁错误会切换格式，部分分支会再次诊断。普通 Web 按错误类别与消息去重，数据应用按构建摘要去重。应记录每次重试的新增证据和要验证的假设。
- **恢复有边界。** 调试有检查点、版本校验和阶段进展，部分有效候选可在同一任务内继续修改。进程中断后 [recover](../src/lib/debug/store.ts#L44) 回收租约并标记超时或过期，不会自动续写。当前能试用部分未核实的候选，尚无通用的多目标拆分、逐项确认和跨任务续做机制。

## 4. 已核对的证据

### 4.1 换一种说法，验收边界就会变化

在独立目录中关闭模型，向 [verifySuggestion](../src/lib/debug/plan.ts#L326) 传入同一个桌面选区和预设检查。选中画布为 216×216，使用 `@canvas` 的 `layout`。这是对程序校验器的直接对照，只说明它是否接纳计划，不能据此判定模型会怎样回答或应用已经被修改。

| 用户原话 | 提交给校验器的计划 | 实际结果 |
|---|---|---|
| 界面太小，设置成现在的两倍大小 | 仍要求 216×216 | 拒绝，要求 432×432 |
| 这块宽和高都翻一番 | 仍要求 216×216 | 放行，漏掉翻倍要求 |
| 放大至两倍，按钮都别改 | 仍要求 216×216 | 放行，局部否定影响了尺寸识别 |
| 先不要把这里改成432×432px | 保持 216×216 | 拒绝，反而要求 432×432 |
| 设置成现在的两倍大小，页面无滚动条 | 只查 432×432 | 拒绝，要求补查整页溢出 |
| 设置成现在的两倍大小，整页不要出现滚动条 | 只查 432×432 | 放行，漏掉溢出检查 |

根因在 [visualRequest](../src/lib/debug/visual-request.ts#L2) 和 [verifyVisualGoal](../src/lib/debug/plan.ts#L308) 对原文的再次解释。迁移时保留浏览器几何测量和指标白名单。由模型确认目标、基准、变化方式、否定范围和视口，程序校验引用并计算数值。对只读或否定指令先核实授权，绝不依靠移除原保护来换取通过。

### 4.2 浏览器与并发

- **调试并发已复现。** 关闭模型，在同一隔离库创建两个不同作者、不同项目，设置 `ATOMS_CONCURRENCY=2`。第一项调试入队，同请求重放返回同一任务。第二项收到 409“正在进行另一项调试，请稍后重试”。取消第一项后第二项可入队。原因是 [全站活动调试检查](../src/lib/debug/store.ts#L167) 先于通用名额申请。这项验证只覆盖调试入队，不代表部署机的两个普通开发任务也无法并行。
- **浏览器本身也有成本。** 复用 [site 隔离用例](../scripts/test-p04-fixtures.mjs#L24)，点击“开放时间”后检查“周末开放”。连续执行 `inspectPreview → runChecks → runDebugObservation` 三轮，均为首屏就绪、检查失败、探针复现失败。各轮合计 6.228、5.180、5.854 秒，中位数 5.854 秒。包含进程启动、页面操作与测量，未计模型时间。每次 [run](../src/lib/qa/debug.ts#L283) 都会启动独立执行器。只读查询应避免无关的浏览器启动。

### 4.3 上轮 V6 真实调试记录

只读核对先前本机隔离测试的四个已结束任务。每行对应一个独立实验，代码版本、输入和检查项有所变化。未完成的中止实验未纳入。计时取 `debug_jobs.body` 的 `finishedAt - startedAt`，不含排队记录建立前的准备时间、人工确认和后续独立复查。

| 北京时间开始 | 测试内容 | 阶段计数 | 候选尝试 | 任务耗时 | 结果 |
|---|---|---:|---:|---:|---|
| 16:19:59 | 原始放大要求 | 5 | 1 | 71.0 秒 | 尺寸达到 432×432。该计划未查整页溢出 |
| 16:30:05 | 加查居中与首屏 | 8 | 3 | 156.0 秒 | 桌面通过，另查手机发现横向溢出 21px |
| 16:34:35 | 核对父容器和居中 | 12 | 5 | 255.5 秒 | 重复失败后停止，未交付候选 |
| 16:44:56 | 尺寸、居中与首屏复测 | 7 | 2 | 106.6 秒 | 首个候选 1008×1008，修正后达到 432×432，两端独立复测见[记录](agent-tools.md#2026-12-15-本地复验) |

这些时间不能用来估算线上平均耗时或单次推理耗时。此前的 74 次请求是多轮开发验证的累计数。[checkpoint](../src/lib/debug/store.ts#L191) 在阶段调用前计数，[chatText](../src/lib/llm.ts#L121) 读取完整响应后返回文本，未把供应方用量和分阶段耗时绑定到每条用户消息。当前记录无法准确分摊模型、编译、浏览器和等待各占多少。

## 5. 能力处理清单

“移除”指撤出用户语义决策路径。先让替代能力通过对照测试，再删除旧分支。不能一次性清空所有正则、保护检查或历史兼容逻辑。

### 直接复用

| 现有能力 | 复用边界 |
|---|---|
| [会话与授权](../src/lib/session.ts#L26)、[版本链](../src/lib/context/project.ts#L30)、[讨论事务](../src/lib/design/store.ts) | 每次工具调用按作者、项目和版本重新校验。保留换题隔离、已取消内容过滤、恢复分支和请求重放 |
| [受限工作台](../src/lib/debug/workbench.ts#L10) | 复用只读文件索引、局部读取、搜索、首屏观察、数值测量、隔离测试。只在授权的版本与范围内执行 |
| [Web 构建](../src/lib/web/build.ts)、[数据生成](../src/lib/codegen.ts)、[数据构建](../src/lib/builder.ts) | 游戏、网站、工具、通用前端共用 Web 路径。数据应用继续使用受限结构。保护原有数据与业务标识 |
| [布局](../src/lib/qa/debug_layout.py)、[交互](../src/lib/qa/debug.py)、[样式](../src/lib/qa/paint.ts)、[临时库](../src/lib/qa/debug-data.ts) | 复用可测指标、隔离运行和双重读回。保留实际失败与未验证的区别 |
| [差异评审](../src/lib/orchestrator.ts#L28)、[修复证据](../src/lib/modules/verification.ts#L35)、[提案预览](../src/app/api/projects/%5Bid%5D/proposals/%5BproposalId%5D/preview/route.ts#L12)、[版本提交](../src/lib/store.ts#L615) | 模型可以提出修改，不能代表作者确认。版本、保护修订、产物摘要和发布授权继续由程序核实 |

### 改造现有能力

| 改造对象 | 具体动作 | 验收观察点 |
|---|---|---|
| [意图入口](../src/lib/agent-intent.ts#L46)、[讨论](../src/lib/design/iteration.ts#L58)、[专业角色](../src/lib/agents/team.ts#L40) | 让不同入口共用首轮决策结果。已有讨论能直接给出明确行动时，复用该判断，避免再叠加一次固定的分类调用 | 能追溯每条新自然语言消息的真实决策。无模型时保留输入和当前状态，无法判断时明确告知 |
| [项目记忆](../src/lib/context/project.ts#L116)、[应用答疑](../src/lib/chat/answer.ts#L30)、[视觉选区](../src/components/VisualCheck.tsx#L126) | 将近期原话、当前事项、所指版本与按需证据分开。独立传递选区引用、用户要求、观察和建议，区分拒绝、补充和采纳 | “刚才那个”能指向未确认候选或具体失败任务。没有证据时不能把计划当成已实现功能 |
| [调试循环](../src/lib/debug/service.ts#L405)、[交付检查](../src/lib/debug/delivery.ts#L32) | 复用同一目标与有效证据。验收方法错误优先重测同一候选，编辑错误交回开发。重新规划不能丢掉未通过的用户目标 | 可区分验收错误、代码错误、环境不可用和未复现，重试原因可追踪 |
| [工作台](../src/components/Workspace.tsx#L196)、[运行事件](../src/app/api/runs/%5Bid%5D/stream/route.ts)、[调试轮询](../src/components/debug/useDebug.ts#L40) | 把请求接收、模型理解、最新发现和候选状态串起来。允许提交补充，但不允许两次并发写同一草稿 | 第二条消息能指向在途任务。真实进度可恢复，过期结果不能覆盖新目标 |
| [开发名额](../src/lib/store.ts#L361)、[调试租约](../src/lib/debug/store.ts#L155) | 区分对话、开发和浏览器资源。先测量资源瓶颈再调整互斥范围。繁忙时保留用户输入和仍有效的判断 | 双作者分别验证普通开发、并行调试及一边调试一边答疑。确认跨项目隔离、取消释放和迟到结果拒绝 |

### 移除或降级的决策逻辑

| 现有位置 | 应撤出的决策 | 必须保留的职责 |
|---|---|---|
| [讨论历史](../src/lib/design/consistency.ts#L52)、[记忆约束](../src/lib/context/project.ts#L76) | 用固定句式再次判断换题、用动词推断某条约束已被取代 | 保存原话来源与已确认决定，由模型识别否定、继承和换题。已生效的保护规则只能走正式变更流程 |
| [runs](../src/app/api/projects/%5Bid%5D/runs/route.ts#L92) 与 [decide](../src/lib/dialogue.ts#L50) | “算了”“不用了”等独立文本绕过意图模型，存在待确认方案时可能直接取消 | 明确点击取消、确认、恢复和相同请求重放保持幂等。新发的自然语言即使措辞相同也须结合上下文理解 |
| [agent-intent](../src/lib/agent-intent.ts#L77) 与 [change-intent](../src/lib/web/change-intent.ts#L61) | 用样式关键词改变模型路由、删除外观标记，或因有待确认方案就将修复改成普通修改 | 只读限制、提案互斥、版本冲突要保留。无法安全执行时阻止写入并反馈限制，不能悄悄替换任务 |
| [诊断问句](../src/lib/chat/diagnosis.ts#L9)、[历史匹配](../src/lib/debug/store.ts#L124)、[本地回答](../src/lib/dialogue.ts#L55) | 把匹配到的词直接当作问题类型或目标任务 | 可用关键词召回候选记录。模型依据指代与证据选择，程序限制可见范围。版本、字段等事实仍由程序读取 |
| [视觉文本解析](../src/lib/debug/visual-request.ts#L2)、[编辑协议](../src/lib/web/model.ts#L369)、[验收推断](../src/lib/debug/plan.ts#L308)、[检查标题](../src/lib/debug/targets.ts#L9) | 从中文措辞解析倍数、锁定只改 CSS、推导必检项，或仅用检查标题判断验收意图 | 保留结构化指标、动作白名单、目标引用、几何计算及验收方法与目标类型的匹配校验。不能再用页面文案验证滚动 |
| [数据修改](../src/lib/dialogue.ts#L162)、[保护规则](../src/lib/protection.ts#L6)、[能力说明](../src/lib/chat/capabilities.ts#L84) | 根据字面增删词推断授权、决定目标字段或判定是否需要服务端能力 | 以明确目标和授权检查真实差异。字段标识、已有记录、外部服务边界和用户确认必须继续受保护 |

**避免误删。** [shouldPlan](../src/lib/design/intent.ts#L4) 在本次生产源码检索中未发现入口调用，仍有离线测试引用。[webIntent](../src/lib/orchestrator.ts#L181) 只在缺少已确认类型时兜底。[classifyIssue](../src/lib/debug/http.ts#L79) 主要服务无模型的旧路径。不能仅凭函数名就把它们算成正常请求的首轮分类器。历史重放与新自然语言输入要分别验证。

### 需要新增

1. **统一的请求记录。** 关联原始消息、简短决策、目标对象、操作权限、基准版本、候选与后续更正。请求去重覆盖首轮模型调用前后。直接按钮和新自然语言请求使用不同来源标记。
2. **按需能力目录。** 首轮只暴露能力摘要，选中后提供详细参数。封装已有历史、方案、源码、预览和失败记录查询。返回来源、版本、范围和缺失原因。允许独立只读查询并行。
3. **阶段成果与恢复。** 逐项目标记录已验证、失败、未核实和受阻原因。安全可分离的成果可试用，继续处理时先校验基准版本和相关依赖。未获授权不自动提交。
4. **请求级观测。** 关联接收时间、首个有效反馈、首次可预览、完成时间、模型请求及用量、工具耗时、重试理由和最终状态。区分等待、模型、构建、浏览器各阶段。缺失用量标为未知。统计日志不保存原始聊天、源码、图片、密钥或业务行。

## 6. 下一步与验证边界

建议首个实现切片选择**“刚才为什么修改失败了？”**。这条只读路径能同时验证历史指代、精简输入、工具选择、证据引用和首次反馈，无需先改写开发和提交事务。

| 对照输入或状态 | 应观察到的行为 |
|---|---|
| “刚才为什么修改失败了？”与“刚才那次怎么没弄成？” | 首次理解只用近期会话和必要状态，再读同项目相关任务。已有明确构建错误时不启动浏览器，不创建候选 |
| “蛇为什么不动？”与“蛇不动了，帮我修好” | 区分解释和修改授权。两者都可查证，只有后者进入修改。若用户指向旧版本，不能拿当前版本冒充 |
| “那个再大一点”分别接在已确认修改和未确认提案之后 | 目标与修改基准可追溯。出现多个合理对象时，先查当前选择，再提出一个影响结果的问题 |
| 正在处理时补充“底下的按钮也一起放大” | 判断是否补充当前任务。保留有效成果并重测受影响项。旧任务不能越过版本与授权检查 |
| 同一请求重发、用户主动重问、模型不可用 | 传输重放不重复调用。新的自然语言消息需重新理解。无模型时不退回关键词分流，不冒充已执行 |

**本次验证**　只改文档。关闭模型并使用隔离数据目录运行以下 8 组现有脚本，共 43 条 PASS。另做了第 4 节的局部对照、计时和历史记录复核。本轮没有发起真实模型请求，也没有修改线上项目。以下测试验证现有机制，不代表 P0-6 已实施。

| 验证范围 | 在项目根目录设置 `ATOMS_LLM_DISABLED=1` 后执行 |
|---|---|
| 入口、角色、上下文与交接 | `node scripts/test-agent-entry.mjs`、`node scripts/test-agent-team.mjs`、`node scripts/test-project-context.mjs`、`node scripts/test-design-handoff.mjs` |
| 诊断、计划、工具与浏览器 | `node scripts/test-debug-diagnosis-chat.mjs`、`node scripts/test-debug-plan.mjs`、`node scripts/test-agent-workbench.mjs`、`node scripts/test-debug-service.mjs --browser` |

后续验收需在同一环境、同一模型和同一组输入下记录改造前后数据。覆盖五类应用，分别核对同义改写和不同上下文下的同一句话。先比较意图与授权是否正确、首次有效响应和最终成果，再分析请求次数与成本。不能靠省略必检项缩短等待。
