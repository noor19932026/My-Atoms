// 离线状态机测试。只使用独立 SQLite 与测试源码；--browser 额外运行原稿/修复版真实浏览器。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";

process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-debug-service-"));
Object.assign(process.env, { ATOMS_LLM_DISABLED: "1", ATOMS_CONCURRENCY: "1", ATOMS_DISABLE_DEBUG: "0",
  ATOMS_DEBUG_REPRODUCE_ONLY: "0", ATOMS_DEBUG_MAX_REPAIRS: "2", ATOMS_DEBUG_TIMEOUT_MS: "300000" });
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
      name += existsSync(new URL(name + ".ts", ctx.parentURL)) ? ".ts" : "/index.ts";
    return next(name, ctx);
  },
});
const [store, debug, { runDebug, assess, constrainDebugRevision }, { validatePlan }, { runChecks }, { startRun },
  { buildWeb, webFiles }, { generateApp }, { buildProject }] =
  await Promise.all(["store", "debug/store", "debug/service", "debug/plan", "qa/debug", "orchestrator", "web/build", "codegen", "builder"]
    .map(name => import("../src/lib/" + name + ".ts")));
hook.deregister();

const schema = { appName: "目录", tagline: "目录管理", accent: "#154edd", pages: [
  { id: "overview", title: "总览", kind: "dashboard" }, { id: "books", title: "图书", kind: "list", collection: "books" },
], collections: [
  { name: "books", label: "图书", fields: [
    { name: "title", label: "书名", type: "text", required: true },
    { name: "author", label: "作者", type: "text" },
    { name: "note", label: "备注", type: "text", required: true },
  ] },
] };
const optional = structuredClone(schema);
delete optional.collections[0].fields[2].required;
const request = "图书模块的备注误设为必填，无法保存。点击新增第一条图书，书名填入月桥，备注和作者都留空，点保存后列表和数据库应有月桥。只把备注改为选填，其他字段和标识不变。";
assert.deepEqual(constrainDebugRevision(schema, optional, request), optional);
assert.deepEqual(constrainDebugRevision(schema, optional, request.replace("点击新增第一条图书", "点按「添加图书」")), optional);
assert.throws(() => constrainDebugRevision(schema, optional, "点新增图书，给图书增加分类字段"), /安全范围/);
for (const change of [fields => fields.pop(), fields => fields[0].name = "renamed", fields => fields[0].type = "number"]) {
  const damaged = structuredClone(optional);
  change(damaged.collections[0].fields);
  assert.throws(() => constrainDebugRevision(schema, damaged, "点击删除，" + request), /安全范围/);
}
console.log("PASS 数据应用操作与结构需求分离，真实新增字段仍须命中，拒绝删除字段、替换标识或类型");

const secret = store.uid("") + store.uid("");
const owner = store.digest("atoms_author:" + secret), pid = "app-1", scope = { owner, pid };
const prompt = "点击推进后读数没有变化，期望变为 1，再点归零应为 0";
const spec = (step, reset = 0) => ({
  appName: "计数", accent: "#154edd", tagline: "操作读数", collections: [], pages: [],
  web: { kind: "tool", title: "计数", accent: "#154edd", summary: "操作读数", css: "output{display:block}",
    tsx: `export default function App(){
      const [n,set]=React.useState(0);
      return <div><output>{n}</output><button onClick={()=>set(n+${step})}>推进</button>
        <button onClick={()=>set(${reset})}>归零</button></div>;
    }` },
});
const plan = validatePlan({ goal: prompt, viewport: "desktop",
  steps: [{ action: "click", target: "推进" }, { action: "click", target: "归零" }],
  checks: ["1", "0"].map((expected, i) => ({ id: i ? "reset" : "increment", role: i ? "regression" : "goal",
    title: i ? "归零" : "读数递增", assert: "equals", target: "@output", after: i + 1, required: true, expected })) });
const current = () => store.ownedProject(owner, pid);
const now = Date.now();
const create = { id: "run-create", projectId: pid, status: "queued", mode: "create", phase: "queued",
  prompt, credits: 0, heartbeatAt: now, startedAt: now };
store.beginRun(create, { owner, project: { id: pid, slug: pid, spec: null, status: "draft", prompt, name: "计数",
  createdAt: now, updatedAt: now } });
for (const stage of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(create.id, stage, stage);
const files = webFiles(spec(0).web);
store.commitVersion(create, "基准版本", spec(0), files, await buildWeb(files));
const baseVersionId = current().draftVersionId;
const published = store.publish(pid, baseVersionId, null);
const balance = store.getBalance(owner);
const db = new DatabaseSync(join(process.env.ATOMS_DATA_DIR, "platform.sqlite"));
const command = () => ({ requestId: store.uid("req_"), prompt, baseVersionId, mode: "repair" });
if (process.argv.includes("--http")) {
  const { checkApi } = await import("./test-debug-service-http.mjs");
  await checkApi({ secret, pid, command, scope, debug, runDebug, plan, runChecks });
}
function assertUnchanged() {
  assert.equal(current().draftVersionId, baseVersionId);
  assert.equal(current().deploymentId, published.deploymentId);
  assert.equal(store.listVersions(pid).length, 1);
  assert.equal(store.getBalance(owner), balance);
  assert.equal(store.pendingReview(pid), null);
}
function begin(cmd = command()) {
  return debug.enqueue(scope, cmd, cmd.prompt);
}
function results(goal = "failed", regression = "passed") {
  return plan.checks.map((rule, i) => ({ id: rule.id, status: i === 0 ? goal : i === 1 ? regression : "passed",
    expected: rule.expected ?? "无异常", actual: "可观测读数", detail: "无敏感信息" }));
}
async function run(candidates, outcomes, mode = "repair") {
  const { job, ticket } = begin({ ...command(), mode });
  let calls = 0;
  const check = outcomes ? async ({ plan: locked }) => {
    assert.equal(locked.digest, plan.digest);
    return outcomes.shift();
  } : runChecks;
  await runDebug(ticket, job, mode, undefined, {
    plan: async () => plan, check, revise: async (_p, instruction) => {
      if (calls) assert.match(instruction, /上次尝试/);
      const candidate = candidates[calls++];
      assert.ok(candidate, "超出预期修复次数");
      return candidate;
    },
  });
  const saved = debug.getJob(scope, job.id);
  assert.equal(calls, saved.attempts.length);
  assert.equal(db.prepare("SELECT calls FROM debug_jobs WHERE id=?").get(job.id).calls, calls + 1);
  return saved;
}

const cmd = command(), first = begin(cmd);
assert.equal(begin(cmd).job.id, first.job.id);
assert.equal(begin(cmd).ticket, undefined);
assert.throws(() => begin({ ...cmd, prompt: "不同" }), /请求号/);
assert.throws(() => begin(), /另一项/);
assert.equal(debug.getJob({ owner: "other", pid }, first.job.id), null);
assert.equal(debug.getJob({ owner, pid: "other" }, first.job.id), null);
assert.throws(() => debug.enqueue({ owner: "other", pid }, cmd, prompt), /项目不存在/);
assert.equal(store.beginWebPreparation(pid, baseVersionId), null);
assert.equal(debug.cancelJob(scope, first.job.id).status, "cancelled");
assert.equal(debug.cancelJob(scope, first.job.id).status, "cancelled");
assert.throws(() => debug.checkpoint(first.ticket, first.job), /变化/);
const timed = begin();
db.prepare("UPDATE web_preparations SET expires=0 WHERE id=?").run(timed.ticket.preparation);
assert.equal(debug.getJob(scope, timed.job.id).status, "timed_out");
assert.throws(() => debug.checkpoint(timed.ticket), /变化/);
assertUnchanged();
console.log("PASS 幂等、冲突、跨用户和跨项目隔离、取消、租约过期与迟到保护");

const movement = validatePlan({ goal: "启动后运动，暂停后停止", viewport: "desktop",
  steps: [{ action: "click", target: "启动" }, { action: "observe", target: "@canvas", as: "started" },
    { action: "click", target: "暂停" }],
  checks: [
    { id: "move", title: "移动", after: 1, role: "goal", required: true, assert: "motion", target: "@canvas" },
    { id: "stop", title: "停止", after: 3, role: "goal", required: true, assert: "stable", target: "@canvas", from: "started" },
  ] });
const blocked = [{ id: "move", status: "failed" },
  { id: "stop", status: "needs_review", detail: "停止前尚未证实目标在移动" },
  { id: "runtime_guard", status: "passed" }];
assert.equal(assess(movement, blocked, true), "failed");
assert.equal(assess(movement, blocked, false), "unknown");
blocked[1].detail = "第 3 步 · 停止前尚未证实目标在移动";
assert.equal(assess(movement, blocked, true), "failed");
assert.equal(assess(movement, blocked, false), "unknown");
assert.equal(assess(movement, [blocked[0], { ...blocked[1], detail: "第 1 步 · 停止前尚未证实目标在移动" }], true), "unknown");
assert.equal(assess(movement, [blocked[0], { ...blocked[1], detail: "无法唯一定位" }], true), "unknown");
assert.equal(assess(movement, [{ ...blocked[0], status: "passed" }, blocked[1]], true), "unknown");
assert.equal(assess(movement, [blocked[0]], true), "unknown");
console.log("PASS 仅基准允许同目标前置失败导致的暂停未验证，候选及其他未知项全部阻断");

for (const [candidates, outcomes, expected] of [
  [[], [results("passed")], "not_reproduced"],
  [[], [results("skipped")], "needs_review"],
  [[], [[]], "needs_review"],
  [[spec(0)], [results()], "failed"],
  [[spec(2), spec(2)], [results(), results()], "failed"],
  [[spec(2), spec(3)], [results(), results(), results()], "failed"],
  [[spec(1)], [results(), results("passed", "skipped")], "needs_review"],
  [[spec(1)], [results(), results("passed").slice(0, 1)], "needs_review"],
  [[spec(1)], [results(), [...results("passed"), results("passed")[0]]], "needs_review"],
  [[spec(1,2),spec(1,3)], [results(), results("passed","failed"), results("passed","failed")], "failed"],
]) {
  const saved = await run(candidates, outcomes);
  assert.equal(saved.status, expected, JSON.stringify(saved));
  assertUnchanged();
}
assert.equal((await run([], [results()], "reproduce")).status, "needs_review");
assertUnchanged();
console.log("PASS 只复现、未复现、无差异、重复补丁、连续失败、回归失败、必检缺失均不生成提案或扣构建积分");

{
  const { job, ticket } = begin();
  const suspect = validatePlan({goal:prompt, viewport:plan.viewport, steps:plan.steps,
    checks:[plan.checks[0], {...plan.checks[1], target:"@page", assert:"contains", expected:"未要求的提示"}]});
  let revisions = 0;
  await runDebug(ticket,job,"repair",undefined,{
    plan:async () => suspect,
    check:async () => results(revisions ? "passed" : "failed", "failed"),
    revise:async () => spec(1,++revisions),
  });
  const saved = debug.getJob(scope,job.id);
  assert.equal(revisions,2);
  assert.equal(saved.status,"needs_review");
  assert.match(saved.message,/缺少可靠依据/);
  assertUnchanged();
  console.log("PASS 重复失败复核原稿不存在的推测条件，不签发通过或归咎应用");
}

// 同一候选在错误的计数计划下曾被拒绝。新计划必须重新执行，不能沿用旧结论或直接签发通过。
{
  const { job, ticket } = begin();
  const { digest, ...prior } = plan;
  prior.checks = [...prior.checks, { id:"old", title:"列表项数", target:"@page", assert:"count",
    expected:"3", required:true, role:"regression", after:1 }];
  const previous = { ...job, id:"earlier", status:"failed", plan:{ ...prior, digest:store.digest(JSON.stringify(prior)) },
    attempts:[{ round:1, cause:"旧计数", change:"修改读数", result:"旧计划误判", checks:[],
      digest:store.digest(JSON.stringify(webFiles(spec(1).web))) }] };
  let reads = 0;
  await runDebug(ticket, job, "repair", previous, {
    plan:async (_project, _prompt, memory) => {
      assert.equal(memory.prompt, previous.prompt);
      assert.equal(memory.plan, undefined);
      assert.equal(memory.attempts.length, 0);
      return plan;
    },
    check:async () => results(++reads === 1 ? "failed" : "passed"),
    revise:async (_project, instruction) => {
      assert.doesNotMatch(instruction, /旧计划误判/);
      return spec(1);
    },
  });
  const saved = debug.getJob(scope, job.id);
  assert.equal(reads, 2);
  assert.equal(saved.status, "pending_confirmation");
  assert.equal(saved.plan.digest, digest);
  assert.equal(previous.attempts.length, 1);
  debug.cancelJob(scope, job.id);
  assertUnchanged();
  console.log("PASS 旧验收计划失效后重新复现和检查相同候选，历史记录和原稿不变");
}

const two = await run([spec(2),spec(1)], [results(),results(),results("passed")]);
assert.equal(two.status, "pending_confirmation", JSON.stringify(two));
assert.equal(two.attempts.length, 2);
assert.equal(current().draftVersionId, baseVersionId);
assert.throws(() => begin(), /待处理/);
assert.equal(debug.cancelJob(scope, two.id).status, "cancelled");
assertUnchanged();
const bad = await run([spec(1)], [results(),results("passed")]);
const selected = store.proposalEntry(pid, bad.proposalId).candidate;
db.prepare("UPDATE debug_jobs SET body=json_set(body,'$.plan.goal','已篡改') WHERE id=?").run(bad.id);
await assert.rejects(startRun(current(), prompt, "iterate", { candidate: selected }), store.StaleReview);
store.cancelReview(pid, bad.proposalId);
assertUnchanged();
console.log("PASS 二轮成功、取消提案、证据被修改后拒绝确认");

const twoGoals = validatePlan({ goal:"推进可用且归零可用", viewport:"desktop", steps:plan.steps,
  checks:plan.checks.map(c=>c.id==="reset"?{...c,role:"goal"}:c) });
for (const regression of [false,true]) {
  const { job, ticket } = begin();
  const first = spec(1,2);
  const baseline = regression ? results("failed","passed") : results("failed","failed");
  const answers = [baseline,results("passed","failed"),results("passed","passed")];
  let round = 0;
  await runDebug(ticket,job,"repair",undefined,{
    plan:async()=>twoGoals,check:async()=>answers.shift(),
    revise:async(_project,instruction,_feedback,_signal,working)=>{
      if (++round===1) { assert.equal(working,undefined); return first; }
      assert.equal(working,regression?undefined:first);
      assert.match(instruction,regression?/以原稿编辑/:/部分复测有进展/);
      assert.equal(current().draftVersionId,baseVersionId);
      return spec(1);
    },
  });
  const result = debug.getJob(scope,job.id);
  assert.equal(round,2);
  assert.equal(result.status,"pending_confirmation");
  assert.equal(result.plan.digest,twoGoals.digest);
  debug.cancelJob(scope,job.id);
  assertUnchanged();
}
console.log("PASS 只继承取得部分实测进展且无新增回归的候选，最终仍对照冻结原稿");

const fixed = await run([spec(1)], process.argv.includes("--browser") ? null : [results(), results("passed")]);
assert.equal(fixed.status, "pending_confirmation", JSON.stringify(fixed));
const candidate = store.proposalEntry(pid, fixed.proposalId).candidate;
const [a,b] = await Promise.all([1,2].map(() => startRun(current(), prompt, "iterate", { candidate })));
assert.equal(a.id,b.id);
for (let i = 0; i < 250 && !store.getRun(a.id).finishedAt; i++) await wait(20);
assert.equal(store.getRun(a.id).status, "ready", JSON.stringify(store.getRun(a.id)));
const applied = debug.getJob(scope, fixed.id);
assert.equal(applied.status, "applied");
assert.equal(current().draftVersionId, applied.versionId);
assert.equal(current().publishedVersionId, baseVersionId);
assert.equal(store.listVersions(pid).length, 2);
assert.equal(debug.previousIssues(scope, current()).find(t => t.id === fixed.id)?.issueId, fixed.issueId);
assert.throws(() => begin(), /草稿/);
assert.equal(db.prepare("SELECT count(*) AS n FROM web_preparations").get().n, 0);
db.close();
console.log("PASS 单轮通过、重复确认只保存一个版本、线上未变、切版后失效" +
  (process.argv.includes("--browser") ? "，已用真实浏览器验证原稿失败与修复版通过" : ""));

if (process.argv.includes("--browser")) {
  const target = { owner, pid: "data-1" };
  const data = { id: target.pid, slug: target.pid, spec: null, status: "draft", prompt: request, name: "目录",
    createdAt: Date.now(), updatedAt: Date.now() };
  const initial = { ...create, id: "run-data", projectId: data.id, prompt: request, startedAt: Date.now(), heartbeatAt: Date.now() };
  store.beginRun(initial, { owner, project: data });
  for (const stage of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(initial.id, stage, stage);
  const src = generateApp(schema);
  store.commitVersion(initial, "初版", schema, src, await buildProject(src));
  const baseline = store.ownedProject(owner, data.id);
  const requestData = { ...command(), prompt: request, baseVersionId: baseline.draftVersionId };
  const validated = validatePlan({ goal: "非必填字段留空仍能保存", viewport: "desktop",
    steps: [{ action: "click", target: "新增第一条图书" }, { action: "fill", target: "书名", value: "月桥" },
      { action: "click", target: "保存" }, { action: "wait", ms: 350 }],
    checks: [{ id: "saved", title: "临时库与列表都可查", assert: "persisted", target: "@row", after: 4,
      expected: "月桥", role: "goal", required: true }] });
  const { job, ticket } = debug.enqueue(target, requestData, request);
  await runDebug(ticket, job, "repair", undefined, { plan: async () => validated, check: runChecks,
    revise: async () => constrainDebugRevision(schema, optional, request) });
  const result = debug.getJob(target, job.id);
  assert.equal(result.status, "pending_confirmation", JSON.stringify(result));
  assert.equal(result.baseline[0].status, "failed");
  assert.equal(store.listVersions(data.id).length, 1);
  const chosen = store.proposalEntry(data.id, result.proposalId).candidate;
  const run = await startRun(baseline, request, "iterate", { candidate: chosen });
  for (let i = 0; i < 250 && !store.getRun(run.id).finishedAt; i++) await wait(20);
  assert.equal(store.getRun(run.id).status, "ready", JSON.stringify(store.getRun(run.id)));
  assert.equal(debug.getJob(target, job.id).status, "applied");
  assert.equal(store.listVersions(data.id).length, 2);
  console.log("PASS 数据应用真实浏览器复现、临时库双重读回、候选复验及确认后提交一次");
}
