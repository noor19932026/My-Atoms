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
const { candidateEvidence, coverageScope, groundedReview } = await import("../src/lib/debug/source-review.ts");
const { checkDelivery } = await import("../src/lib/debug/delivery.ts");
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
const count = { ...plan.checks[0], id:"units", title:"可见座位数", assert:"count", expected:"15", role:"regression" };
const obsolete = { ...raw, checks:[plan.checks[0], count, plan.checks.at(-1)] };
const previousPlan = { ...obsolete, digest:env.store.digest(JSON.stringify(obsolete)) };
assert.throws(() => env.planner.validatePlan(obsolete), /页面根节点/);
assert.equal(env.planner.validPlan(previousPlan), false);
const blocked = await env.qa.runChecks({ ...sample, plan:previousPlan });
assert.ok(blocked.length === obsolete.checks.length && blocked.every(c => c.status === "needs_review"));
assert.throws(() => env.planner.validatePlan({ ...raw, checks:[rule, { ...count, target:"@input:1" }] }), /最多只有一个/);
assert.throws(() => env.planner.validatePlan({ ...raw, checks:[{ ...count, role:"goal" }] }), /页面根节点/);
assert.ok(env.planner.validPlan(env.planner.validatePlan({ ...raw, checks:[rule, { ...count, target:"@row" }] })));
console.log("PASS 页面根节点和带序号的单个控件不能冒充元素集合，旧错误计划不可重放");
const invented = { ...count, assert:"contains", expected:"19287", title:"保留原渲染" };
const suspect = env.planner.validatePlan({ ...raw, checks:[rule, invented] });
const productRole = { ...raw, checks:[rule, { ...invented, role:"preserve" }] };
assert.throws(() => env.planner.validatePlan(productRole));
assert.equal(env.planner.verifySuggestion(productRole, feedback, false).digest, suspect.digest);
assert.throws(() => env.planner.verifySuggestion({ ...raw, checks:[rule,
  { ...invented, role:"preserve", required:false }] }, feedback, false));
const mismatch = [{ id:invented.id, status:"failed" }];
const disputed = env.planner.ungroundedPageChecks(suspect, mismatch, [feedback]);
assert.equal(disputed.length, 1);
assert.ok(env.planner.preservesBaseline(suspect, plan, disputed));
assert.ok(!env.planner.preservesBaseline(suspect, plan, []));
for (const change of [{ viewport:"mobile" }, { steps:[{ action:"wait", ms:500 }] },
  { checks:[{ ...rule, expected:"3x5" }] }]) {
  assert.ok(!env.planner.preservesBaseline(suspect, env.planner.validatePlan({ ...raw, ...change }), disputed));
}
assert.equal(env.planner.ungroundedPageChecks(suspect, mismatch, ["保留编号 19287"]).length, 0);
assert.equal(env.planner.ungroundedPageChecks(suspect, [{ id:invented.id, status:"passed" }], [feedback]).length, 0);
console.log("PASS 原稿不存在的推测文字可复核，用户明确值、已通过项、操作、视口与尺寸不能削弱");
const positional = (target, expected="width=500") => env.planner.validatePlan({ ...raw,
  checks:[rule,{...rule,id:"placement",assert:"layout",target,expected,title:"区域宽度"}] });
const oldLayout = positional("@ref:e123abcde");
const gaps = env.planner.layoutGaps(oldLayout,[{id:"placement",status:"needs_review"}]);
assert.equal(gaps.length,1);
assert.ok(env.planner.retargetsLayout(oldLayout,positional("@main"),gaps));
assert.ok(!env.planner.retargetsLayout(oldLayout,positional("@main","width=300"),gaps));
assert.ok(!env.planner.retargetsLayout(oldLayout,plan,gaps));
assert.ok(!env.planner.retargetsLayout(oldLayout,positional("@main"),[]));
console.log("PASS 无法定位时允许重新定位同一测量项，保留指标、操作和其余检查");
{
  const plan = env.planner.validatePlan({ ...raw, checks: [{ ...rule, title:"主区域尺寸", target:"@main",
    assert:"layout", expected:"width=432 centerX" }] });
  const delivery = async width => {
    const spec = {...sample.spec, web:{...sample.spec.web, css:"main{width:"+width+";margin:auto}"}};
    const files = env.web.webFiles(spec.web);
    return { spec, files, artifact:await env.web.buildWeb(files), prompt:"主区域宽度调至432px" };
  };
  const [original, clipped, responsive] = await Promise.all(["216px","432px","min(432px,100%)"].map(delivery));
  const frozen = {plan};
  const run = item => checkDelivery({...item, original:async()=>original},()=>false,frozen);
  const broken = await run(clipped);
  assert.equal(broken.outcome,"failed");
  assert.match(broken.message,/手机.*横向溢出/);
  const fixed = await run(responsive);
  assert.equal(fixed.outcome,"checked",fixed.message);
  assert.equal(frozen.plan.digest,plan.digest);
  console.log("PASS 桌面宽度达标但手机溢出时拒绝交付，响应式修复后同计划通过");
}
for (const expected of ["0x5", "3x5@-1x1", "3x5<script>", "1x1000000"]) {
  assert.throws(() => env.planner.validatePlan({ ...raw, checks:[{ ...rule, expected }] }));
}
const check = async artifact => (await env.qa.runChecks({ spec: sample.spec, plan, artifact }))[0];
const before = await check(sample.artifact);
assert.equal(before.status, "failed", before.actual);
const correct = { ...sample.spec.web, css: sample.spec.web.css + "\n.band { display:contents }" };
const after = await check(await env.web.buildWeb(env.web.webFiles(correct)));
assert.equal(after.status, "passed", after.actual);
assert.match(after.actual, /15 个可见单元格/);
const candidateChecks = [after, { id:"runtime_guard", status:"passed" }];
const jobEvidence = { plan, baseline:[before], attempts:[{ digest:"candidate", checks:candidateChecks }] };
assert.equal(candidateEvidence(jobEvidence)[0].result.actual, after.actual);
assert.equal(candidateEvidence({ ...jobEvidence, attempts:[{digest:"candidate", checks:[before,candidateChecks[1]]}] }), undefined);
assert.equal(candidateEvidence({ ...jobEvidence, attempts:[{digest:"candidate", checks:[after]}] }), undefined);
const gap = { outcome:"gap", requirement:"0表示空白", evidence:"String(value)", reason:"零值被显示为数字" };
const snippet = { "src/App.tsx":"<span>{String(value)}</span>" };
assert.deepEqual(coverageScope({ outcome:"covered" }, feedback), []);
assert.deepEqual(coverageScope({ outcome:"inspect", requirements:["0表示空白"] }, feedback), ["0表示空白"]);
assert.equal(coverageScope({ outcome:"inspect", requirements:["凭空附加要求"] }, feedback), undefined);
assert.equal(coverageScope({ outcome:"inspect", requirements:[] }, feedback), undefined);
assert.equal(groundedReview(gap, feedback, snippet).accept, false);
assert.equal(groundedReview(gap, feedback, {}), undefined);
assert.equal(groundedReview(gap, "只处理错位", snippet), undefined);
assert.equal(groundedReview({ accept:false, feedback:"推测布局失败" }, feedback, snippet), undefined);
console.log("PASS 只向独立复核提供本次候选实测，异议须同时引用用户原话和候选源码");
const incorrectSize = await check(await env.web.buildWeb(env.web.webFiles({ ...correct, css:correct.css.replace("500px", "450px") })));
assert.equal(incorrectSize.status, "failed");
const hidden = await check(await env.web.buildWeb(env.web.webFiles({ ...correct, css:correct.css + "\n.band:first-child span:first-child {visibility:hidden}" })));
assert.equal(hidden.status, "needs_review");
console.log("PASS Chromium 识别 15 个元素挤在一行，真实 3×5 网格通过");

const owner = sample.scope.owner;
if (!live) {
  await assert.rejects(env.planner.buildPlan(sample.saved, feedback, {
    plan:previousPlan, baseVersionId:sample.saved.draftVersionId, prompt:feedback, attempts:[],
  }), /模型/);
  process.env.ATOMS_DEBUG_MAX_REPAIRS = "1";
  process.env.ATOMS_DEBUG_MAX_CALLS = "1";
  const { job, ticket } = env.jobs.enqueue(sample.scope, command(env, sample), feedback, undefined, 1);
  for (let i=1; i<26; i++) env.jobs.checkpoint(ticket, job, "repair");
  assert.equal(job.modelCalls, 26);
  assert.ok(!("callLimit" in job));
  env.jobs.cancelJob(sample.scope, job.id);
  console.log("PASS 旧配置不再限次，超过 20 次照常记录，取消仍有效");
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
      assert.equal(intent.route, item === visual ? "change" : "repair");
      const cmd = command(env, item);
      const { job, ticket } = env.jobs.enqueue(item.scope, cmd, item.prompt, undefined, 1);
      await env.debug.runDebug(ticket, job, "repair");
      const saved = env.jobs.getJob(item.scope, job.id);
      console.log("RESULT",item.spec.web.kind,saved.status,"calls",saved.modelCalls,"attempts",saved.attempts.length,
        "reproduction",saved.diagnosis?.reproduction,"manual",!!saved.manualReview, saved.message, saved.attempts.map(a=>a.result));
      assert.equal(calls - start, saved.modelCalls);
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
