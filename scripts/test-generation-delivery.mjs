// Node 24 + Chromium。只复验内存里的真实构建产物，不调用模型、启动网站或读取项目库。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

process.env.ATOMS_LLM_DISABLED = "1";
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
      name += name.endsWith("/modules") ? "/index.ts" : ".ts";
    return next(name, ctx);
  },
});
const [{ buildWeb, webFiles }, { verifyCandidate }, { WebOutputError, webPrompt, applyMixedEdits, needsMobileCheck }] = await Promise.all([
  import("../src/lib/web/build.ts"), import("../src/lib/web/engine.ts"), import("../src/lib/web/model.ts"),
]);
hook.deregister();

const enter = "页面只改样式，另外让用户按回车也能计算。";
const decimal = "布局方面只改样式，把计算按钮圆角改成 20 像素。功能方面，把计算结果固定显示两位小数，整数也要显示 .00。";
const mobileDecimal = "手机端改成单列，计算结果保留两位小数。";
const mobileEnter = "把输入框在手机上改为单列，同时增加回车计算。";
const claims = new Map([
  [enter, "已调整样式并支持按回车计算。"],
  [decimal, "已将按钮圆角改为 20px，结果固定显示两位小数，整数也显示 .00。"],
  [mobileDecimal, "手机端已改为单列，计算结果固定显示两位小数。"],
  [mobileEnter, "手机端输入框已改为单列，支持按回车计算。"],
]);
const previous = Object.freeze({
  kind: "tool", title: "双数加法计算器", accent: "#137b58", summary: "输入两个数，点击计算得到两数之和。",
  tsx: [
    'import { useState } from "react";',
    "export default function App() {",
    '  const [a, setA] = useState("");',
    '  const [b, setB] = useState("");',
    '  const [result, setResult] = useState("");',
    "  function calculate() {",
    "    const sum = Number(a) + Number(b);",
    "    setResult(String(sum));",
    "  }",
    "  return <main>",
    "    <h1>双数加法计算器</h1>",
    '    <div className="inputs">',
    '      <label>第一个数<input type="number" step="any" value={a} onChange={e => setA(e.target.value)}/></label>',
    '      <label>第二个数<input type="number" step="any" value={b} onChange={e => setB(e.target.value)}/></label>',
    "    </div>",
    "    <button onClick={calculate}>计算</button>",
    "    <output>结果：{result}</output>",
    "  </main>;",
    "}",
  ].join("\n"),
  css: [
    "* { box-sizing: border-box } body { margin: 0 }",
    "main { min-width: 760px; padding: 16px }",
    ".inputs { display: grid; grid-template-columns: 1fr 1fr; gap: 12px }",
    "label, input { display: block; min-width: 0; width: 100% }",
    "input, button { padding: 10px } button, output { margin: 10px; font-size: 18px }",
  ].join("\n"),
});
const original = { ...previous };
const rounded = previous.css + "\nbutton { border-radius: 20px }";
const narrow = rounded + "\n@media (max-width: 600px) { main { min-width: 0 } .inputs { grid-template-columns: 1fr } }";
const wide = narrow + "\nmain { min-width: 760px }";
const sideBySide = rounded + "\n@media (max-width: 600px) { main { min-width: 0 } .inputs { grid-template-columns: 1fr 1fr } }";
const correctDecimal = previous.tsx.replace("String(sum)", "sum.toFixed(2)");
const correctEnter = previous.tsx.replace('<div className="inputs">',
  '<div className="inputs" onKeyDown={e => { if (e.key === "Enter") calculate(); }}>');
const cosmetic = previous.tsx.replace("<button ", "<button style={{ borderRadius: 20 }} ");
const wrongDecimal = correctDecimal.replace("sum.toFixed(2)", "String(Number(sum.toFixed(2)))");
const inertEnter = correctEnter.replace("calculate();", "e.preventDefault();");
const handler = ' onKeyDown={e => { if (e.key === "Enter") calculate(); }}';
const firstEnter = previous.tsx.replace("value={a}", "value={a}" + handler);
const secondEnter = previous.tsx.replace("value={b}", "value={b}" + handler);
const auto = previous.tsx.replace("{result}", "{String(Number(a) + Number(b))}");

for (const [prompt, styleOnly, mobile] of [
  ["只改手机端布局，请把两个输入框上下排，不要改计算逻辑。", true, true],
  ["只调整布局，支持手机和平板，原来的计算逻辑保持不变。", true, true],
  [enter, false, false], [decimal, false, false], [mobileDecimal, false, true], [mobileEnter, false, true],
]) {
  const route = webPrompt({ previous, prompt, kind: previous.kind });
  assert.equal(route.styleOnly, styleOnly, prompt);
  assert.equal(!!route.mixed, mobile && !styleOnly, prompt);
  assert.equal(needsMobileCheck(prompt), mobile, prompt);
  assert.equal(route.system.includes("390px"), mobile, prompt);
}
console.log("PASS 四个原始分流用例及两条混合需求分别触发正确的修改与验收路径");

// 所有候选都声称已满足要求。行为判定必须基于可操作的页面和实际计算结果。
async function check(label, prompt, tsx, css, expected, base = previous) {
  const web = { ...base, tsx, css, summary: claims.get(prompt) ?? "已按要求完成修改。" };
  const artifact = await buildWeb(webFiles(web));
  const verify = () => verifyCandidate(base, web, prompt, artifact);
  if (expected === "passed" || expected === "manual") {
    const result = await verify();
    assert.equal(result.tsx, tsx, label);
    assert.equal(result.css, css, label);
    assert.equal(result.summary.includes("待人工复测"), expected === "manual", label);
  } else {
    await assert.rejects(verify, error => {
      assert.ok(error instanceof WebOutputError, label);
      assert.equal(error.code, expected, label);
      assert.ok(error.message.trim() && !error.message.includes(process.cwd()), label);
      return true;
    }, label);
  }
  assert.deepEqual(previous, original, "复验不能修改原草稿");
  console.log("PASS " + label);
}

await check("只改 CSS 和摘要无法交付回车计算", enter, previous.tsx, rounded, "behavior");
await check("圆角生效不能代替结果固定两位小数", decimal, previous.tsx, rounded, "behavior");
await check("样式调整和回车计算同时生效", enter, correctEnter, rounded, "passed");
await check("圆角调整和两位小数同时生效", decimal, correctDecimal, rounded, "passed");

await check("窄屏单列和两位小数同时生效", mobileDecimal, correctDecimal, narrow, "passed");
await check("窄屏单列和回车计算同时生效", mobileEnter, correctEnter, narrow, "passed");
const inline = { ...previous, tsx: previous.tsx.replace("<main>", "<main style={{ width: 1200, minWidth: 1200 }}>") };
const mixedRequests = [
  "取消先前的固定宽度。手机端改成单列，两个输入框上下排列，所有控件完整可见，禁止横向溢出。电脑端输入框仍并排，最大宽度 1200 像素。计算结果保留两位小数，整数也要显示 .00。保留原有配色和加法。",
  "手机端改成单列，计算结果保留两位小数。取消原有的固定宽度，手机上不横向滚动。大屏时输入框保持并排。",
];
const broken = { ...inline, tsx: inline.tsx.replace("</main>", "</section>") };
const mixedPatch = {
  summary: "调整窄屏布局并固定显示两位小数。",
  appendCss: "main { width: 100% !important; min-width: 0 !important; max-width: 1200px } @media (max-width: 600px) { .inputs { grid-template-columns: 1fr } }",
  edits: [{ file: "tsx", find: "String(sum)", replace: "sum.toFixed(2)" }],
};
for (const prompt of mixedRequests) {
  const request = { previous: inline, kind: inline.kind, prompt };
  const plan = webPrompt(request);
  assert.ok(plan.mixed && plan.system.includes("appendCss") && plan.system.includes("固定显示 2 位小数"));
  const fresh = webPrompt(request, { syntax: true, files: broken, error: "JSX 标签" });
  assert.equal(fresh.base, inline);
  assert.equal(JSON.parse(fresh.user).currentApp.tsx, inline.tsx);
  const patched = applyMixedEdits(mixedPatch, fresh.base);
  assert.equal(patched.tsx, inline.tsx.replace("String(sum)", "sum.toFixed(2)"));
  assert.equal(patched.css, inline.css + "\n" + mixedPatch.appendCss);
  const numbered = webPrompt(request, { error: "位置不唯一", byLine: true });
  assert.ok(numbered.byLine && numbered.system.includes("startLine"));
  assert.deepEqual(applyMixedEdits({ ...mixedPatch, edits: [
    { file: "tsx", startLine: 8, endLine: 8, lines: ["    setResult(sum.toFixed(2));"] },
  ] }, inline, numbered.byLine), patched);
}
assert.throws(() => applyMixedEdits({ ...mixedPatch, appendCss: "@import 'x';" }, inline), WebOutputError);
assert.throws(() => applyMixedEdits({ ...mixedPatch, edits: [{ file: "css" }] }, inline), WebOutputError);
const combined = applyMixedEdits(mixedPatch, inline);
await check("混合修改的语法纠正从原稿追加 CSS，仅修改结果表达式", mixedRequests[0], combined.tsx, combined.css, "passed", inline);
await check("精度正确但手机仍然横滚", mobileDecimal, correctDecimal, wide, "layout");
// 首轮功能正确但布局不合格。若纠正布局时撤回功能，不能以首轮产物为比较基准放行。
const rejected = { ...previous, tsx: correctDecimal, css: wide };
const retry = webPrompt({ previous, prompt: mobileDecimal, kind: previous.kind },
  { files: rejected, error: "390px 下仍有横向溢出" });
assert.equal(retry.base, rejected);
assert.match(retry.system, /390px/);
assert.match(retry.system, /固定显示 2 位小数/);
const retryPatch = { summary: claims.get(mobileDecimal), appendCss: "main { min-width: 0 }", edits: [
  { file: "tsx", find: "sum.toFixed(2)", replace: "String(sum)" },
] };
const reverted = applyMixedEdits(retryPatch, retry.base);
assert.equal(reverted.css, wide + "\n" + retryPatch.appendCss);
assert.equal(reverted.tsx, previous.tsx);
await check("纠正布局时撤回功能仍按原稿拒绝，原稿保持不变", mobileDecimal, reverted.tsx, reverted.css, "behavior");
await check("回车可用但手机仍然横滚", mobileEnter, correctEnter, wide, "layout");
await check("回车可用且手机无横滚，但输入框仍然并排", mobileEnter, correctEnter, sideBySide, "layout");
await check("内联样式改动不能冒充实现回车", mobileEnter, cosmetic, narrow, "behavior");
await check("格式代码丢失整数尾零", mobileDecimal, wrongDecimal, narrow, "behavior");
await check("整数补零正确但小数被截掉", mobileDecimal,
  correctDecimal.replace("sum.toFixed(2)", "Math.trunc(sum).toFixed(2)"), narrow, "behavior");
await check("存在按键处理器但回车没有计算", mobileEnter, inertEnter, narrow, "behavior");
await check("任一框回车不能只绑定第二框", "在任一输入框按回车计算。", secondEnter, narrow, "behavior");
await check("任一框回车不能只绑定第一框", "在任一输入框按回车计算。", firstEnter, narrow, "behavior");
await check("只要求第二框回车时不误伤", "只在第二个输入框按回车计算。", secondEnter, narrow, "passed");
await check("只要求第一框回车时不误伤", "第一个输入框按回车计算。", firstEnter, narrow, "passed");
await check("实时结果不能冒充验证了回车", "在任一输入框按回车计算。", auto, narrow, "manual");
await check("保留已有回车行为无需更改 JS", "仅改手机布局，保留原有回车计算。", correctEnter, narrow, "passed",
  { ...previous, tsx: correctEnter });

// 原稿已有最小宽度限制，本轮没有要求手机布局时，不因原有横滚拒绝无关修改。
await check("明确排除手机适配", "只改样式，把计算按钮圆角改成 20 像素，不需要适配手机。",
  previous.tsx, rounded, "passed");
await check("纯功能修改保留原布局", "按回车也能计算。", correctEnter, previous.css, "passed");
await check("纯样式修改不要求逻辑变化", "仅改样式，把计算按钮圆角改成 20 像素，计算逻辑保持不变。",
  previous.tsx, rounded, "passed");
await check("仅调整手机布局可用 CSS 完成", "只改手机端布局，输入框改成单列，不要改计算逻辑。",
  previous.tsx, narrow, "passed");

// 单项换算不能套用两数相加的预期结果。无法独立复算时，候选需要明确标记人工复测。
const converter = Object.freeze({
  ...previous, title: "距离换算", summary: "把千米换算为米。", css: narrow,
  tsx: [
    'import { useState } from "react";',
    "export default function App() {",
    '  const [value, setValue] = useState("");',
    '  const [result, setResult] = useState("");',
    "  return <main>",
    '    <label>千米<input type="number" value={value} onChange={e => setValue(e.target.value)}/></label>',
    "    <button onClick={() => setResult(String(Number(value) * 1000))}>换算</button>",
    "    <output>结果：{result} 米</output>",
    "  </main>;",
    "}",
  ].join("\n"),
});
await check("无法可靠验证的工具保留人工复测提示", "计算结果保留两位小数。",
  converter.tsx.replace("String(Number(value) * 1000)", "(Number(value) * 1000).toFixed(2)"),
  converter.css, "manual", converter);
