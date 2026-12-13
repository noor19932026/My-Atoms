// Node 24。只校验字符串解析、精确补丁和请求选择，不调用模型，不生成或运行应用。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const { parseResponse, applyEdits, applyStyles, needsMobileCheck, webPrompt, WebOutputError, boundaries } = await import("../src/lib/web/model.ts");
const { applyRepair, PatchIssue } = await import("../src/lib/web/repair-patch.ts");
hook.deregister();

const metadata = { title: "格式验收", accent: "#1a2b3c", summary: "检查版本的「文件」" };
const json = JSON.stringify(metadata);
const tsx = "export default VALUE;";
const css = "p { color: var(--accent); }";
const block = (lang, text, marker = "```") => [marker + lang, text, marker].join("\n");
const source = block("tsx", tsx) + "\n" + block("css", css);
const full = block("json", json) + "\n" + source;
const parse = text => parseResponse(text, "general");
const first = Object.freeze(parse(full));
assert.deepEqual(first, { kind: "general", ...metadata, tsx, css });

for (const text of [
  json + "\n" + source,
  JSON.stringify(metadata, null, 2) + "\n" + source,
  ["\uFEFF" + block(" JSON ", json), block(" JSX ", tsx), block(" CSS ", css)].join("\r\n").replace(/\r?\n/g, "\r\n"),
  [block("", json), block("tsx filename=\"src/App.tsx\"", tsx), block("css:src/styles.css", css)].join("\n"),
  [block("metadata.json", json), block("App.tsx", tsx, "~~~~"), block("./src/styles.css", css)].join("\n"),
  [block("json", json), "### `src/App.tsx`", block("typescript", tsx), "**src/styles.css**", block("", css)].join("\n"),
  [block("json", json), block("", "// src/App.tsx\n" + tsx), block("", "/* src/styles.css */\n" + css)].join("\n"),
]) assert.deepEqual(parse(text), first);
for (const [raw, expected] of [["#1a3", "#11aa33"], ["  Fbc ", "#FFbbcc"], ["AAbbcc", "#AAbbcc"]]) {
  assert.equal(parse(full.replace(metadata.accent, raw)).accent, expected);
}
console.log("PASS 规范和裸 JSON、围栏语言、文件标签、换行及十六进制颜色");

function rejects(code, action) {
  assert.throws(action, error => error instanceof WebOutputError && error.code === code && /[\u4e00-\u9fff]/.test(error.message));
}
for (const text of [
  full + "\n" + block("jsx", tsx),
  full + "\n" + block("src/styles.css", css),
  json + "\n" + full,
  full.replace('"title":', '"title":"重复", "title":'),
  full.replace('"title":', '"\\u0074itle":"重复", "title":'),
  full.replace("```tsx", "```tsx src/styles.css"),
  full.replace("```css", "```../src/styles.css"),
  full.replace("```tsx", "```html"),
  full.replace(tsx, ""), full.replace("export default", "export"), full.replace(json, "{,}"),
  full.replace(css, ""), full.replace(css, "x".repeat(32001)),
  ...["", "#12345", "##aaa", "red", "12345678", "#123; color:red", "var(--x)", "fff</style>"].map(color =>
    full.replace(metadata.accent, color)),
]) rejects("format", () => parse(text));
rejects("truncated", () => parse(full.slice(0, -3)));
rejects("truncated", () => parse(full + "\n```tsx\npartial"));
console.log("PASS 重复字段、重复文件、标签冲突、截断、超限及非法颜色被拒绝");

const request = { prompt: "检查标记", kind: "general" };
const hint = "第 2 行缺少闭合符号";
const create = webPrompt(request);
assert.ok(!create.base && create.system.includes(boundaries));
assert.equal(webPrompt(request, { error: hint }).system, create.system);
const edit = webPrompt({ ...request, previous: first });
assert.notEqual(edit.system, create.system);
assert.ok(edit.system.includes(boundaries) && edit.system.includes("edits"));
const failed = { ...first, tsx: "export default NEW_VALUE;" };
for (const [input, files, expected] of [
  [request, failed, failed],
  [{ ...request, previous: first }, undefined, first],
  [{ ...request, previous: first }, failed, failed],
]) {
  const next = webPrompt(input, { error: hint, files });
  assert.equal(next.system, edit.system);
  assert.equal(next.base, expected);
  const body = JSON.parse(next.user);
  assert.equal(body.currentApp.tsx, expected.tsx);
  assert.ok(body.repair.includes(hint));
}
console.log("PASS 有源码的首次修复、普通迭代与无效补丁重试均选择局部修改，沿用安全约束及诊断");

const patch = (edits, previous = first) => applyEdits({ summary: "调整标记", accent: "123", edits }, previous);
const update = (find, replace, file = "tsx") => ({ file, find, replace });
const multi = { ...first, tsx: "prefix\r\n  x()\r\n\r\n  y()\r\nsuffix" };
assert.equal(patch([update("x()\ny()", "a()\nb()")], multi).tsx, "prefix\r\n  a()\r\nb()\r\nsuffix");
assert.equal(patch([update("  x()\n\n  y()", "  z()")], multi).tsx, "prefix\r\n  z()\r\nsuffix");
assert.equal(patch([update("  x()\\n\\n  y()", "z()")], multi).tsx, "prefix\r\nz()\r\nsuffix");
const changed = patch([update("VALUE", "NEXT"), update("p {", "span {", "css")]);
assert.equal(changed.tsx, "export default NEXT;");
assert.equal(changed.css, "span { color: var(--accent); }");
assert.equal(changed.accent, "#112233");
assert.equal(applyEdits({ summary: "无改动", edits: [] }, first), first);
assert.equal(applyEdits({ summary: "无改动", edits: [update("VALUE", "VALUE")] }, first), first);
assert.equal(applyEdits({ summary: "仅修改主题色", accent: "#abc", edits: [] }, first).accent, "#aabbcc");
rejects("patch", () => patch([update("VALUE", "a"), update("VAL", "b")]));
rejects("patch", () => patch([update("UNKNOWN", "a")]));
rejects("patch", () => patch([update("VALUE", "a", "../other.ts")]));
rejects("patch", () => patch([update("x()\ny()", "a")], { ...multi, tsx: multi.tsx + "\n" + multi.tsx }));
rejects("patch", () => patch([update("VALUE", "NEW")], { ...first, tsx: tsx + tsx }));
rejects("patch", () => applyEdits({ ...metadata, tsx, css }, first));
rejects("patch", () => applyEdits({ summary: "修改", accent: "red", edits: [] }, first));
console.log("PASS 补丁兼容 CRLF 和跨行缩进，拒绝重叠、歧义及非法文件，空修改保持原稿");

const repeated = Object.freeze({
  ...first, tsx: "privateA(VALUE) + privateB(VALUE);", css: "p { color: red; } b { color: red; }",
});
const editValue = update("VALUE", "NEXT");
const after = patch([{ ...editValue, after: ") +" }], repeated);
assert.equal(after.tsx, "privateA(NEXT) + privateB(VALUE);");
const before = patch([{ ...editValue, before: "privateB(" }], repeated);
assert.equal(before.tsx, "privateA(VALUE) + privateB(NEXT);");
const both = patch([
  { ...editValue, before: "privateA(" },
  { ...update("red", "blue", "css"), before: "b { color: " },
  { ...editValue, after: ");" },
], repeated);
assert.equal(both.tsx, "privateA(NEXT) + privateB(NEXT);");
assert.equal(both.css, "p { color: red; } b { color: blue; }");

// 单侧仍有两个候选，组合才唯一。锚点也可以包含正则特殊字符。
const paired = { ...first, tsx: "a.*(VALUE)x a.*(VALUE)y b.*(VALUE)y" };
const pair = { ...editValue, before: "a.*(", after: ")y" };
assert.equal(patch([pair], paired).tsx, "a.*(VALUE)x a.*(NEXT)y b.*(VALUE)y");
rejects("patch", () => patch([{ ...editValue, before: pair.before }], paired));
rejects("patch", () => patch([{ ...editValue, after: pair.after }], paired));
rejects("patch", () => patch([{ ...editValue, before: "privateA(", after: ");" }], repeated));
rejects("patch", () => patch([{ ...editValue, before: "stale" }]));
rejects("patch", () => patch([{ ...editValue, before: "privateB( " }], repeated));
rejects("patch", () => patch([pair, pair], paired));
for (const invalid of [null, 2, [], {}, " ", ""]) {
  rejects("patch", () => patch([{ ...editValue, after: invalid }]));
}
const mixed = { ...first, tsx: "one\n  x()\n  y()\ntwo\r\n  x()\r\n  y()\r\nend" };
const multiline = update("x()\n  y()", "a()\n  b()");
rejects("patch", () => patch([multiline], mixed));
assert.equal(patch([{ ...multiline, before: "two\n  ", after: "\nend" }], mixed).tsx,
  "one\n  x()\n  y()\ntwo\r\n  a()\r\n  b()\r\nend");
rejects("patch", () => patch([{ ...update("x()\ny()", "z()"), before: "two\n  " }], mixed));

assert.throws(() => patch([update("red", "cyan", "css"), editValue], repeated), error =>
  error instanceof WebOutputError && error.code === "patch" && error.message.includes("css"));
assert.throws(() => patch([update("p {", "span {", "css"), editValue], repeated), error => {
  assert.ok(error instanceof WebOutputError && error.code === "patch");
  assert.match(error.message, /第 2 项 tsx.*不唯一.*before.*after/);
  assert.doesNotMatch(error.message, /privateA|privateB|VALUE|NEXT|src\/|\.tsx/);
  const retry = webPrompt({ ...request, previous: repeated }, { error: error.message });
  assert.equal(retry.base, repeated);
  assert.ok(retry.system.includes("before") && retry.system.includes("after") && retry.system.includes(boundaries));
  assert.ok(JSON.parse(retry.user).repair.includes(error.message));
  return true;
});
assert.equal(repeated.css, "p { color: red; } b { color: red; }");
assert.equal(repeated.tsx, "privateA(VALUE) + privateB(VALUE);");
console.log("PASS 前后文消歧只改指定原文，锚点失配或重复则拒绝，重试提示只含编辑序号、类型和定位建议");

const same = { ...first, tsx: "first\r\n  identical\r\nsecond\r\n  identical\r\nend", css: "a{}\nb{}" };
const numbered = webPrompt({ ...request, previous: same }, { error: "位置不唯一", byLine: true });
assert.ok(numbered.byLine && numbered.system.includes("startLine") && numbered.system.includes("媒体查询"));
assert.ok(numbered.system.includes(boundaries) && !numbered.system.includes("before + find"));
assert.equal(JSON.parse(numbered.user).currentApp.tsx, "1|first\n2|  identical\n3|second\n4|  identical\n5|end");
const target = { file: "tsx", startLine: 4, endLine: 4, lines: ["  updated"] };
const numberedPatch = edits => applyEdits({ summary: "局部调整", edits }, same, numbered.byLine);
const result = numberedPatch([target, { ...target, file: "css", startLine: 2, endLine: 2, lines: ["b{}", "c{}"] }]);
assert.equal(result.tsx, "first\r\n  identical\r\nsecond\r\n  updated\r\nend");
assert.equal(result.css, "a{}\nb{}\nc{}");
for (const bad of [{ startLine: 0 }, { endLine: 8 }, { endLine: 3 }, { file: "other" },
  { find: "identical" }, { lines: ["4|foo"] }, { lines: ["a\nb"] }]) {
  rejects("patch", () => numberedPatch([{ ...target, ...bad }]));
}
rejects("patch", () => numberedPatch([target, { ...target, startLine: 3 }]));
rejects("patch", () => numberedPatch([editValue]));
rejects("patch", () => patch([target], same));
console.log("PASS 重试按原始行号修改重复内容，保留换行和其他目标，拒绝越界、重叠及混合协议");

const visual = { ...request, previous: repeated, prompt: "保留原有的加法功能和配色。更新需求：取消先前固定宽度的要求。容器宽度随屏幕缩放，最大宽度 1200，手机宽度下标签和控件单列显示，禁止横向溢出。仅改必要的布局和样式。" };
for (const repair of [undefined, { error: "样式未闭合", files: failed }, { error: "输出无效", byLine: true }]) {
  const plan = webPrompt(visual, repair);
  assert.ok(plan.styleOnly && !plan.byLine && plan.system.includes("!important") && plan.system.includes(boundaries));
  assert.equal(plan.base, repeated);
  assert.equal(JSON.parse(plan.user).css, repeated.css);
}
assert.ok(webPrompt({ ...visual, prompt: "只调整移动端布局，不修改业务逻辑。" }).styleOnly);
for (const prompt of ["只改手机端布局，不要改计算逻辑。", "只调整布局，支持手机和平板，原来的计算逻辑保持不变。"]) {
  assert.ok(webPrompt({ ...visual, prompt }).styleOnly);
}
assert.equal(webPrompt({ ...visual, previous: undefined }).styleOnly, false);
for (const prompt of ["页面只改样式，另外让用户按回车也能计算。",
  "布局方面只改样式，把按钮圆角改成 20 像素。功能方面，计算结果固定显示两位小数。",
  "把页面改成单列", "仅改样式，另外添加计算按钮", "只改布局并修复计算逻辑",
  "不只修改样式", "先讨论是否只改布局", "确认", "取消方案", "发布草稿", "回滚到仅改样式的版本",
  "确认仅改样式的方案", "撤销只改样式的方案", "只改布局，同时把标题改成新名字"]) {
  assert.equal(webPrompt({ ...visual, prompt }).styleOnly, false, prompt);
}
assert.ok(needsMobileCheck(visual.prompt));
assert.equal(needsMobileCheck("仅改布局，桌面不需要适配手机"), false);
assert.equal(needsMobileCheck("仅改样式，换一个配色"), false);
assert.equal(needsMobileCheck("手机端新增统计功能"), false);
const style = { summary: "调整间距", css: "@media (max-width: 600px) { main { gap: 8px !important; } }" };
assert.deepEqual(applyStyles(style, repeated), { ...repeated, summary: style.summary, css: repeated.css + "\n" + style.css });
const failedStyle = applyStyles(style, repeated);
const retryStyle = webPrompt(visual, { error: "宽度超限", files: failedStyle });
assert.equal(JSON.parse(retryStyle.user).rejectedCss, style.css);
assert.equal(retryStyle.base, repeated);
for (const invalid of [{ title: "X" }, { tsx: "X" }, { edits: [] }, { accent: "#aaa" }, { css: "" },
  { css: repeated.css }, { css: "main{" }, { css: '@import "external"; p{}' }]) {
  rejects("patch", () => applyStyles({ ...style, ...invalid }, repeated));
}
console.log("PASS 明确限定样式时只追加 CSS，重试保留原稿，混合功能和控制指令不切换协议");

const message = "Private error detail not for storage";
assert.throws(() => applyRepair(first, message, {
  cause: "检查", summary: "说明", verification: "验证",
  edits: [{ startLine: 1, endLine: 1, lines: [tsx, "// " + message] }],
}), error => error instanceof PatchIssue && !error.message.includes(message));
assert.equal(first.tsx, tsx);
console.log("PASS 拒绝在候选代码中新增错误原文，校验失败不改动草稿");
