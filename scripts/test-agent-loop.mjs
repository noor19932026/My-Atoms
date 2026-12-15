// 独立库。--live 显式启用当前服务端配置中的 qwen-plus，统计实际请求。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { isolated, seed, command } from "./test-p04-fixtures.mjs";

const live = process.argv.includes("--live");
if (!live) process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(name)) {
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  }
  return next(name, ctx);
} });
const { creationIntent, iterationIntent } = await import("../src/lib/agent-intent.ts");
hook.deregister();

const feedback = "原来应该是3行5列的座位表，0表示空白。结果全挤在第一行。请调整为3行5列，整个区域500×300px。";
const sample = await seed(env, "tool", ["剧场座位表", feedback, [
  "export default function App(){",
  "  const spots=Array.from({length:15},(_,i)=>i+1);",
  "  return <main><h1>剧场座位表</h1><section className='seats'>",
  "    {[0,1,2].map(r=><div key={r} className='band'>",
  "      {spots.slice(r*5,r*5+5).map(n=><span key={n}>{n}</span>)}",
  "    </div>)}",
  "  </section></main>",
  "}",
].join("\n"), { css: [
  ".seats { width:500px; height:300px; display:grid; grid-template-columns:repeat(5,1fr); grid-template-rows:repeat(3,1fr); }",
  ".band { display:flex; }",
  ".band span { flex:1; background:#ddd; border:1px solid #555; box-sizing:border-box; }",
].join("\n") }]);
const rule = { id:"shape", title:"座位排列", assert:"grid", target:"@page", expected:"3x5@500x300",
  required:true, role:"goal", after:1 };
const raw = { goal:feedback, viewport:"desktop", steps:[{ action:"wait", ms:200 }], checks:[rule] };
const plan = env.planner.validatePlan(raw);
for (const expected of ["0x5", "3x5@-1x1", "3x5<script>", "1x1000000"]) {
  assert.throws(() => env.planner.validatePlan({ ...raw, checks:[{ ...rule, expected }] }));
}
const check = async artifact => (await env.qa.runChecks({ spec: sample.spec, plan, artifact }))[0];
const before = await check(sample.artifact);
assert.equal(before.status, "failed", before.actual);
const correct = { ...sample.spec.web, css: sample.spec.web.css + "\n.band { display:contents }" };
const after = await check(await env.web.buildWeb(env.web.webFiles(correct)));
assert.equal(after.status, "passed", after.actual);
console.log("PASS Chromium 识别 15 个元素挤在一行，真实 3×5 网格通过");

const owner = sample.scope.owner;
const { limits } = env.jobs;
if (!live) {
  delete process.env.ATOMS_DEBUG_MAX_REPAIRS;
  delete process.env.ATOMS_DEBUG_MAX_CALLS;
  assert.equal(limits().calls, 10);
  process.env.ATOMS_DEBUG_MAX_CALLS = "25";
  assert.equal(limits().calls, 20);
  const { job, ticket } = env.jobs.enqueue(sample.scope, command(env, sample), feedback, undefined, 1);
  for (let i=1; i<20; i++) env.jobs.checkpoint(ticket, job, "repair");
  assert.equal(job.modelCalls, 20);
  assert.throws(() => env.jobs.checkpoint(ticket, job, "repair"), /预算/);
  env.jobs.cancelJob(sample.scope, job.id);
  console.log("PASS 初始意图计入预算，默认 10，上限 20，超出后阻断");
} else {
  assert.equal(env.llm.llmStatus().model, "qwen-plus");
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, args) => {
    assert.equal(JSON.parse(args.body).model, "qwen-plus");
    calls++;
    return realFetch(url, args);
  };
  try {
    const created = await creationIntent(owner, "做一款单机的颜色记忆游戏，点击配对，显示分数，支持重开");
    assert.deepEqual(created, { kind:"game", discuss:false });
    const read = await iterationIntent(owner, sample.saved, "只分析为什么都在第一行，先不要改");
    assert.equal(read.route, "question");
    const followup = await iterationIntent(owner, sample.saved, "添加一个输入框，空白时显示错误提示");
    assert.equal(followup.route, "change");
    console.log("PASS 真实模型识别创建、只读分析、包含空白与错误字样的新增需求");
    const visual = await seed(env, "site", ["展馆入口",
      "标题和白色背景融在一起，调高前景对比度，保留浅色底和字号。我只能看出颜色不对，文字已经显示。",
      "export default function App(){return <main><h1>展馆公告</h1></main>}",
      { css:"main { background: #fff; }\nh1 { color: #fefefe; font-size: 36px; }" }]);
    for (const item of [sample, visual]) {
      const start = calls;
      const intent = await iterationIntent(item.scope.owner, item.saved, item.prompt);
      assert.equal(intent.route, "repair");
      const cmd = command(env, item);
      const { job, ticket } = env.jobs.enqueue(item.scope, cmd, item.prompt, undefined, 1);
      await env.debug.runDebug(ticket, job, "repair");
      const saved = env.jobs.getJob(item.scope, job.id);
      console.log("RESULT",item.spec.web.kind,saved.status,"calls",saved.modelCalls,"attempts",saved.attempts.length,
        "reproduction",saved.diagnosis?.reproduction,"manual",!!saved.manualReview, saved.message, saved.attempts.map(a=>a.result));
      assert.equal(calls - start, saved.modelCalls);
      assert.ok(calls - start <= limits().calls);
      assert.equal(saved.status, "pending_confirmation");
      assert.equal(env.store.listVersions(item.scope.pid).length, 1);
      const { candidate } = env.store.proposalEntry(item.scope.pid, saved.proposalId);
      assert.equal(!!candidate.manualReview, item === visual);
      if (item === sample) {
        assert.ok(saved.plan.checks.some(c => c.assert === "grid" && c.role === "goal"));
        const result = await check(await env.web.buildWeb(env.web.webFiles(candidate.spec.web)));
        assert.equal(result.status, "passed");
      } else assert.ok(!candidate.spec.web.css.includes("#fefefe") || candidate.spec.web.css !== visual.spec.web.css);
      const confirmed = await env.orchestrator.startRun(item.saved, candidate.prompt, "iterate", { candidate });
      for (let i=0; i<120 && !env.store.getRun(confirmed.id)?.finishedAt; i++) await wait(100);
      assert.equal(env.store.getRun(confirmed.id).status, "ready");
      assert.equal(env.store.listVersions(item.scope.pid).length, 2);
      assert.equal(calls - start, saved.modelCalls);
      console.log("PASS 确认后仅生成一个新草稿，确认未重新请求模型");
    }
  } finally { console.log("TOTAL qwen-plus calls", calls); }
}
