# P0-4 独立验收

在项目根目录运行，使用 Node.js 24 和已安装 Chromium 的 Playwright 环境。每次创建独立临时库。

```sh
node scripts/test-p04-live.mjs --offline
node scripts/test-p04-live.mjs --live --model=qwen-plus --limit=22
```

离线入口构建五类基准应用并在 Chromium 中复现故障。另测浏览器未复现时的已有诊断、控件缺失、作者与版本归属及数据必填规则的独立取证。预览报告通过平台诊断函数生成并写入临时库，用于检验诊断读取。没有真实模型请求。`--baseline-only` 可在尚未接入 P0-4 证据模块的基线上运行基本浏览器和权限检查。

真实模型入口默认依次运行游戏、网站、工具、数据、通用前端和一个无法验证的打印故障。每个任务会按需规划、诊断及尝试补丁，遇到不可执行的计划时可重新规划一次。本地隔离环境可直接使用已配置的 qwen-plus。为脚本设置本次调用上限，以程序输出的 `TOTAL` 核对实际消耗。应用基准使用隔离夹具，候选使用实际模型返回，候选构建、确认及版本重载均走真实代码路径。脚本不需要启动 HTTP 服务。

独立的 `--cases=alternate` 用例在浏览器操作无法完成的受控条件下调用真实模型，再执行独立记录接口的写入和读回。报告保留页面待复测状态，无可确认提案，也无新增版本。

已有项目可通过仓库外私有夹具复验。文件包含 `title`、`prompt`、`tsx`、`css`、`accent` 和 `summary`。可选 `hash` 用于比对平台文件快照摘要，程序同时打印实际摘要。请使用已授权的复验副本。

```powershell
node scripts/test-p04-live.mjs --live --model=qwen-plus --limit=4 --cases=game --fixture="C:/private/baseline.json"
```

证据检查涉及本人项目当前草稿、旧版本、同版本号错误归属以及其他作者。打印故障预期停在需要复核或未复现状态，不生成候选或新版本。
