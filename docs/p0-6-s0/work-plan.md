# P0-6 开发任务与文件分工

[准备工作总览](README.md) · [统一契约](contracts.md) · [改造前基线](baseline.md) · [D01～D14 原始验收要求](../p0-6-agent.md#11-验收清单)

**当前阶段**　2026-12-16 已完成 S1-01～04 [开发交接](../p0-6-s1.md)和 S1-05～06 [本地验收](../p0-6-s1-acceptance.md)。后续已完成 [S2～S5 开发和本机联合验收](../p0-6-delivery.md)。本表保留立项时的划分和门槛。

## 1 文件归属

同一文件只有一个写入方。表中“拟增”表示未来路径。只有相应批次启动后才创建。路径相对仓库根目录，方括号表示现有动态路由。

| 会话 | 负责范围 | 现有文件或目录 | 拟增文件与测试 |
|---|---|---|---|
| Atoms-demo-1 | 请求接入、事务、租约、取消和版本 | `src/app/api/` 下的路由、`src/lib/session.ts`、`store.ts`、`orchestrator.ts`、`debug/http.ts`、`debug/store.ts`、`debug/service.ts`、`design/store.ts`、`design/service.ts` | `src/app/api/agent/requests/`、`src/lib/agents/requests.ts`、`src/lib/agents/events.ts`、`scripts/test-p06-requests.mjs` |
| Atoms-demo-2 | 契约、主 Agent、会话记忆、模型接入和集成 | `src/lib/agents/contracts.ts`、`agents/team.ts`、`agent-intent.ts`、`context/`、`chat/`、`dialogue.ts`、`llm.ts`、`design/agent.ts`、`design/iteration.ts`、`design/consistency.ts`、`scripts/test-p06-contracts.mjs`、`scripts/test-m1.mjs`、项目文档 | `src/lib/agents/decision.ts`、`src/lib/agents/context.ts`、`src/lib/agents/registry.ts`、`src/lib/agents/metrics.ts`、`scripts/test-p06-decision.mjs` |
| Atoms-demo-3 | 工作台、首页、讨论与视觉输入、进度和交互 | `src/components/Workspace.tsx`、`NewProject.tsx`、`VisualCheck.tsx`、`RunHistory.tsx`、`src/components/debug/`、`src/components/design/`、`src/app/` 下相关页面和界面样式 | `src/components/agent/RequestCard.tsx`、`src/components/agent/useAgentRequest.ts`、`scripts/test-p06-ui.py` |
| Atoms-demo-4 | 受限工具、生成适配、验收与独立对照 | `src/lib/debug/workbench.ts`、`debug/plan.ts`、`debug/targets.ts`、`debug/visual-request.ts`、`debug/delivery.ts`、`debug/data-delivery.ts`、`debug/diagnosis.ts`、`debug/source-review.ts`、`src/lib/qa/`、`src/lib/web/`、`src/lib/visual.ts`、`src/lib/revise.ts`、`src/lib/codegen.ts` | `src/lib/agents/tools.ts`、`scripts/test-p06-tools.mjs`、`scripts/test-p06-compare.mjs`、`scripts/test-p06-compare.py` |

同一行省略的库路径前缀为 `src/lib/`，组件文件同理。未列出的文件先在任务卡补充唯一写入方。`scripts/test-p06-baseline.mjs`、`scripts/test-p06-workspace.py`、`scripts/p06-meter.mjs` 和 [baseline.json](baseline.json) 随 S0 冻结。后续比较使用新适配器，不把旧测试改成只适配新接口，也不覆盖原证据。

### 交接规则

**S1 文件补充**　1 负责 `src/app/api/agent/requests/http.ts` 及存储事务。2 负责 `src/lib/agents/runtime.ts`、`.env.example`、`scripts/test-p06-readonly.mjs` 与配套 Python 浏览器脚本。3 负责 `src/components/agent/RequestCard.module.css`。4 在 `src/lib/agents/sources.ts` 中使用 1 提供的只读事务封装短记录和按需查询。入口不加载完整项目对象。独立对照仍由 4 负责。

- **1 → 2、4**　提供经鉴权的会话短记录和按范围查询结果的方法，返回脱敏证据引用与版本。其他会话不直接改存储和 SQL。
- **2 → 1、3、4**　维护协议版本、校验结构、模型调用与目录。增改字段先变更契约和反例，再通知消费方。其他会话不复制一份并自行扩展枚举。
- **4 → 2**　提供工具实现、输入输出校验、资源和副作用声明。2 负责注册。工具不能自行在会话间读取或写回项目。
- **1 → 3**　提供请求回执、快照、SSE 和可用操作。3 负责按序号去重与恢复。前端只使用可见摘要，不能直传候选源码、作者或发布授权。
- **2 负责联合验收**　汇总每批结果，统一处理全量构建与测试入口。各组使用独立数据目录和端口。修改共享入口前核对工作区差异，不重置、暂存或提交其他会话的文件。

## 2 S1 首批任务卡

唯一交付场景为**追问上一次任务为何未成功**。允许答复、查证和必要澄清。只读试点不分配开发名额、不开放生成、修复和发布。能力不足时返回明确范围，不静默切换到旧写入路径。

| 任务 | 负责人 | 依赖 | 交付及完成条件 |
|---|---|---|---|
| S1-01 请求受理与短记录 | 1 | S0 | 提交前鉴权及幂等，落库后 202。提供快照、结果索引、断线续读与取消。旧记录没有依据时返回缺失。并发重发只有一次有效模型执行 |
| S1-02 轻量决策 | 2 | S0，联调依赖 01 | 真实 LLM 判断指代与只读范围。首轮不调完整项目上下文，不读源码、截图、控件树或失败详情。模型不可用时不退回本地语义路由 |
| S1-03 查询工具 | 4 | S0，联调依赖 01 | 封装 `task.result`、`version.summary`、`build.location`。覆盖无记录、选错版本和跨作者拒绝。明确构建失败时零浏览器启动 |
| S1-04 反馈界面 | 3 | S0，联调依赖 01 | 首次显示受理与理解，引用对应任务和版本。断线按序续读，停止后不展示迟到结果。交互测试覆盖未完成状态 |
| S1-05 串通只读流程 | 1、2，各自仅写所属文件 | 01～04 | 路由经 1 调用 2 的主 Agent，2 调用 4 注册工具。3 只消费事件。相同问题的重传与主动追问分开，不能创建任何新修改任务或候选 |
| S1-06 独立对照与放行 | 4 采集，2 集成 | 05 | 使用 B07、B08 和 D02 额外同义问法。核对正确任务、依据、首轮读取、有效响应、模型调用与写入计数。失败结果保留，不能将 HTTP 200 当作通过 |

**联合验收分工**　1 负责 `scripts/test-p06-recovery.mjs`、请求历史和取消恢复。2 负责 `scripts/test-p06-joint.mjs`、只读决策适配、联合构建与验收记录。3 负责只读复现入口与界面反例。4 独立维护 `scripts/test-p06-compare.mjs`、`scripts/test-p06-compare.py` 和测试进程计量器 `scripts/p06-compare-meter.mjs`。测试替身只用于接口和界面状态验证，不能代替真实模型与浏览器验收。

## 3 后续批次与依赖

| 批次 | 可独立推进的工作 | 放行前置与证据 |
|---|---|---|
| S2 统一理解 | 2 合并入口决策和历史指代，1 接入首页与讨论路由，3 分离选区和建议，4 核对取证范围 | S1 通过。换说法、否定、换题和恢复分支可追溯。按入口撤销旧关键词覆盖，保留只读和权限限制 |
| S3 候选与验证 | 4 接入生成、检查与纠错，2 维护目标来源，1 绑定证据和确认事务，3 展示差异及试用 | S2 通过。B01～B06 双向对照，正确候选错测时不重写实现。五类应用分别复测 |
| S4 在途协作 | 1 实现任务修订、租约与并发，2 判断补充关系，3 支持插问和中断恢复，4 核对隔离与部分成果 | S3 通过。B09 重新测试两个项目与第三项繁忙。只在负载有依据后调整调试互斥，不能简单删除限制 |
| S5 联合交付 | 4 采集独立案例，1 验证幂等和回退，3 验证浏览器与移动端，2 汇总实测 | S4 通过。执行完整回归、真实五类应用、根路径与子路径、双作者隔离。取得明确授权后另做发布和独立访客验收 |

## 4 验收责任矩阵

| 场景 | 首次覆盖 | 主验收方 | 对照材料 |
|---|---|---|---|
| D01 重发、重问与按钮 | S1 | 1 | 请求键、决策关联、事件顺序和实际调用次数 |
| D02 同义追问 | S1 | 4 | B07、B08、任务证据与只读副作用计数 |
| D03 引用与恢复 | S2 | 2 | 草稿、候选和历史三组同句对照 |
| D04 只读与修复 | S1 只读，S3 修改 | 2 | 授权范围、无写入及明确请求后的候选 |
| D05 尺寸与局部否定 | S3 | 4 | B01～B04、目标来源与尺寸实测 |
| D06 滚动和长页 | S3 | 4 | B05、B06 与正常长页 |
| D07 纠正错误检查 | S3 | 4 | 同一候选摘要，以及实际有缺陷的反例 |
| D08 补充、取消与迟到 | S4 | 3 | 事件序列、目标修订和最终版本 |
| D09 部分交付 | S4 | 1 | 可分离与不可分离对照，重新签发候选 |
| D10 模型及服务失效 | S1 起，S4 完整 | 1 | 停机、断线、重启和租约回收 |
| D11 容量与隔离 | S4、S5 | 1 | B09、两个独立作者、实际重叠时间和忙碌提示 |
| D12 保护、确认与发布 | S3、S5 | 1 | 重复确认、规则变化、草稿及访客版本 |
| D13 视觉授权 | S2、S3 | 3 | 过期选区、无视觉模型与图片发送范围 |
| D14 性能与成本 | S0～S5 | 2 | 原始采集摘要和同条件对照，含失败、中止和缺失值 |

交接时记录任务编号、实际改动文件、测试环境、运行命令、模型请求数、成功与失败项、未验证范围及回退方法。放行前核对旧版可读、无重复写入、无自动发布。发生回退时先停止新请求进入相应试点，已有请求按绑定版本收尾，不能同时交由新旧执行器处理。
