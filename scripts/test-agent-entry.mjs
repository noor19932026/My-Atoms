// 默认离线，只检查权限、版本与输入。显式 --live 才向本地配置的 qwen-plus 发请求。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { isolated, seed } from "./test-p04-fixtures.mjs";

const live = process.argv.includes("--live");
if (!live) process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(name))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, ctx);
} });
const [{ creationIntent, iterationIntent }, { readOnlyIntent }, { decide, constrainRevision }] = await Promise.all([
  import("../src/lib/agent-intent.ts"), import("../src/lib/debug/intent.ts"), import("../src/lib/dialogue.ts"),
]);
hook.deregister();
for (const text of ["先不要修改", "先不修改，解释原因", "请先别动代码", "先不要改", "只读", "暂时不用修复。"]) {
  assert.ok(readOnlyIntent(text), text);
}
for (const text of ["不要修改标题，只换配色", "先分析然后修复", "不要改文字，优化间距", "先排查并修改"]) {
  assert.ok(!readOnlyIntent(text), text);
}
const sample = await seed(env, "tool", ["剧场座位表", "调整座位布局",
  "export default function App(){return <main><h1>座位</h1><button>取消选座</button></main>}"]);
const { saved, scope } = sample;
const versions = () => env.store.listVersions(saved.id).length;
const original = versions();
const long = "保留手机端排版。" + "排版".repeat(1900) + "把标题换成场次。";
assert.equal(decide(saved, long, null, "change").prompt, long);
assert.equal(decide(saved, "恢复按钮改名为重置", null, "change").prompt, "恢复按钮改名为重置");
const proposal = () => env.store.saveReview(saved.id, { spec: saved.spec, prompt: "标题改成场次",
  baseVersionId: saved.draftVersionId, source: "llm", changes: [], unchanged: [] });
if (live) {
  assert.equal(env.llm.llmStatus().model, "qwen-plus");
  let calls = 0;
  const fetch = globalThis.fetch;
  globalThis.fetch = (url, args) => {
    const request = JSON.parse(args.body);
    assert.equal(request.model, "qwen-plus");
    calls++;
    return fetch(url, args);
  };
  try {
    const approved = "按已确认方案开发厨房换算工具，输入克数并换算为千克，提供清空按钮。";
    const retry = await creationIntent(scope.owner, "就按刚才我确认的那个再跑一遍，没别的要求。", approved);
    assert.equal(retry.retry, true);
    assert.equal(retry.kind, "tool");
    const replace = await creationIntent(scope.owner, "刚才那个不要了，改做一个有分类筛选的摄影作品集网站。", approved);
    assert.ok(!replace.retry && replace.kind === "site");
    console.log("PASS 复用原确认方案与更换创建目标");
    const run = async (prompt, expected, previous) => {
      const result = await iterationIntent(scope.owner, saved, prompt, previous);
      console.log("INTENT", result.route, result.task?.goals.length, "goals", result.task?.preserve.length, "preserved");
      assert.equal(result.route, expected, prompt);
      return result;
    };
    await run("原来应该是3行5列的座位表，0表示空白。结果全挤在第一行。请调整为3行5列，整个区域500×300px。", "repair");
    await run("新增一个输入框，空白时显示错误提示", "change");
    await run("只解释，先不要改。为什么座位都挤在一行？", "question");
    const previous = { status: "failed", attempts: [], prompt: "最右侧座位被裁切，无法看到完整编号" };
    const correction = await run("还是那样，先分析再修复，顺便把标题改成剧场。不要改变取消选座功能。", "repair", previous);
    assert.ok(correction.followup);
    assert.ok(correction.task.goals.length >= 2);
    assert.match(correction.task.goals.join(""), /剧场/);
    assert.match(correction.task.preserve.join(""), /取消/);
    const pending = proposal();
    await run("这个方案我不喜欢，标题不要用场次，换成今日剧目", "change");
    assert.equal(env.store.pendingReview(saved.id).id, pending.id);
  } finally {
    globalThis.fetch = fetch;
    console.log("qwen-plus requests:", calls);
  }
} else {
  const pending = proposal();
  assert.equal(decide(saved, "标题要换成剧场", null, "change").prompt, "标题要换成剧场");
  assert.equal(env.store.pendingReview(saved.id).id, pending.id);
  const data = await seed(env, "data");
  const next = structuredClone(data.spec);
  next.collections[0].fields.push({ name: "price", label: "价格", type: "number" },
    { name: "published", label: "出版日期", type: "date" }, { name: "isbn", label: "编号", type: "text" });
  const limited = constrainRevision(data.spec, next, "给图书新增价格、出版日期字段");
  assert.deepEqual(limited.collections[0].fields.map(f => f.label), ["书名", "作者", "备注", "价格", "出版日期"]);
  assert.equal(constrainRevision(data.spec, next, "新增分类字段"), null);
}
assert.equal(versions(), original);
console.log("PASS 本轮长输入、只读边界、独立项目和普通待确认方案未被修改");
