// S3 exercises the verification boundary against controlled inputs. No model or provider.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { cases, isolated, seed } from "./test-p04-fixtures.mjs";

process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, ctx);
} });
const [{ checkDelivery }, { visualRequest }] = await Promise.all(["delivery", "visual-request"]
  .map(file => import("../src/lib/debug/" + file + ".ts")));
hooks.deregister();
const { validatePlan, verifySuggestion, alignLayoutPlan, verifyVisualGoal } = env.planner;
const wait = { action: "wait", ms: 300 };
const click = target => ({ action: "click", target });
const fill = (target, value) => ({ action: "fill", target, value });
const check = (id, target, expected, after = 1, role = "goal", assertion = "layout") => ({
  id, title: id, target, expected, after, required: true, role, assert: assertion,
});
const raw = (checks, steps = [wait]) => ({ viewport: "desktop", goal: "核对本轮目标与保留行为", steps, checks });
const selection = "\n请结合以下视觉检查建议调整界面，以我的要求为准。\n" +
  "草稿 V1 桌面首屏 1120 × 800 px · 画布 · 216 × 216 px，左上角 (452, 94)";
const scale = { viewport: "desktop", selected: "画布", target: "@canvas", baseline: "216x216", size: "432x432" };
const sizing = (size = "432x432", target = "@canvas") => check("size", target, "size=" + size);
const fits = check("fit", "@page", "fitX fitY");
const verify = (text, plan, layout) => verifySuggestion(plan, text + selection, false, "", layout);
for (const text of ["界面太小，设置成现在的两倍大小", "这块宽和高都翻一番", "放大至两倍，按钮都别改"]) {
  assert.equal(visualRequest(text + selection, scale).size, scale.size);
  verify(text, raw([sizing()]), scale);
  assert.throws(() => verify(text, raw([sizing("216x216")]), scale), /432x432/);
}
const keep = { ...scale, preserveSize: true, size: scale.baseline };
verify("先不要把这里改成432×432px", raw([sizing(keep.size)]), keep);
assert.throws(() => verify("保留原大小", raw([sizing()]), keep), /216x216/);
assert.throws(() => verify("选中对象", raw([sizing()]), { ...scale, target: "@ref:e12345678" }), /@ref:e12345678/);
assert.throws(() => verify("选中对象", raw([sizing()]), { ...scale, viewport: "mobile" }), /mobile/);
assert.throws(() => verify("选中对象", raw([sizing(), check("other", "@canvas", "width=216")]), scale), /冲突/);
console.log("PASS D05 B01～B04 结构化尺寸、保留、对象绑定与视口");

for (const text of ["页面无滚动条", "整页不要出现滚动条"]) {
  const goal = { ...scale, fit: true };
  for (const item of [check("fit", "@page", "fitX"), check("fit", "@main", "fitX fitY"),
    check("fit", "@page", "文字", 1, "goal", "contains")])
    assert.throws(() => verify(text, raw([sizing(), item]), goal), /fitX fitY/);
  verify(text, raw([sizing(), fits]), goal);
}
assert.throws(() => verify("原话引述页面无滚动条", raw([fits]), { viewport: "desktop", fit: false }), /长页面/);
console.log("PASS D06 B05～B06 禁滚动需根文档双轴实测，允许长页不追加限制");

const regression = check("score", "@output", "1", 2, "regression", "equals");
const proposed = validatePlan(raw([sizing("216x216"), check("fit", "@page", "fitX"), regression],
  [wait, click("加分")]));
const layout = { ...scale, fit: true };
const corrected = alignLayoutPlan(proposed, layout);
assert.notEqual(proposed.digest, corrected.digest);
assert.deepEqual(proposed.steps, corrected.steps);
assert.deepEqual(proposed.checks.slice(2), corrected.checks.slice(2));
assert.deepEqual(corrected.checks.map(c => c.id), ["size", "fit", "score", "runtime_guard"]);
assert.equal(proposed.checks[0].expected, "size=216x216");
assert.equal(alignLayoutPlan(corrected, layout), corrected);
verifyVisualGoal(corrected, "", layout);
console.log("PASS D07 纠正原尺寸及单轴检查，步骤、必检回归与运行保护不变");

if (process.argv.includes("--browser")) {
  const noModel = () => assert.fail("检查方法修正不应重新调用生成或规划模型");
  function input(item, task) {
    const files = item.spec.web ? env.web.webFiles(item.spec.web) : env.codegen.generateApp(item.spec);
    return { prompt: item.prompt, spec: item.spec, files, artifact: item.artifact, task };
  }
  async function web(kind, template, css) {
    const [title, prompt, body] = template;
    return seed(env, kind, [title, prompt, body, { css }]);
  }
  const game = ["计分", "这块宽和高都翻一番，保留加分",
    'export default function App(){const [n,score]=useState(0);return <main><canvas width="400" height="400"/>' +
    '<button onClick={()=>score(n+1)}>加分</button><output>{n}</output></main>}'];
  const css = "canvas{display:block;width:min(432px,100%);height:auto}";
  const task = { layout, grounded: true, goals: ["宽和高都翻一番"], preserve: ["保留加分"] };
  const good = input(await web("game", game, css), task);
  const wrongMeasurement = await env.qa.runChecks({ ...good, plan: proposed });
  assert.equal(wrongMeasurement.find(c => c.id === "size").status, "failed");
  const frozen = { plan: proposed };
  const verified = await checkDelivery(good, noModel, frozen);
  assert.equal(verified.outcome, "checked", verified.message);
  assert.equal(verified.correctedFrom, proposed.digest);
  assert.equal(verified.planDigest, corrected.digest);
  assert.equal(verified.digest, good.artifact.hash);
  assert.deepEqual(verified.checks.map(c => c.status), ["passed", "passed", "passed", "passed"]);
  assert.match(verified.checks[0].actual, /432×432/);
  const faulty = input(await web("game", game, css.replace("432px", "216px")), task);
  const failed = await checkDelivery(faulty, noModel, frozen);
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.checks.find(c => c.id === "size").status, "failed");
  assert.notEqual(failed.digest, verified.digest);
  const brokenGame = [...game];
  brokenGame[2] = game[2].replace("n+1", "n");
  const changed = await checkDelivery(input(await web("game", brokenGame, css), task), noModel, frozen);
  assert.equal(changed.outcome, "failed");
  assert.equal(changed.checks.find(c => c.id === "score").status, "failed");
  assert.equal(frozen.plan.digest, corrected.digest);
  console.log("PASS 游戏原候选错测后同产物通过，尺寸未改、加分回归各自失败");

  const site = await web("site", cases.site, "main{min-height:1500px}h1{margin:0}");
  const long = input(site, { grounded: true, goals: ["保留标题"], preserve: [], layout: { viewport: "desktop", fit: false } });
  const title = validatePlan(raw([check("title", "@title", "参观指南", 1, "goal", "equals")]));
  assert.equal((await checkDelivery(long, noModel, { plan: title })).outcome, "checked");
  const mustFit = { ...long, task: { ...long.task, layout: { viewport: "desktop", fit: true } } };
  const overflow = await checkDelivery(mustFit, noModel, { plan: validatePlan(raw([fits])) });
  assert.equal(overflow.outcome, "failed");
  assert.match(overflow.checks[0].actual, /纵向溢出 [1-9]/);
  console.log("PASS 网站同一长页在允许滚动时通过，明确适配首屏时发现纵向溢出");

  for (const [kind, steps, rule, repair] of [
    ["tool", [fill("长度", "3"), click("换算")], check("converted", "@output", "300", 2, "goal", "equals"), ["*10)", "*100)"]],
    ["general", [fill("草稿", "松柏"), click("下一步")], check("preview", "@output", "松柏", 2, "goal", "equals"),
      ['setPreview("")', "setPreview(draft)"]],
    ["data", [click("新增第一条图书"), fill("书名", "月桥"), click("保存"), wait],
      check("saved", "@row", "月桥", 4, "goal", "persisted")],
  ]) {
    const original = await seed(env, kind);
    const checks = { plan: validatePlan(raw([rule], steps)) };
    const digest = checks.plan.digest;
    const initial = input(original);
    const broken = await checkDelivery(initial, noModel, checks);
    assert.equal(broken.outcome, "failed", kind + " " + broken.message);
    const spec = structuredClone(original.spec);
    if (repair) spec.web.tsx = spec.web.tsx.replace(...repair);
    else spec.collections[0].fields.find(field => field.name === "note").required = false;
    const files = repair ? env.web.webFiles(spec.web) : env.codegen.generateApp(spec);
    const artifact = await (repair ? env.web.buildWeb(files) : env.builder.buildProject(files));
    const fixed = await checkDelivery({ ...initial, spec, files, artifact }, noModel, checks);
    assert.equal(fixed.outcome, "checked", kind + " " + fixed.message);
    assert.equal(fixed.planDigest, digest);
    assert.ok(fixed.checks.every(c => c.status === "passed"));
    assert.equal(env.store.listVersions(original.scope.pid).length, 1);
    console.log("PASS", kind, "故障候选未通过，修正后沿用同一检查，未更新用户草稿");
  }
}
