# Atoms Mini 三小时交付计划

> **当前运行方式已更新**。以 AGENTS.md 的真实模型要求为准。已删除内置项目、静态试玩、硬编码应用和本地生成回退。Plan Mode 与直接开发共用真实模型，模型关闭后只能回看已有产物。下方内容记录了切换前的历史构建及测试，不代表当前版本入口或能力。

## P0-6 当前协作入口

2026-12-16 已按[四会话分工](p0-6-s0/work-plan.md)完成 [S1-01～04 开发](p0-6-s1.md)及 [S1-05～06 本地验收](p0-6-s1-acceptance.md)。[S2～S5 实施结果](p0-6-delivery.md)包含实际调用量、双作者与五类应用记录。沿用 [S0 开发准备](p0-6-s0/README.md)、[p06.v1 契约](../src/lib/agents/contracts.ts)和[冻结基线](p0-6-s0/baseline.md)。以下批次的文件归属只适用于当时的任务。

## P0-3 下一批开发

2026-12-14 从 `ecc4aea` 并行开发 [AI 自主调试与运行验证闭环](p0-3-debugging.md)，按[开发计划](development-plan.md#p0-3-ai-自主调试与运行验证闭环)验收。共用[类型契约](../src/lib/debug/types.ts)。各会话隔离测试、各自提交，全部完成后由 Atoms-demo-2 统一推送。

| 会话 | 本批所有权 |
|---|---|
| Atoms-demo-1 | 调试服务、项目 API、核心存储、确认事务、扩展及配置 |
| Atoms-demo-2 | 契约、意图、计划、失败记忆、联合验收与测试入口 |
| Atoms-demo-3 | 工作台进度、报告、确认与浏览器交互 |
| Atoms-demo-4 | 隔离执行器、行为判定和专项测试 |
| Atoms-demo-5 | 五类独立对照和留出验收矩阵 |

以下为上一批记录。文件范围冲突时按本批分工执行。

## 新增 P0 并行分工

本轮按下表分工，覆盖下方同名会话的历史安排。共用 My-Atoms 当前主工作区，基线 `b82c98a`。各自新增独立专项测试，保留其他会话改动。[开发计划](development-plan.md#新增-p0-联合验收)记录跨模块用例。

| 会话 | 文件范围 | 交接约定 |
|---|---|---|
| Atoms-demo-2 | `src/lib/chat/` 下的答疑、上下文及语义分流，`dialogue.ts`、项目 `runs/route.ts`、`llm.ts` 及必要的模型配置、会话存储 | 接入真实模型和答疑记录。复用 3 的能力判断，保留已有诊断、取消、保护、明确修改和需求讨论路径。 |
| Atoms-demo-3 | `src/lib/chat/capabilities.ts`、`src/lib/web/intent.ts`、`orchestrator.ts`、工作台会话界面与样式 | 提供纯函数 `capabilityReply(prompt: string, kind?: string): { kind: "answer" \| "unsupported"; text: string } \| null` 给 2。只处理明确可判定的能力咨询或受限请求，其他返回 null。无差异时只陈述能证明的事实。 |
| Atoms-demo-4 | `src/lib/web/` 的游戏指导、生成、构建与运行时（除 `intent.ts`），音频相关独立模块和控件 | 游戏内提供用户手势触发的本地音效及自有音轨导入与播放。向 3 提供准确的支持边界。保留旧版兼容和沙箱隔离。 |

共享文件按表中负责人接入。模型专项验收另行授权，离线检查使用独立目录，不改现有项目与服务。三项均通过后再标记联合验收完成。

## 当前版本验证

**2026-12-14 · 本地集成**　`e395629` 加入项目洞察，`5b1d518` 接入项目记忆，`dc1f162` 支持站内子路径。分别使用独立数据目录构建根路径和 `/atoms-mini`，禁用模型，未连接用户库。

- 严格类型检查及根路径 `npm run test:m1 -- --browser` 通过，共 116 条 PASS，覆盖诊断、修复、数值复算、重启恢复和访客隔离等场景。
- 另行运行项目记忆、答疑证据、应用问答、能力边界及洞察共 24 条检查，游戏音频 16 条检查，全部通过。音轨导入使用无声 WAV。通过 `node scripts/test-insights.mjs --browser` 可复核预览点选、事件路径、数据操作和移动端展示。
- 子路径生产服务已验证首页、项目、资源库、需求讨论、两类应用的工作台、历史版本和访客页。Chromium 检查页面请求前缀，未发现越过子路径的请求。
- [Nginx 部署说明](../deploy/nginx/README.md)记录配置及回退方法。本轮仅静态检查代理片段，未在目标主机运行 `nginx -t`。未发起新模型调用或公网部署。

2026-12-13 在 Windows CRLF 独立工作树合并需求一致性、生成与修复、浏览器验收、验收面板四组改动。Node 24 离线安装、类型检查、生产构建及 `npm run test:m1 -- --browser` 通过，输出 54 条 PASS。新增需求选择、分类、输出解析和构建诊断测试。统一内联监控脚本的换行后，预览摘要校验和浏览器就绪检查均通过。

在临时库复用此前由 qwen-plus 生成的三个实际草稿，不向模型发送新请求。未更改原项目、部署或源数据。

| 项目 | 集成结果 |
|---|---|
| 提词卡 | 切换正文与返回通过。并发请求复用报告，跨作者和过期版本被拒绝 |
| 印量计算器 | [加载、计算、手机布局、运行四项通过](ui-checks/acceptance-passed.png)，重复验收一致 |
| 固定宽度时钟 | [识别出手机横向溢出](ui-checks/acceptance-mobile-failure.png)，核心操作保留为未验证。重新验收结果一致，带入失败摘要不会自动发送 |

真实模型新建、修改及完整修复链路仍以各分支专项记录为准。本轮未重新验收这些付费路径或公网发布。

2026-12-13 合并前在独立目录使用 Node 24 和临时数据库，关闭模型后依次执行 `npm ci --offline --no-audit --no-fund`、`npm run typecheck`、`npm run build` 和 `npm run test:m1 -- --browser`。全部通过，回归输出 45 条 PASS。覆盖已有产物、无模型拒绝、E01–E04、保护规则修订冲突、需求讨论交接、会话计时与复制、预览异常定位和重启恢复。

[功能现状](feature-status.md)记录真实模型案例与已知边界，[开发计划](development-plan.md)列出部署和双用户验收步骤。此次离线回归未调用真实模型，未验证公网部署。下文保留 19:09 至 22:09 的原计划、阶段分工和早期测试记录。旧端口和模板链接仅供追溯。

## 本地演示与实测

本轮验收对象是直接生成模式。按下文分工完成的代码已打包到本机隔离生产构建 `esPhLY3EvILoX9-VfmQ8c`，含手机端发布入口和提案提示修复。后续并行开发中的 Plan Mode 未计入本轮结果。以下链接仅在本机演示服务运行时可用，使用独立临时数据，重新安装项目不会自动带入这些作品。

| 2026-12-13 本机验证 | 结果 |
|---|---|
| Node 24，`npm run typecheck`、`npm run build` | 最终演示源码快照通过 |
| `npm run test:m1 -- --browser` | 退出码 0，97 条 PASS 日志。含旧库、数据隔离、保护、构建、模拟模型修复、四个 Web 模板、社区及重启回归 |
| `node scripts/test-ai.mjs`、`node scripts/test-tolerance.mjs` | 真实模型数据应用流程通过。曾发现删除模块被误判为保护指令，修复后重测通过 |
| `node scripts/test-web-ai.mjs`、`python -X utf8 scripts/test-web-ai-browser.py` | 使用部署在本机的测试实例和已配置模型实测。覆盖下表中的应用。最终 UI 整合后重开五个本机发布页并核验主要操作 |

源码包可解压到单独的空目录，使用 Node 24 执行 `npm ci`，然后启动 `npm run dev`。端口 3000 已有服务时可改用 `node node_modules/next/dist/bin/next dev -H 127.0.0.1 -p 3050`。模型沿用服务端环境变量，离线演示设置 `ATOMS_LLM_DISABLED=1`。详见[启动说明](../README.md)。

**推荐演示路径。** 先从[模型工作台](http://127.0.0.1:3040/)创建“一个大号数字计数工具，初始为 0，点「记一笔」加 7，点「归零」重置”。再发“每次加 9，标题改为「九步」，保留归零”。在确认前点两次核对 14，确认后重试核对 18，发布后从独立会话再次核对。随后用[离线工作台](http://127.0.0.1:3041/)展示游戏、网站和工具的稳定交互。旧端口 3000 与 3012 不属于本次新构建。

### 真实模型 qwen-plus

新项目由模型生成独立 React 组件和 CSS，入口由平台提供。修改时把当前源码及版本链上最近的需求交给模型，优先应用精确文本补丁，检查路径、重复或冲突位置及编译结果。确认后复用服务端候选。若匹配或构建失败，最多再请求一次修复。旧提案存在时，继续发送修改基于待确认内容生成新提案，取消后回到当前草稿。

| 首轮输入与本机结果 | 后续修改 | 实际操作与证据 |
|---|---|---|
| [计数工具](http://127.0.0.1:3040/p/d3eec1129fdc4629)，每次加 7 | 改成加 9，保留归零 | 浏览器从首页开始创建和修改。[首版](web-checks/ai-first.png)和[待确认时](web-checks/ai-review.png)依然加 7。[确认后](web-checks/ai-revised.png)和[手机访客](web-checks/ai-visitor.png)实测 0 → 9 → 18 → 0 |
| [文字刻度](http://127.0.0.1:3040/p/23fea4b4cf084844)，统计非空白字符 | 加非空行数，保留清空按钮 | 输入两字、一空行和四个字母，显示 [6 字、2 行](web-checks/ai-text.png)，清空后均为 0 |
| [水果翻牌](http://127.0.0.1:3040/p/c287177e660f4f9a)，六对水果、计步和重开 | 增加已匹配数量 | [翻牌界面](web-checks/ai-game.png)实玩全部六对，步数到 6，匹配卡片数到 12/12，重开归零。[390 像素布局](web-checks/ai-game-mobile.png)无页面溢出 |
| [浮光咖啡](http://127.0.0.1:3040/p/94ef51e733dd4dac)，冷热饮品筛选与详情 | 更改店名，保留筛选与详情 | [访客页面](web-checks/ai-site.png)点冷饮只显示两款，打开山涧冷萃详情、关闭并切到热饮，冷饮不再出现 |
| [潮汐建筑](http://127.0.0.1:3040/p/47f0585478cc43dd)，建筑作品分类与详情 | 标题改为潮汐建筑，增加折叠问答 | [发布页](web-checks/ai-architecture.png)筛选住宅和公共建筑，打开图书馆详情并返回，展开收起设计周期说明。联系信息和备案文字为模型示例，正式使用前须替换 |

计数工具走完整浏览器工作台，其他四例走本机真实 HTTP 创建、提案、确认和发布，再从 Chromium 访客页面实际操作。结果来自多次迭代测试，无法据此推断任意输入的成功率。出现过完整改写翻牌代码造成语法错误、字数工具只修改元数据和建筑网站输出过长。已改进补丁定位、空改动检查与矢量素材约束，再运行上述用例得到表中结果。复杂网站仍可能耗时数分钟或生成失败。

### 离线及兼容性

| 路径 | 已核对行为 |
|---|---|
| 首页与游戏 | [缺少玩法先澄清](web-checks/web-clarify.png)，不建空项目。[贪吃蛇](web-checks/web-snake.png)方向键与滑动、吃食物、碰撞、重开、[360 像素单屏](web-checks/web-snake-360.png)、[计分栏上移并保留速度](web-checks/web-snake-revised.png)、同链接重新发布 |
| 作品集 | [分类和详情](web-checks/web-site-detail.png)、切换、焦点恢复、标题和主题色修改、[窄屏访客详情](web-checks/web-site-mobile-detail.png)。明确需要网站代收预约或报名时拒绝生成静态替代品，无需预约时可生成 |
| 工具 | [番茄钟改到 15 分钟](web-checks/web-timer-published.png)，计时、暂停、恢复与重置。[旅行分摊器](web-checks/web-split-published.png)按分分配尾差、权重校验、改名换色后在访客页重算 |
| 数据应用 | 保留表单、查询、编辑、删除、访客隔离和保护规则。修复“删掉模块，只保留预订单”误判。真实模型脚本及离线接口、浏览器回归分别验证 |

**验收边界。** 以上为本机测试项目。未公开部署、未代替用户提交笔试材料。手机检查使用 Chromium 模拟视口和指针操作。未核验真机音频。Web 用户输入、分数和工具状态不跨刷新保存。生成应用无外网和数据令牌。构建执行仍使用同一宿主上的受限工具链，独立容器和内容域属于后续加固项。

## 先交付的行为

| 输入 | 首版必须能做什么 | 下一轮对话 |
|---|---|---|
| 做一个单屏贪吃蛇 H5 游戏，右侧显示分数和操作说明，手机上下布局 | 开始、方向键和滑动控制、计分、碰撞、重开，棋盘不裁切 | 把计分栏移到顶部，速度保持不变 |
| 设计一个摄影作品集网站，按分类筛选，可看大图 | 响应式作品、筛选、详情与关闭 | 把标题改为「光影档案」，主题色换成绿色 |
| 做一个 25 分钟番茄钟，支持暂停和重置 | 倒计时、暂停、继续、重置 | 改成 15 分钟，保留暂停功能 |
| 未预置的前端需求 | 模型编写真实代码，展示独立操作与结果 | 依据当前源码改动逻辑，原有操作可用 |

为数据应用保留原有接口、旧库、保护规则和回归。游戏成绩登记表走数据路径，单机游戏走 Web。当前不开放任意服务端程序、外部连接、包安装或支付。离线只提供匹配模板和可兑现的修改，未知需求说明如何启用模型。只支持非音乐交互音效，背景音乐等未提供的素材不伪造。

## 共享工作区的并行分工

四个会话在 My-Atoms 工作区就地开发，不重置、暂存、提交其他会话的更改。以文件划界。仅集成会话负责整体构建、运行真实模型、启停集成服务、修改本页和回归记录。单项可做无写入检查或隔离测试。

| 会话 | 文件所有权 | 交付 |
|---|---|---|
| Atoms-demo-1 | src/lib/web/build.ts、src/lib/web/render.ts、src/lib/app-page.ts、scripts/test-web-build.mjs | 固定入口、受限内存构建、独立无令牌的沙箱渲染，覆盖草稿、历史、访客与社区 |
| Atoms-demo-2 | src/lib/web/local.ts、src/lib/web/site.ts、src/lib/web/timer.ts、scripts/test-web-local.mjs | 高质量本地作品集、番茄钟、离线选择与迭代。游戏和分摊器由集成会话的独立子任务提供 |
| Atoms-demo-3 | src/components/、src/app/globals.css 及新增 Web 界面样式 | 首页与整理需求、三类可直接试的示例、项目卡、工作台会话反馈和预览、按类型隐藏无关入口。保留原入口及已有工作 |
| Atoms-demo-4 | 其余代码、文档及集成。子任务限 web/snake.ts、web/split.ts 和 test-web-browser.py | 路由、类型、AI 生成与对话修改、提案冻结、版本、测试、整合 |

## 本次约定

- 集成会话提供 `src/lib/web/types.ts`，导出 `WebKind = "game" | "site" | "tool" | "general"`、`WebTemplate = "snake" | "site" | "timer" | "split"`、`WebSettings = { title: string; accent: string; minutes?: number; top?: boolean; speed?: number }`、`WebContent = { kind: WebKind; title: string; accent: string; summary: string; tsx: string; css: string; template?: WebTemplate; settings?: WebSettings }`。原有 Spec 新增 `web?: WebContent`，其 appName、tagline、accent 仍存在，collections 与 pages 在 Web 应用为空。UI 根据 `project.spec?.web` 判断，项目未建成时不要读空对象。
- 各本地模板导出 `snake(settings: WebSettings): WebContent`、`split(...)`、`site(...)`、`timer(...)`。源码必须是完整的默认导出 React App，允许 import React 及具名 hooks from "react"，无需引入 CSS。禁网络、动态导入、存储、外部文件和资源、弹窗、动态执行、自建脚本。使用 CSS 变量 --accent，根元素 #root，固定入口注入。离线层导出 `localWeb(prompt: string, previous?: WebContent): WebContent | null`，无匹配返回 null，保留已设参数。每个模板写明 template 与 settings。
- 构建层导出 `webFiles(web: WebContent): Record<string,string>` 和 `buildWeb(files: Record<string,string>): Promise<BuildArtifact>`，固定 src/main.tsx、src/App.tsx、src/styles.css。仅允许模型文件导入 react。产物带 `web: true`，hash 兼容 digest(JSON.stringify(files))。集成会话扩充 builder.ts 的 BuildArtifact 及 store.communityPreview，Web 返回空 token，不签发授权。app-page.ts 用 artifact.web 分发，严格隔离，数据路径保持。
- 复用原创建、会话、提案和确认 API。Web 提案先生成并校验源码，持久化在服务端候选 spec.web，确认时不再调用模型。会话已有版本时可问答或修改。run.source 为 llm 或 rules，Web 本地示例标明本地模板。失败不会覆盖草稿。AI 模式不把未知产品替换成台账。
- 每次提交前遵循 AGENTS.md 的进度记录规范。当前不要求提交、推送、部署或对外提交笔试材料。

## 节奏与集成

1. 开始 15 分钟内确定接口、分配会话，保留工作区现有变更。
2. 第 15 至 95 分钟并行实现。优先打通模型生成、真实交互、会话改动，模板仅作离线演示。
3. 第 95 至 145 分钟联调。先检查旧数据应用，再验证三个 Web 案例和未预置的模型应用，检查发布、恢复与取消。
4. 剩余时间只修阻塞，保存截图、测试结果和演示步骤。以实测为准，提前通过即可交付。

本期边界为受限客户端应用演示。浏览器和构建隔离仍需针对公开运营单独加固。长期设计及未实现能力见[完整方案](universal-app-engine.md)。
