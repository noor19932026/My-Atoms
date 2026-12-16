// 从实际会话分流到计划校验的离线契约测试。无模型、无真实记录、无网络。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-debug-plan-"));
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const [{ classifyIssue }, { validatePlan, validPlan, buildPlan, verifySuggestion }, { repairInstruction }, store] =
  await Promise.all(["debug/intent", "debug/plan", "debug/memory", "store"].map(s => import("../src/lib/" + s + ".ts")));
const { verifyRepair } = await import("../src/lib/modules/verification.ts");
hooks.deregister();

const scenarios = {
  game: ["开始游戏时，角色处于静止状态，没有移动，点击方向键也没有反应", "还是不动", "为什么角色不动？", "增加排行榜", "修复按键无效并且加入计时", "只分析动画卡住的原因"],
  site: ["点筛选没反应", "还是没变化", "导航为什么打不开？", "增加错误提示", "修复详情打不开，另外增加搜索", "只读分析导航失灵"],
  tool: ["点击开始没有计时", "上次的问题还没解决", "为什么计算结果不对？", "增加计时功能", "修复计算错误，顺便加一个清空按钮", "暂停没有响应，先不改"],
  data: ["保存后刷新数据丢失", "仍然保存不了", "为什么录入失败？", "新增备注字段", "修复保存失败，同时增加状态列", "先分析为什么数据消失了"],
  general: ["点下一步预览不更新", "依旧没有变化", "预览为什么会白屏？", "添加一个返回按钮", "修复白屏，另外实现导出", "只问原因，页面报错了"],
};
const intents = ["issue", "followup", "question", "change", "clarify", "question"];
for (const [kind, list] of Object.entries(scenarios)) {
  const previous = { issueId: "only", prompt: list[0], status: "failed" };
  list.forEach((s, i) => {
    const result = classifyIssue(s, previous);
    assert.equal(result.kind, intents[i], s + " → " + result.kind);
    if (result.kind === "followup") {
      assert.equal(result.issueId, "only");
      assert.ok(result.prompt.includes(previous.prompt));
    }
  });
  console.log("PASS", kind, "故障、同一问题、咨询、新增、混合和只读");
}
assert.equal(classifyIssue("还是没有变化").kind, "clarify");
assert.equal(classifyIssue("帮我修复一下").kind, "clarify");
assert.equal(classifyIssue("请帮我修复按键没有反应的问题，可以吗？").kind, "issue");
assert.equal(classifyIssue("为什么报错？先不要修改").kind, "question");
assert.equal(classifyIssue("先不改代码，为什么无法点击").kind, "question");
assert.equal(classifyIssue("为什么 AI 没有修复这个问题？").kind, "question");
assert.equal(classifyIssue("停止按钮失效").kind, "issue");
assert.equal(classifyIssue("帮我把时间改为15分钟可以吗？").kind, "change");
assert.equal(classifyIssue("还是不行", { status: "cancelled", issueId: "closed", prompt: "之前" }).kind, "clarify");
assert.equal(classifyIssue("修改没有生效，现在还是静止的，应该有初始速度吧").kind, "issue");
console.log("PASS 歧义反馈、取消、只读否定和礼貌修复请求");

const raw = { goal: "操作后更新输出", viewport: "desktop", steps: [
  { action: "observe", target: "@output", as: "initial" },
  { action: "click", target: "执行" },
], checks: [{ id: "result", role: "goal", required: true, assert: "changed", title: "结果变化",
  after: 2, from: "initial", target: "@output" }] };
const plan = validatePlan(raw);
const layoutPlan = (assert, target, expected, title) => ({
  goal: "布局尺寸", viewport: "desktop", steps: [{ action: "wait", ms: 200 }],
  checks: [{ id: "layout", title, assert, target, expected, required: true, role: "goal", after: 1 }],
});
for (const invalid of [
  ["equals", "@page", "no scroll", "页面无滚动条，高度适配首屏"],
  ["contains", "@page", "首页", "标题居中显示"],
  ["grid", "@page", "1x1@432x432", "画布尺寸"],
  ["grid", "@page", "1x3", "按钮横向居中等间距"],
  ["visible", "@canvas", undefined, "画布完全可见，未被遮挡"],
  ["equals", "@button:1", "开始", "开始按钮颜色为 #4CAF50"],
  ["layout", "@header", "fontSize=20", "标题与画布间距"],
  ["layout", "@footer", "row=3", "按钮居中"],
  ["layout", "@page", "width=300 width=400", "页面尺寸"],
  ["layout", "@page", "fitX custom=1", "宽度"],
  ["layout", "@canvas", "gap=8", "间距"],
]) assert.throws(() => validatePlan(layoutPlan(...invalid)), /无法安全复测/, invalid.join(" "));
for (const [target, value] of [["@page","fitX fitY"], ["@canvas","size=432x432 centerX inView"],
  ["@footer","row=3 equalWidth equalGap rowCenter"], ["@ref:e123abcde","width=260"], ["标题","fontSize=20"]]) {
  const valid = layoutPlan("layout", target, value, "检查布局");
  assert.ok(validPlan(validatePlan(valid)));
  assert.ok(validPlan(verifySuggestion(valid, "调整布局", true)));
}
assert.ok(validPlan(validatePlan(layoutPlan("contains", "@page", "居中", "显示文字“居中”"))));
console.log("PASS 拦截文字冒充布局、单对象网格和伪可见性，合法文字及布局计划可重放");
const resize = "界面太小，设置成现在的两倍大小\n请结合以下视觉检查建议调整界面，以我的要求为准。\n" +
  "草稿 V6 桌面首屏 1120 × 800 px · 画布 · 216 × 216 px，左上角 (452, 94)\n观察 · 被遮挡";
const measure = (target, expected) => layoutPlan("layout", target, expected, "尺寸");
assert.ok(validPlan(verifySuggestion(measure("@canvas","size=432x432"),resize,false)));
for (const bad of [measure("@page","size=432x432"),measure("@canvas","size=504x504"),
  measure("@canvas","inView"),{...measure("@canvas","size=432x432"),viewport:"mobile"}])
  assert.throws(()=>verifySuggestion(bad,resize,false),/432x432/);
assert.ok(validPlan(verifySuggestion(measure("@main","size=200x300"),
  resize.replace("画布","主体").replace("设置成现在的两倍大小","改为200×300px"),true)));
console.log("PASS 选中元素尺寸以截图为准，保留视口，用户明确像素优先");
assert.throws(() => verifySuggestion(measure("@canvas", "size=432x432"), "页面无滚动条", false), /fitX fitY/);
assert.ok(validPlan(verifySuggestion(measure("@page", "fitX fitY"), "页面无滚动条", true)));
assert.equal(plan.checks.at(-1).assert, "noError");
assert.ok(Object.isFrozen(plan.checks[0]));
const decoded = JSON.parse(JSON.stringify(plan));
assert.ok(validPlan(decoded));
decoded.checks.pop();
assert.equal(validPlan(decoded), false, "删除必要检查不能自动补回后放行");
decoded.steps[1].target = "另一操作";
assert.ok(!validPlan(decoded));
for (const change of [
  r => r.steps[1].action = "eval", r => r.steps[1].target = "https://example.invalid",
  r => r.steps[1].target = "css=.ok", r => r.steps[1].target = "@input:0",
  r => r.steps[1].script = "x", r => r.steps[1].target = "密码",
  r => r.steps[1].target = "document.cookie", r => r.steps[1].target = "13812345678",
  r => r.steps[1] = { action: "press", target: "@page", value: "Control+L" },
  r => r.checks[0].from = "absent", r => r.checks[0].target = "@list",
  r => r.checks[0].after = 1, r => r.checks[0].after = 3,
  r => r.checks[0].required = false, r => r.checks[0].role = "regression",
  r => r.checks[0].assert = "noError", r => r.checks[0].assert = "equals",
  r => r.checks.push(r.checks[0]), r => r.steps.push({action:"wait", ms:100000}),
  r => r.steps.push(...Array(11).fill({action:"reload"})), r => r.digest = "forged",
]) {
  const unsafe = structuredClone(raw);
  change(unsafe);
  assert.throws(() => validatePlan(unsafe), /无法安全复测/, change.toString());
}
console.log("PASS 计划冻结、重放摘要、强制运行检查和 21 条非法计划拦截");

const check = (id, target, role, after, expected) => ({
  id, title: id, assert: id, target, role, after, expected, required: true,
});
const motion = verifySuggestion({ goal:"开始后持续变化", viewport:"desktop",
  steps:[{action:"click",target:"启动"},{action:"click",target:"结束"}],
  checks:[check("motion","@canvas","goal",1),check("stable","@canvas","regression",2)] },
  "应持续向右移动",false);
assert.deepEqual(motion.steps.map(s => s.action), ["click","click","observe","wait"]);
assert.equal(motion.checks.find(c=>c.assert==="direction").expected,"right");
assert.equal(motion.checks[1].after,4);
assert.ok(validPlan(motion));
const write = { goal:"写入",viewport:"mobile",
  steps:[{action:"fill",target:"主题",value:"远航"},{action:"click",target:"提交"}],
  checks:[check("contains","@page","goal",2,"远航"),check("persisted","@row","regression",2,"远航")] };
assert.equal(verifySuggestion(write,"保存后找不到记录",true).checks[1].role,"goal");
assert.throws(()=>verifySuggestion(write,"保存后找不到记录",false),/临时数据/);
assert.throws(()=>verifySuggestion(raw,"操作后目标静止",false),/连续变化/);
console.log("PASS 冻结前补足采样基线、显式方向和真实读回，不接受弱化的复测");

const resumePlan = { goal:"开始计时并保留继续操作",viewport:"desktop",
  steps:[{action:"click",target:"开始"},{action:"click",target:"继续计时"}],
  checks:[check("progress","@output","goal",1), { ...check("progress","@output","regression",2), id:"resumeAfterPause" }] };
const linkedControls = `function View(){return <><button onClick={toggle}>{paused?'继续':'暂停'}</button>
  {paused&&<button onClick={toggle}>继续计时</button>}</>}`;
const fixedSequence = verifySuggestion(resumePlan,"开始后持续计时",false,linkedControls);
assert.deepEqual(fixedSequence.steps.map(s => s.target), ["开始","暂停","继续计时"]);
assert.equal(fixedSequence.checks.find(c=>c.id==="resumeAfterPause").after,3);
assert.ok(validPlan(fixedSequence));
const unrelated = linkedControls.replace("onClick={toggle}>继续计时","onClick={another}>继续计时");
assert.deepEqual(verifySuggestion(resumePlan,"开始后持续计时",false,unrelated).steps.map(s=>s.target),["开始","继续计时"]);
console.log("PASS 调试计划仅为已关联的继续控件补齐暂停前置操作");
const displayReset = { goal:"核对重新开始",viewport:"desktop",
  steps:[{action:"click",target:"开始"},{action:"click",target:"重置"}],
  checks:[check("progress","@output","goal",1),
    { ...check("persisted","@page","regression",2,"得分: 0"),title:"重置后显示得分" }] };
assert.equal(verifySuggestion(displayReset,"保留重置效果",false,linkedControls).checks[1].assert,"contains");
assert.throws(()=>verifySuggestion(displayReset,"重置后检查数据库",false,linkedControls),/临时数据/);
console.log("PASS Web 验收只纠正可确定为显示的回归条件，真实存储诉求继续拒绝");
const angles = { goal:"验证轨迹和转向",viewport:"desktop",
  steps:[{action:"click",target:"运行"},{action:"press",target:"@page",value:"ArrowRight"},
    {action:"press",target:"@page",value:"ArrowDown"},{action:"click",target:"重置"}],
  checks:[check("motion","@canvas","goal",1),check("direction","@canvas","goal",2,"right"),
    {...check("direction","@canvas","goal",3,"down"),id:"second"}, {...check("motion","@canvas","regression",4),id:"reset"}] };
const adaptive = verifySuggestion(angles,"点击运行时静止，方向键也没反应",false,linkedControls);
assert.deepEqual(adaptive.steps.map(s=>s.value||s.target), ["运行","ArrowTurn","重置"]);
assert.equal(adaptive.checks.find(c=>c.id==="direction").expected,"turn");
assert.equal(adaptive.checks.find(c=>c.id==="reset").after,3);
assert.ok(validPlan(adaptive));
assert.equal(verifySuggestion(angles,"按向右键应向右移动",false,linkedControls).steps[1].value,"ArrowRight");
assert.throws(()=>validatePlan({goal:"缺少初始轨迹",viewport:"desktop",
  steps:[{action:"press",target:"@page",value:"ArrowTurn"}], checks:[check("direction","@canvas","goal",1,"turn")]}),/转向/);
console.log("PASS 未指定具体方向时从已观测轨迹发起转向，并保留用户明确要求的按键");
const motionControls = linkedControls.replace("</>","<button onClick={restart}>重置</button></>");
const expanded = verifySuggestion(angles,"点击运行时静止，方向键没反应。保留暂停、继续与重置。",false,motionControls);
assert.deepEqual(expanded.steps.map(s=>s.value||s.target||s.action),
  ["@canvas","运行","ArrowTurn","暂停","@canvas","wait","继续计时","重置"]);
assert.deepEqual(expanded.checks.map(c=>c.assert),["motion","direction","stable","motion","restarted","noError"]);
assert.equal(expanded.checks[4].from,"initial_scene");
assert.ok(validPlan(expanded));
console.log("PASS 保留已有暂停、继续和重置时，按真实控件补齐独立的回归操作");

const project = { id: "local", slug: "local", spec: null, status: "draft", name: "校验", prompt: "计算",
  createdAt: Date.now(), updatedAt: Date.now() };
const run = { id: store.uid("run_"), projectId: project.id, prompt: project.prompt, mode: "create",
  status: "queued", phase: "queued", credits: 0, startedAt: Date.now(), heartbeatAt: Date.now() };
store.beginRun(run, { owner: "owner", project });
for (const phase of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(run.id, phase, phase);
store.commitVersion(run, "初版", { appName: "校验", tagline: "", accent: "#123456", collections: [], pages: [] },
  {}, { css: "", js: "void 0", ms: 0, hash: "fixture" });
const current = store.ownedProject("owner", "local");
const job = { baseVersionId: current.draftVersionId, plan, status: "failed", issueId: "test", prompt: "输出没变化",
  attempts: [{ round: 1, cause: "初次假设", change: "调整输入", result: "仍无变化", checks: [
    { id:"result", status:"failed", expected:"变化", actual:"未变化", detail:"password=hidden-value" },
  ] }] };
const follow = classifyIssue("还是不行", job);
assert.equal((await buildPlan(current, follow.prompt, job)).digest, plan.digest);
await assert.rejects(buildPlan(current, "新问题", job), /模型/);
await assert.rejects(buildPlan(current, job.prompt + "\n本轮补充：手机上点击下一步后数字没有刷新", job), /模型/);
await assert.rejects(buildPlan(current, follow.prompt, { ...job, baseVersionId: "other" }), /模型/);
await assert.rejects(buildPlan(current, follow.prompt, job, AbortSignal.abort()), e => e.name === "AbortError");
assert.match(repairInstruction(job), /仍无变化/);
assert.doesNotMatch(repairInstruction(job), /hidden-value/);
assert.equal(store.listVersions("local").length, 1);
console.log("PASS 同版复现沿用计划，版本与问题切换不重用、取消、失败摘要脱敏、无新版本");

const host = { projectId: current.id, baseVersionId: current.draftVersionId, requestId: "proof" };
const candidate = store.digest("tested");
const proof = { ...job, baseline: [{ id: "result", status: "failed" }],
  attempts: [{digest:candidate, checks:plan.checks.map(c => ({id:c.id,status:"passed"}))}] };
for (const stage of ["afterBuild", "beforeCommit"]) {
  await verifyRepair(stage, host, proof, candidate);
  await assert.rejects(verifyRepair(stage, host, proof, store.digest("different")));
  await assert.rejects(verifyRepair(stage, {...host,baseVersionId:"changed"}, proof, candidate));
  await assert.rejects(verifyRepair(stage, {...host,signal:AbortSignal.abort()}, proof, candidate));
  await assert.rejects(verifyRepair(stage, host, {...proof,baseline:[]}, candidate));
  const missing = structuredClone(proof);
  missing.attempts[0].checks.pop();
  await assert.rejects(verifyRepair(stage, host, missing, candidate));
}
console.log("PASS A0.5 双阶段复查，取消、摘要变化、基线更换、无原始失败与必检遗漏全部拒绝");
