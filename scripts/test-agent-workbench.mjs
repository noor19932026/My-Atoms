// 无外网，真实构建和 Chromium。检查指标变化、受限读取和版本绑定，不模拟模型响应。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { isolated, seed } from "./test-p04-fixtures.mjs";

process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(name))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, ctx);
} });
const [{ lookup, workbench }, { checkDelivery }, { webPrompt, applyEdits }] = await Promise.all([
  import("../src/lib/debug/workbench.ts"), import("../src/lib/debug/delivery.ts"), import("../src/lib/web/model.ts"),
]).finally(() => hook.deregister());

const files = { "src/App.tsx": "header\nconst searchable = 1;\npassword=secret-value", ".env": "out-of-scope" };
assert.deepEqual(lookup(files, { tool: "search", text: "out-of-scope" }), []);
assert.equal(lookup(files, { tool: "read", file: ".env", start: 1 }), undefined);
assert.equal(lookup(files, { tool: "read", file: "src/../App.tsx", start: 1 }), undefined);
assert.equal(lookup(files, { tool: "search", text: "searchable" })[0].line, 2);
assert.ok(!lookup(files, { tool: "read", file: "src/App.tsx", start: 2 }).body.includes("secret-value"));
console.log("PASS 工具只读当前版本、拒绝越界与凭据，按行检索源码");

const app = await seed(env, "site", ["档案页", "标题需要达到可读对比度",
  "export default function App(){return <main><h1>档案</h1></main>}",
  { css: "main{background:white}h1{color:#eeeeee}" }]);
const original = { spec: app.spec, artifact: app.artifact, files: env.web.webFiles(app.spec.web), prompt: app.prompt };
const request = { kind:"site", prompt:app.prompt, previous:app.spec.web, diagnosticRepair:true };
assert.equal(webPrompt(request).byLine, false);
assert.equal(webPrompt({ ...request, diagnosticFormat:"line" }).byLine, true);
const styleRequest = webPrompt({ ...request, diagnosticFormat:"css" });
assert.equal(styleRequest.styleOnly, true);
assert.match(styleRequest.system, /JSON/);
assert.equal(webPrompt({ ...request, diagnosticFormat:"literal" }).styleOnly, false);
const patch = { summary:"修改文字颜色", edits:[{ file:"css", find:"#eeeeee", replace:"#111111" }] };
assert.throws(() => applyEdits(patch, app.spec.web, true));
assert.equal(applyEdits(patch, app.spec.web, false).css, app.spec.web.css.replace("#eeeeee", "#111111"));
assert.throws(() => applyEdits(patch, { ...app.spec.web, css:app.spec.web.css + "aside{color:#eeeeee}" }, false));
console.log("PASS 紧凑样式按唯一原文替换，备用行补丁拒绝混合格式和歧义目标");
const bench = workbench(original, original.files);
assert.ok(!await bench.execute({ tool: "run", command: "not-allowed" }));
assert.ok(await bench.execute({ tool: "inspect", viewport: "desktop" }));
assert.ok(!await bench.execute({ tool: "inspect", viewport: "desktop" }));
const heading = bench.history[0].observation.elements.find(c => c.tag === "h1");
assert.ok(heading);
const tests = [{ id: "readable", ref: heading.ref, metric: "contrast", op: ">=", value: 4.5 }];
assert.ok(await bench.execute({ tool: "measure", viewport: "desktop", tests }));
assert.equal(bench.measures[0].results[0].status, "failed");
const frozen = { measures: bench.measures };
const noCall = () => { throw Error("不应请求模型"); };
assert.equal((await checkDelivery(original, noCall, frozen)).outcome, "failed");
const web = { ...app.spec.web, css: "main{background:white}h1{color:#111111}" };
const changed = env.web.webFiles(web);
const input = { ...original, files: changed, artifact: await env.web.buildWeb(changed), spec: { ...app.spec, web } };
assert.equal((await checkDelivery(input, noCall, frozen)).outcome, "checked");
assert.equal((await checkDelivery({ ...input, artifact: app.artifact }, noCall)).outcome, "failed");
assert.equal((await checkDelivery(input, () => false)).outcome, "partial");
console.log("PASS 原版首屏对比度失败、修正后复测通过，旧产物被拒绝，未核实的交互不标成功");

const plan = env.planner.validatePlan({
  goal: "读回所填字段", viewport: "desktop", steps: [{ action: "fill", target: "名字", value: "阿明" }],
  checks: ["contains", "persisted"].map((key, i) => ({ id: "item" + i, title: "读回", after: 1,
    assert: key, target: "@row", expected: "阿明", role: "goal", required: true })),
});
const goal = (id, target, check, expected) => ({
  id, target, assert: check, expected, title: "验证操作结果", after: 1, required: true, role: "goal",
});
const one = checks => env.planner.validatePlan({ goal:"观察变化", viewport:"desktop",
  steps:[{ action:"click", target:"展示" }], checks });
assert.throws(() => one([goal("a","@page","contains","正文"),goal("b","正文","hidden")]), /既显示又隐藏/);
assert.throws(() => one([goal("a","@output","equals","1"),goal("b","@output","equals","2")]), /不同的精确结果/);
const ordered = env.planner.validatePlan({ goal:"观察变化", viewport:"desktop",
  steps:[{ action:"click", target:"展示" },{ action:"click", target:"关闭" }],
  checks:[goal("a","@page","contains","正文"),{ ...goal("b","正文","hidden"), after:2 }] });
assert.ok(env.planner.validPlan(ordered));
console.log("PASS 同一步的矛盾要求触发重新规划，合法的先后操作保留");
const corrected = env.planner.verifySuggestion({goal:"数字先变化后保持",viewport:"desktop",
  steps:[{action:"observe",as:"old",target:"@output"},{action:"click",target:"开始"},{action:"click",target:"结束"}],
  checks:[{...goal("moving","@output","progress"),after:2},{...goal("done","@output","stable"),after:3,from:"old",role:"regression"}]},
  "运行后应当可停止",false);
const stable=corrected.checks.find(c=>c.assert==="stable");
assert.ok(corrected.steps.findIndex(s=>s.as===stable.from)>2);
const returning=await seed(env,"general",["返回","返回后结果区域消失",
  "export default function App(){const [open,set]=useState(true);return open?<main><output>明天</output><button onClick={()=>set(false)}>返回</button></main>:<main>首页</main>}"]);
const back=env.planner.validatePlan({goal:"返回",viewport:"desktop",steps:[{action:"click",target:"返回"}],
  checks:[goal("closed","@output","hidden"),goal("unknown","@canvas","hidden")]});
const hidden=await env.qa.runChecks({spec:returning.spec,artifact:returning.artifact,plan:back});
assert.deepEqual(hidden.map(h=>h.status),["passed","needs_review","passed"]);
console.log("PASS 稳定性从操作后开始采样，曾实际定位的输出区随返回消失，未知区域不签发通过");
const missing = [{ id: "item0", status: "needs_review", actual: "未能读取目标" }, { id: "item1", status: "failed" }];
assert.equal(env.debug.assess(plan, missing, true), "failed");
assert.equal(env.debug.assess(plan, missing, false), "unknown");
assert.equal(env.debug.assess(plan, missing.slice(0, 1), true), "unknown");
console.log("PASS 同值读回失败可解释原版空列表，候选仍逐项复测");
