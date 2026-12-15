# Atoms Mini 核心业务流程

下图存档于 `e93325d` 阶段。最新流程见下方可编辑图和[视觉检查、角色协作与项目服务](agent-tools.md)。目前即使无法完整复现，也可在证据充分时生成待试用方案。

![Atoms Mini 从需求、生成到迭代与发布的业务流程](atoms-business-flow.png)

## 可编辑流程图

```mermaid
flowchart TD
    Start["作者描述要做的应用"] --> Choose{"需求是否明确"}
    Choose -->|明确| Direct["直接开发"]
    Choose -->|需要澄清| Discuss["需求 Agent 多轮追问并整理方案"]
    Discuss --> ConfirmPlan["作者确认需求方案"]
    Direct --> Generate["开发 Agent 生成 Web 源码或数据应用结构"]
    ConfirmPlan --> Generate
    Generate --> Build{"平台编译与校验"}
    Build -->|通过| Draft["保存首版草稿"]
    Build -->|未通过| FirstFail["显示失败原因，作者补充或重试"]

    Draft --> Workspace["在工作台操作当前草稿"]
    Workspace --> Iterate{"作者在工作台发起下一步"}
    Iterate -->|询问原因或行为| Answer["答疑 Agent 根据当前源码、需求和版本解释"]
    Answer -->|继续使用当前草稿| Iterate
    Iterate -->|视觉检查| Vision["点选或框选首屏，分析视觉效果"]
    Vision -->|将建议填回输入框，由作者发送| Iterate
    Iterate -->|新增功能或调整| Change["产品经理核对用户原话，开发 Agent 生成候选"]
    Change --> Review["平台检查差异、保护规则与数据影响"]
    Review --> Apply
    Iterate -->|反馈故障| Debug["调试 Agent 制定复现步骤和验收标准"]
    Debug --> Baseline{"隔离浏览器能可靠复现故障吗"}
    Baseline -->|无法完整复现| Evidence["对照源码、样式及同版本运行记录"]
    Evidence -->|证据不足或超出能力| Keep["返回报告，保留当前草稿"]
    Evidence -->|可以在项目内处理| Trial["生成候选并构建，独立复核修改"]
    Trial -->|存在已知失败| Keep
    Trial -->|标明未核实项，作者独立试用| Apply
    Baseline -->|已复现且仅复现模式| Keep
    Baseline -->|已复现且允许修复| Fix["开发 Agent 根据原版证据生成修复候选"]
    Fix --> Check{"隔离浏览器按原计划复测目标和回归项"}
    Check -->|全部必检通过| Apply{"作者确认待应用方案"}
    Check -->|失败且预算允许| Fix
    Check -->|证据不足或达到上限| Keep
    Apply -->|确认| NewDraft["平台复核版本与证据，保存新草稿"]
    Apply -->|取消或方案失效| Keep
    NewDraft --> Workspace
    Keep --> Iterate

    Iterate -->|作者主动发布草稿| Publish["平台固定线上版本，生成访客链接"]
    Publish --> Visit["访客打开并使用已发布应用"]
    Publish -->|作者另行公开分享| Share["资源库保存共享版本快照"]
    Share -->|允许 Remix| Remix["访客复制为自己的独立项目"]
    Remix --> Workspace

    classDef human fill:#fff0d9,stroke:#ad6e0f,color:#4d330e;
    classDef agent fill:#ece9ff,stroke:#6f5dcc,color:#35256c;
    classDef result fill:#e1f5ee,stroke:#2e8b70,color:#14523f;
    class Start,ConfirmPlan,Iterate,Apply human;
    class Discuss,Generate,Answer,Change,Debug,Fix agent;
    class Draft,NewDraft,Publish,Visit,Share,Remix result;
```

## Agent 和平台的职责

Agent 代表流程中的模型职责。平台负责调度模型调用并执行校验、存储和发布。

| 职责 | 主要工作 |
| --- | --- |
| 需求 Agent | 多轮澄清，整理目标、约束、产品方案和验收标准，把最新确认的方案交给开发流程。 |
| 开发 Agent | 按应用类型生成 React 与 CSS，或给出数据模块和字段结构。根据用户要求与当前版本准备修改或修复候选。 |
| 答疑 Agent | 根据当前源码、已确认需求、版本和有效对话回答问题。工作台的项目洞察可帮助定位控件和相关源码。 |
| 调试与测试 Agent | 根据故障描述拟定操作与预期。复现后结合证据提出修复候选，平台用同一组操作和必检项复测。无法完整复现时，根据源码和运行记录决定能否提供待试用方案。 |
| 视觉 Agent | 用户点击分析后，结合隔离首屏、选区和可选的参考图评审布局。将建议带回对话前先由用户查看。 |
| 平台 | 编译与沙箱运行、数据影响与保护检查、版本及权限校验、持久化、访客发布和资源库分享。 |

首版可直接开发，也可先确认需求方案。已有草稿的修改与调试修复需作者确认后才保存。已有工作台支持独立发起草稿验收。发布会更新访客使用的版本，资源库的版本快照由作者另行分享或更新。Remix 复制代码与结构，副本拥有独立的会话和业务数据。

依据为 [项目 README](../README.md)、[方案交接](../src/lib/design/handoff.ts)、[编排器](../src/lib/orchestrator.ts)、[故障调试流程](p0-3-debugging.md)和[任务与版本存储](../src/lib/store.ts)。
