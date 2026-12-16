# P0-6 S0 统一接口契约 v1

[准备工作总览](README.md) · [架构设计](../p0-6-agent.md) · [可执行契约](../../src/lib/agents/contracts.ts) · [反例测试](../../scripts/test-p06-contracts.mjs)

**状态**　`p06.v1` 是四个开发会话的交接基准。[S1 试点](../p0-6-s1.md)已接入当前草稿的只读查询。其他入口、可写能力和多修订执行保留为目标契约。

## 1 共同约定

- 对外消息声明 `protocol: "p06.v1"`。不接受未知协议、额外字段和客户端指定的作者、租约、执行器或模型。模型与工具内部载荷由宿主绑定协议。字段、长度、枚举和可选性以 [contracts.ts](../../src/lib/agents/contracts.ts) 为准。
- 所有标识为不透明字符串。当前格式限 1～100 位英文字母、数字、下划线和连字符。序号与修订从 1 开始，时间戳为 Unix 毫秒，耗时为毫秒。统计中未知值写 `null`，不能以 0 代替。
- **模型解释语义，宿主核实授权。** 对话内容、报告、审批意见和截图都不能自行授予写权限。宿主只校验结构、来源、能力、状态和权限。不得再用关键词改写意图、复杂度或验收目标。
- 自然语言请求与明确操作分开。输入“算了”仍要理解所指对象。点击绑定任务的停止按钮、确认已有候选、恢复快照或重放同一请求，不重新生成用户意图。保留直接开发入口。走需求讨论的项目须明确确认当前方案后才能交接首次开发。
- 破坏兼容性的改动需新协议版本。新增字段也会被旧版严格校验拒绝，须先更新消费端与契约测试，再切换生产者。历史对象继续按原记录版本读取。

## 2 请求与回执

以下路径相对站点根地址，部署到子路径时沿用 [appPath](../../src/lib/app-path.ts)。`conversationRef` 由宿主签发并解析为当前会话范围，尚未建项目时不要求项目 ID。

| HTTP | 输入与成功结果 | 失败与重放 |
|---|---|---|
| `POST /api/agent/requests` | `submit` → 202 `receipt`。接收事务写入请求、去重键和序号 1 的事件后再回应 | 同范围同键同载荷返回既有请求进度，同键不同载荷 409。新发同样文本用新键 |
| `GET /api/agent/requests/{id}` | 200 `snapshot`。返回最近序号、任务状态、当前修订、结果引用与可执行操作 | 未授权或不存在统一 404。重新校验授权与基准，禁用共享缓存 |
| `GET /api/agent/requests/{id}/stream` | SSE，`id` 为十进制序号，`data` 为单条 `event` | 只发送大于 `Last-Event-ID` 的事件。断档先取快照，不能靠重发用户消息恢复 |
| `POST /api/agent/requests/{id}/cancel` | `cancel` → 200 最新快照。路径为被停止的请求，正文 `requestId` 为本次取消的幂等键 | 比对 `expectedRevision`。已结束则返回原结果。过期修订不得停止后来启动的任务 |

**提交样例**

```json
{
  "protocol": "p06.v1",
  "requestId": "r8",
  "conversationRef": "conv1",
  "text": "刚才为什么修改失败了？",
  "relatedTask": "t7",
  "view": { "kind": "draft", "ref": "v6" }
}
```

**受理样例**

```json
{
  "protocol": "p06.v1",
  "requestId": "r8",
  "receivedAt": 1797321600000,
  "lastSeq": 1,
  "progressPath": "/atoms-mini/api/agent/requests/r8"
}
```

`requestId` 在授权范围内唯一。签名覆盖用户文本、视图、关联任务、回复、选区及附件引用，排除时间戳等传输字段。补充和主动重问均生成新请求。原子去重发生在第一次调用 LLM **之前**。任务未决时接收新的关联消息，不能因此启动第二个并发写入者。

受理前返回 `requestError`，包含协议、错误码和可展示消息。400 对应 `invalid_request`，404 对应 `not_found`，409 区分 `stale` 和 `key_conflict`，429 对应 `rate_limited`，503 对应 `unavailable`。已受理后通过请求事件返回处理结果。模型无效、证据不足或资源繁忙不得伪装成成功答复。开发名额不足时保留已完成判断，展示继续入口，不自动排队。

## 3 决策与取证

主文档的[首轮输入与输出](../p0-6-agent.md#3-首轮输入与决策)和[取证返回](../p0-6-agent.md#4-记忆与按需取证)是契约测试直接读取的示例。

| 契约导出 | 生产者 → 消费者 | 关键字段及责任 |
|---|---|---|
| `firstTurn` | 会话读取 → 主 Agent | `message / recent / state / capabilities / skills?`。近期按需取 3～5 轮，最多 10 条短消息，优先保留指代对象，较早事实按需查。首轮不带完整项目、图片、浏览器结果或全量工具参数 |
| `decision` | 真实模型 → 决策校验 | `intent / relation / summary / goals / preserve / uncertainties / next`。多个目标分别引用用户来源，保留项不与目标共用编号 |
| `decisionRecord` | 宿主 → 执行记录 | `requestId / taskId / revision / decisionId / modelCallId / decision`。只有实际调用产生有效结果才能写入决策，失败另记调用结果 |
| `skill` | 受信任注册表 → 主 Agent | `id / version / purpose / capabilities / independentReview`。发现阶段只提供名称和用途，加载方法不扩大权限 |
| `tool` | 受信任注册表 → 执行器 | `inputSchema / resultSchema / effect / resource / timeoutMs / cancellable / reusable`。绑定内置实现，模型无法指定实现文件或任意命令 |
| `toolCall` | 宿主 → 单个工具 | `callId` 关联请求、决策和任务修订。`ref` 指向已授权对象，`argsRef` 指向经过能力专属校验的参数，`deadlineAt` 不得晚于任务期限 |
| `toolResult` | 工具 → 主 Agent | 成功交回 `facts` 与可补查的 `more`。不可用返回 `code / retryable`，另行核对调用、来源与版本。事实本身可表示实测失败 |

### 首轮处理顺序

1. 读取受限的会话短记录，先给模型当前用户原话，独立标注历史消息、待确认对象和选区。不得先调用完整 `projectContext`、读取全部源码、运行浏览器后再裁掉这些字段。
2. 使用服务端真实模型。允许首页讨论和已有项目追问的首个调用直接满足决策契约。无需固定的第二次产品分类，也不要求输出复杂度等级。
3. 对模型返回执行 `decision.safeParse` 和 `referencesInScope`。后者只检查当前输入中出现过的引用、用户来源和可见能力。调用宿主仍须验证身份、对象用途、版本、真实授权、模型输出是否有依据。服务端不能把校验失败自动改写成另一种意图。
4. 判断 `next.action`。`answer` 给出答复和证据引用，`clarify` 提出关键选择，`inspect` 请求事实，`skill` 加载方法，`prepare` 仅提出生成建议。只读决策不得生成候选。确认、发布和恢复不属于模型动作。
5. 新证据按授权后的引用集合重新绑定，记录新决策与上一步工具调用。不能把工具文字登记为用户命令。无效响应只反馈缺失项，无法取得真实决策时明确受阻，保留输入。

**S1 能力范围**　只装配 `task.result`、`version.summary`、`build.location`。接口枚举包含后续能力，枚举存在不代表已授权或已安装。S1 不向主 Agent 提供写入能力。发现缺少实现时反馈能力不足，不进入旧的修改链路。

**S1-05 只读适配**　单次只查一项时，[模型适配器](../../src/lib/agents/decision.ts)接收四个必填字符串 `intent / action / ref / summary`。模型选择意图和能力，或选择澄清、说明入口范围。当前任务用 `task`，草稿用 `draft`，之前查过的另一项任务按当轮目录使用 `prior1` 等临时引用。宿主将同一引用和目的绑定到相应字段，补入当前消息来源及只读权限，再验证完整 `decision` 和引用范围。冲突、伪造引用或附带执行参数均不能触发工具。此适配只覆盖单目标查证，不能用来授权后续写操作。对外提交、回执、SSE 和快照仍沿用 `p06.v1`。

**证据复用范围**　同一授权范围、基准、产物摘要、工具和参数版本、视口、操作路径、临时数据和采样条件均相符才可复用。探针、普通执行、手机与桌面分别记录。照片或截图只能经原有视觉授权进入视觉模型。缓存命中记录原证据引用，不伪造新观测。

## 4 任务与事件

`requestId` 标识一次提交，`taskId` 标识持续工作，`revision` 标识一组有效目标。受理时分配本轮工作标识。用户所指的历史对象单独记录为 `relation.ref`。样例中 `r8` 的只读问答归入新任务 `t8`，查询的历史任务 `t7` 保持失败终态。已关联的补充可以推进原任务，独立插问单独跟踪。一个请求事件流的 `taskId` 不得中途替换。每次取证、生成和提交都在同一授权范围内检查修订。

| 起点 | 可到达的普通状态 | 触发条件 |
|---|---|---|
| received | understanding | 受理后进入首次理解 |
| understanding | investigating、executing、waiting、delivered | 取证、获准执行、需要澄清或直接答复 |
| investigating | understanding | 返回证据或缺失原因 |
| executing | understanding、verifying、delivered | 新发现需要复核、产生隔离候选或已完成合法确认事务 |
| verifying | understanding、waiting、delivered | 需要调整、等待用户确认、首版或报告交付 |
| waiting | understanding、executing | 新消息补充或明确确认已有对象 |
| blocked | understanding | 用户继续处理，重新检查基准与授权 |
| delivered、failed、cancelled、superseded | 无 | 原任务不可重新写入。后续工作关联新任务 |

`allowsTransition` 还允许非终态进入受阻、取消、失败或过期。状态相同的进度更新只写事件。`taskRevision.lastMessageSeq` 标识纳入判断的消息序号。关联消息到达后要先判断其影响，尚未判断完不得提交旧候选。插问不改变目标，更正或撤回时原子更新修订。租约丢失、取消或修订变化后，迟到结果只能留作历史。

**事件样例**

```json
{
  "protocol": "p06.v1",
  "requestId": "r8",
  "taskId": "t8",
  "revision": 1,
  "seq": 2,
  "at": 1797321601500,
  "kind": "understood",
  "summary": "正在核对上次修改停止在哪一步。"
}
```

- 首条是 `received`。后续可发 `understood`、`evidence_ready`、`candidate_ready`、`verification_updated`。只报告真实进展，不生成模拟百分比。
- `waiting_for_user`、`completed`、`blocked`、`cancelled`、`failed` 对本次请求互斥。等待确认或受阻可以结束请求，原任务仍能由新请求推进。`blocked` 和 `failed` 必须有 `errorCode` 中的原因码。
- `eventLog` 校验从序号 1 开始、已去重的完整流或活跃前缀。网络重发由客户端先去重。单调连续序号、状态更改和唯一终态由存储事务保证。关闭 SSE 不等于取消任务。
- 取消先撤销写入资格，再向模型和执行器传递中断信号。重启后先读原记录，不能因外部调用结果未知就自动再发。

**断线恢复样例**

当事件过期或收到结束事件时，客户端按 `progressPath` 读取快照。以下示例接续主文档的构建失败取证，用于校验接口。快照保存该请求最后一次事件对应的任务状态，后续请求不能回写它。操作列表按当前授权和版本重新计算。

```json
{
  "protocol": "p06.v1",
  "requestId": "r8",
  "task": { "taskId": "t8", "revision": 1, "lastMessageSeq": 8, "state": "delivered", "baseVersionId": "v6" },
  "lastSeq": 4,
  "terminal": "completed",
  "summary": "已查明上次修改停止的原因。",
  "result": {
    "text": "候选样式表有一条规则没有闭合，构建停止。没有生成新版本，草稿仍是 V6。",
    "evidence": ["e1", "e2"]
  },
  "actions": ["reply"]
}
```

完成与等待选择时，快照必须包含可直接展示的 `result`，澄清选项放在 `result.options`。证据编号只能来自当前用户可见的事实。受阻或失败时提供原因码及可见说明。原任务过期时请求流以 `cancelled` 结束，任务状态保留 `superseded`。所有结束快照移除取消操作。

## 5 验证、交付与统计

`observation` 关联 `goalId / checkId / methodVersion / artifactHash`。`passed / failed` 必须附证据，`unverified / blocked` 分别表示不足以判断和受阻。旧检查中的 `needs_review` 对应未核实，`skipped` 需附原因并保留未覆盖状态。不能把两者当作通过。

`delivery.required` 来自宿主冻结的目标和必检项。`delivery` 校验检查编号唯一、必检项未丢失、方法与目标对应、所有结果指向同一产物。更改方法需记录新旧差异并复核基准。禁止模型自行缩减必检列表。

| 状态 | 结构条件 | 接入时仍须检查 |
|---|---|---|
| verified | 必检项齐全、全部结果通过 | 真实证据来源、修复前失败、保护冲突、版本与候选签名 |
| trial | 有未核实项，无已知失败或阻断 | 允许试用的资格、独立复核、明确未验证范围，不得声称已通过 |
| blocked | 不得附可确认提案 | 展示失败与可续做内容。安全分离的目标要重新构建成独立候选并确认 |

`metric` 只接受请求与阶段标识、阶段类型、结果、耗时和 Token 数。客户端可见时间与服务端耗时分开计量，关联模型调用时用 `spanId` 对应真实调用标识。不要写入原始对话、访问令牌、源码、业务行、图片和模型原始响应。能力白名单、文本长度与结构校验均不能替代脱敏和鉴权。

**验收命令**　项目根目录执行 `node scripts/test-p06-contracts.mjs` 和 `npm run typecheck`。S0 只验证结构和纯函数，不声明路由已存在、数据已落库或真实模型已按新协议输出。
