// Node 24。只替换模型 HTTP 响应，解析、受限构建和修复进度使用真实实现。
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

for (const name of Object.keys(process.env)) {
  if (name.endsWith("_API_KEY") || name.startsWith("LLM_")) delete process.env[name];
}
Object.assign(process.env, {
  ATOMS_DATA_DIR: await mkdtemp(join(tmpdir(), "atoms-web-model-")),
  ATOMS_LLM_DISABLED: "0", ATOMS_CONCURRENCY: "4",
  ATOMS_REQUESTS_PER_MINUTE: "30", ATOMS_DEBUG_MAX_CALLS: "3",
  LLM_BASE_URL: "https://mock.invalid/v1", LLM_MODEL: "offline-fixture", LLM_API_KEY: "test-only",
});

const calls = [];
let queue = [];
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({
    endpoint: url === "https://mock.invalid/v1/chat/completions",
    authorized: init.headers.authorization === "Bearer test-only",
    body,
  });
  const item = queue.shift();
  if (typeof item === "number") return new Response("private-provider-diagnostic", { status: item });
  if (!item) throw new Error("模拟回包已用完");
  return Response.json({ choices: [{ message: { content: item }, finish_reason: "stop" }] });
};

const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const [{ prepareWeb }, { WebFailure }, store] = await Promise.all([
  import("../src/lib/web/engine.ts"), import("../src/lib/web/model.ts"), import("../src/lib/store.ts"),
]);
hook.deregister();

const owner = "test-author";
const prompt = "做一个自定义点击计数工具，每次点击加七。";
const now = Date.now();
const project = Object.freeze({
  id: "p_offline", name: "计数", slug: "counter", prompt, spec: null,
  status: "draft", createdAt: now, updatedAt: now,
});
store.createProject(owner, project);
const metadata = { title: "七步计数", accent: "#476ae1", summary: "每次点击加七" };
const good = [
  'import { useState } from "react";',
  "export default function App() {",
  "  const [count, setCount] = useState(0);",
  "  return <button onClick={() => setCount(n => n + 7)}>{count}</button>;",
  "}",
].join("\n");
const css = "button { color: var(--accent); }";
const block = (name, value) => "```" + name + "\n" + value + "\n```";
const response = tsx => [block("json", JSON.stringify(metadata)), block("tsx", tsx), block("css", css)].join("\n");
const valid = response(good);
const foreign = response('import "unexpected-package";\n' + good);
const network = response('fetch("/data");\n' + good);

function mock(...responses) {
  calls.length = 0;
  queue = responses;
}

function checkCalls(count, patchRetry = false) {
  assert.equal(calls.length, count);
  assert.equal(queue.length, 0);
  for (const [index, { endpoint, authorized, body }] of calls.entries()) {
    assert.ok(endpoint && authorized, "仅可使用模拟配置");
    assert.equal(body.model, "offline-fixture");
    assert.deepEqual(body.response_format, patchRetry && index ? { type:"json_object" } : undefined,
      "首版返回源码，已有文件上的修正使用 JSON 补丁");
    assert.ok(body.messages.some(m => m.role === "user" && m.content.includes(prompt)));
  }
}

const prepare = () => prepareWeb(project, prompt, "tool", owner);
function checkResult({ spec, files, source, artifact }) {
  assert.equal(source, "llm");
  assert.equal(spec.appName, metadata.title);
  assert.equal(spec.web.kind, "tool");
  assert.equal(spec.web.template, undefined);
  assert.deepEqual(spec.collections, []);
  assert.equal(files["src/App.tsx"], good);
  assert.equal(files["src/styles.css"], css);
  assert.ok(artifact.web && artifact.js && artifact.css);
  assert.equal(artifact.hash, store.digest(JSON.stringify(files)));
}

mock(valid);
const first = await prepare();
checkResult(first);
checkCalls(1);
console.log("PASS 首次创建解析 JSON、TSX、CSS 三个代码块，真实构建与源码摘要一致");

const iteration = { ...project, spec: first.spec };
const edits = [{ file: "tsx", find: "n + 7", replace: "n + 9" }];
mock(JSON.stringify({ ...metadata, summary: "每次点击加九", edits }));
const updated = await prepareWeb(iteration, "每次点击改为加九", "tool", owner);
assert.equal(calls.length, 1);
assert.equal(updated.spec.web.tsx, good.replace("n + 7", "n + 9"));
assert.equal(updated.spec.web.css, css);
assert.equal(first.spec.web.tsx, good);
const formatted = { ...first.spec, web: { ...first.spec.web, tsx: good.replace("  return", "    return") } };
mock(JSON.stringify({ ...metadata, edits: [
  { file: "tsx", find: good.split("\n").slice(2, 4).join("\n"),
    replace: good.split("\n").slice(2, 4).join("\n").replace("n + 7", "n + 8") },
  { file: "css", find: ".irrelevant {}", replace: ".irrelevant {}" },
] }));
const reindented = await prepareWeb({ ...iteration, spec: formatted }, "每步改为八", "tool", owner);
assert.match(reindented.spec.web.tsx, /n \+ 8/);
assert.equal(calls.length, 1);
mock(JSON.stringify({ ...metadata, title: "仅改元信息", edits: [] }), JSON.stringify({ ...metadata, title: "仍仅改元信息", edits: [] }));
await assert.rejects(prepareWeb(iteration, "增加重置按钮", "tool", owner), WebFailure);
assert.equal(calls.length, 2);
// 不同失败提供了新信息时应继续，旧预算为 3 时这条路径曾提前中断。
const linePatch = JSON.stringify({ summary: "加九", edits: [{ file: "tsx", startLine: 4, endLine: 4,
  lines: [good.split("\n")[3].replace("n + 7", "n + 9")] }] });
mock(JSON.stringify({ ...metadata, edits:[...edits,...edits] }), block("json", JSON.stringify(metadata)), linePatch);
const continued = await prepareWeb(iteration, "修改计数", "tool", owner);
assert.equal(calls.length, 3);
assert.equal(continued.spec.web.tsx, good.replace("n + 7", "n + 9"));
console.log("PASS 不同失败后继续修正并交付，重复相同失败时停止");
mock(JSON.stringify({ ...metadata, edits: [...edits, ...edits] }), linePatch);
const retried = await prepareWeb(iteration, "修改计数", "tool", owner);
assert.equal(retried.files["src/App.tsx"], good.replace("n + 7", "n + 9"));
assert.equal(retried.files["src/styles.css"], css);
assert.match(calls[1].body.messages[0].content, /startLine/);
assert.equal(calls.length, 2);
assert.deepEqual(calls[0].body.response_format, { type: "json_object" });
console.log("PASS 定位补丁只改目标，保留样式与旧版，重叠补丁触发重新校验");

const fixImport = JSON.stringify({ summary: "移除未知依赖", edits: [
  { file: "tsx", find: 'import "unexpected-package";\n', replace: "" },
] });
mock(foreign, fixImport);
checkResult(await prepare());
checkCalls(2, true);
const repair = calls[1].body.messages.find(m => m.role === "user").content;
assert.match(repair, /修复|校验/);
assert.match(repair, /仅允许|导入|import/i);
console.log("PASS 非 React 依赖触发一次修复，第二份源码通过受限构建");

mock(network, JSON.stringify({ summary:"仍有网络调用", edits:[{ file:"tsx", find:"/data", replace:"/other" }] }));
await assert.rejects(prepare(), error => error instanceof WebFailure && /校验|构建/.test(error.message));
checkCalls(2, true);
assert.equal(store.ownedProject(owner, project.id).spec, null);
assert.equal(store.listVersions(project.id).length, 0);
checkResult(first);
console.log("PASS 两次返回网络调用后停止，不写草稿、不创建版本，原有成功候选保持不变");

mock(503);
await assert.rejects(prepare(), error => error instanceof WebFailure &&
  /模型/.test(error.message) && !error.message.includes("private-provider-diagnostic"));
checkCalls(1);
assert.equal(store.ownedProject(owner, project.id).spec, null);
assert.equal(store.getBalance(owner), 100);
console.log("PASS 模型不可用时明确失败，不泄露服务响应、不回退为台账或结算积分");

// 历史部署可能仍有旧配置，模型的自动修复也不应被旧计数或频率阻断。
process.env.ATOMS_MODEL_CALLS_PER_DAY = "0";
process.env.ATOMS_REQUESTS_PER_MINUTE = "0";
mock(foreign, fixImport);
checkResult(await prepare());
checkCalls(2, true);
console.log("PASS 已废弃的每日额度与非模型频率设置均不影响模型修复");
