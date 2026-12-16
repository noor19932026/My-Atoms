// Isolated, offline. --browser uses one actual failing check to prepare the B07 report.
import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import { registerHooks } from "node:module";
import { command, isolated, seed } from "./test-p04-fixtures.mjs";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_SHARED_DEMO = "0";
process.env.ATOMS_DISABLE_DIAGNOSTICS = "0";
const env = await isolated();
const { store, jobs } = env;
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
  return next(name, ctx);
} });
const [{ readShortContext }, { readOnlyTools, executeReadOnlyTool }, { toolResult, tool },
  { baselineDiagnosis }] = await Promise.all(["agents/sources", "agents/tools", "agents/contracts", "debug/diagnosis"]
  .map(file => import("../src/lib/" + file + ".ts")));
hooks.deregister();

const a = await seed(env, "site");
const b = await seed(env, "data");
const { scope, saved } = a;
const base = saved.draftVersionId;
const query = (capability, ref, active = scope, version = base, extra = {}) => {
  const call = { capability, ref, callId: store.uid("q_"), decisionId: "d1", requestId: "r1",
    taskId: "t1", revision: 1, deadlineAt: Date.now() + 3000, purpose: "核实上次任务", ...extra };
  // The QA runner launches Python via spawn. A read tool may never start it.
  const original = ChildProcess.prototype.spawn;
  let result;
  try {
    ChildProcess.prototype.spawn = () => assert.fail("只读取证不应启动任何子进程");
    result = toolResult.parse(executeReadOnlyTool(active, version, call));
  } finally {
    ChildProcess.prototype.spawn = original;
  }
  assert.equal(result.scope.base, version);
  assert.equal(result.ref, ref);
  assert.equal(result.capability, capability);
  return result;
};
const display = result => {
  assert.equal(result.outcome, "ok");
  assert.ok(result.facts.length);
  return result.facts.map(f => f.summary).join("\n");
};
const writes = () => store.readTransaction(sql => sql.prepare("SELECT total_changes() AS n").get().n);
assert.deepEqual(readOnlyTools.map(item => tool.parse(item).id).sort(), ["build.location", "task.result", "version.summary"]);
assert.ok(readOnlyTools.every(item => item.effect === "read" && item.resource === "local"));
assert.equal(query("web.edit", base).code, "unsupported");
assert.equal(query("version.summary", base, scope, base, { argsRef: "extra" }).code, "unsupported");
assert.equal(query("task.result", a.run.id, scope, base, { deadlineAt: 1 }).code, "timeout");
assert.throws(() => query("version.summary", base, scope, base, { script: "forbidden" }));
assert.match(display(query("version.summary", base)), /V1.*尚未发布/);
assert.match(display(query("task.result", a.run.id)), /构建已通过/);
console.log("PASS 三个本地只读能力、超时与输入白名单");

const plan = env.planner.validatePlan({ goal: "查看开放提示", viewport: "desktop",
  steps: [{ action: "click", target: "开放时间" }], checks: [{ id: "open", title: "出现开放提示", target: "@page",
    assert: "contains", expected: "周末开放", required: true, role: "goal", after: 1 }] });
const browser = process.argv.includes("--browser");
const baseline = browser ? await env.qa.runChecks({ ...a, plan }) :
  [{ id: "open", status: "failed", actual: "可见内容不匹配", expected: "可见内容", detail: "检查记录" }];
assert.equal(baseline.find(c => c.id === "open").status, "failed");
const { ticket, job } = jobs.enqueue(scope, command(env, a, "reproduce"), a.prompt);
jobs.checkpoint(ticket, { ...job, plan, baseline, diagnosis: baselineDiagnosis(a.prompt, [], "reproduced", plan, baseline),
  status: "needs_review", message: "已复现目标故障。仅复现模式未修改草稿。", finishedAt: Date.now() });
const before = writes();
const brief = readShortContext(scope, base);
assert.deepEqual(brief.lastTask, { ref: job.id, base, state: "blocked" });
assert.equal(brief.recent.at(-1).text, a.prompt);
assert.doesNotMatch(JSON.stringify(brief), /出现开放提示|可见内容不匹配|复现模式|useState|tsx|css|diagnosis|baseline/);
const observed = query("task.result", job.id);
assert.match(display(observed), /出现开放提示.*未通过.*可见内容不匹配[\s\S]*仍是 V1/);
assert.deepEqual(query("task.result", job.id), observed);
assert.equal(query("build.location", job.id).code, "missing");
assert.equal(writes(), before);
console.log("PASS B07 先读任务指针后查具体失败项、草稿状态和稳定证据编号" + (browser ? "（实测浏览器前置）" : "（受控输入）"));

const foreign = { ...scope, owner: b.scope.owner };
assert.deepEqual(readShortContext(foreign, base), { recent: [] });
assert.deepEqual(readShortContext(scope, base, b.run.id), { recent: [] });
assert.deepEqual(readShortContext(scope, b.saved.draftVersionId), { recent: [] });
for (const { id } of readOnlyTools) assert.equal(query(id, id === "version.summary" ? base : job.id, foreign).code, "denied");
assert.equal(query("task.result", b.run.id).code, "missing");
assert.equal(query("task.result", "missing").code, "missing");
assert.equal(query("task.result", job.id, scope, b.saved.draftVersionId).code, "stale");
assert.equal(query("version.summary", b.saved.draftVersionId).code, "stale");
assert.equal(writes(), before);
console.log("PASS 无记录、跨作者、跨项目与错误版本均拒绝，不自动换成最近任务");

const note = { id: "note", kind: "answer", ts: Date.now(), prompt: "保留原稿", text: "已记录", baseVersionId: base };
for (let i = 0; i < 6; i++) store.saveExchange(scope.pid, { ...note, id: "note_" + i, prompt: "第" + i + "条" });
store.saveExchange(scope.pid, { ...note, text: "详情 token=private_sentinel" });
store.saveExchange(scope.pid, { ...note, text: "另一个版本", baseVersionId: b.saved.draftVersionId });
store.saveExchange(scope.pid, { ...note, text: "未经核实", memoryEligible: false });
const recent = readShortContext(scope, base).recent;
assert.ok(recent.length <= 7 && recent.some(item => item.text.includes("第5条")));
assert.doesNotMatch(JSON.stringify(recent), /另一个版本|未经核实|private_sentinel|第0条/);
console.log("PASS 近期消息限量、同草稿过滤及凭据脱敏");

const retry = jobs.enqueue(scope, command(env, a), a.prompt);
jobs.checkpoint(retry.ticket, { ...retry.job, plan, baseline, status: "failed", message: "操作未完成。",
  attempts: [{ round: 1, diff: ["private_diff"], checks: [
    { id: "open", status: "needs_review", actual: "未能测量", expected: "可见内容" }] }], finishedAt: Date.now() });
const attempt = query("task.result", retry.job.id);
assert.equal(attempt.scope.attempt, 1);
assert.match(display(attempt), /第 1 轮复测.*未能核实/);
assert.doesNotMatch(JSON.stringify(attempt), /private_diff|可见内容不匹配/);
assert.equal(readShortContext(scope, base, job.id).lastTask.ref, job.id);
console.log("PASS 复测只取末次检查，未验证项保留，明确引用不漂移");

const proposal = store.saveReview(scope.pid, { prompt: "调整标题", baseVersionId: base, spec: a.spec,
  changes: [], unchanged: [], model: "test", source: "llm", ruleRevision: 0 });
assert.match(display(query("task.result", proposal.id)), /等待确认.*\n.*没有保存新版本/);
assert.equal(store.pendingReview(scope.pid)?.id, proposal.id);
store.cancelReview(scope.pid, proposal.id);
assert.match(display(query("task.result", proposal.id)), /已取消/);
console.log("PASS 待确认、已取消与已保存分开，无候选写入");

const run = { ...a.run, id: store.uid("run_"), mode: "iterate", prompt: "修改开放提示", baseVersionId: base,
  startedAt: Date.now(), heartbeatAt: Date.now(), status: "queued", phase: "queued", credits: 0, ruleRevision: 0 };
store.beginRun(run);
for (const s of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(run.id, s, s);
const diagnostic = env.diagnosis.buildFinding(run, new env.builder.BuildError([
  { file: "src/styles.css", line: 7, column: 1, text: "private_source", message: "raw_failure" }]));
assert.equal(store.stopRun(run.id, "failed", "raw_failure", diagnostic), true);
const savedWrites = writes();
const afterRun = readShortContext(scope, base);
assert.equal(afterRun.lastTask.ref, run.id);
assert.doesNotMatch(JSON.stringify(afterRun), /styles.css|编译器报告|private_source|raw_failure/);
const failed = query("task.result", run.id);
assert.match(display(failed), /编译未通过/);
assert.deepEqual(failed.more, ["build.location"]);
const position = query("build.location", run.id);
assert.match(display(position), /src\/styles.css 第 7 行，第 2 列/);
assert.doesNotMatch(JSON.stringify([failed, position]), /raw_failure|private_source/);
process.env.ATOMS_DISABLE_DIAGNOSTICS = "1";
assert.equal(query("build.location", run.id).code, "missing");
assert.match(display(query("task.result", run.id)), /缺少可以核实/);
assert.equal(writes(), savedWrites);
assert.equal(store.listVersions(scope.pid).length, 1);
assert.equal(store.pendingReview(scope.pid), null);
console.log("PASS 构建错误使用已有记录，位置按需查询、禁用诊断后不泄露，查询零写入、零浏览器启动");

process.env.ATOMS_DISABLE_DIAGNOSTICS = "0";
const next = { ...run, id: store.uid("run_"), startedAt: Date.now(), heartbeatAt: Date.now() };
store.beginRun(next);
for (const s of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(next.id, s, s);
store.commitVersion(next, "新版本", a.spec, store.getVersion(scope.pid, base).files, a.artifact);
const updated = store.ownedProject(scope.owner, scope.pid).draftVersionId;
assert.notEqual(updated, base);
assert.equal(query("task.result", run.id).code, "stale");
assert.equal(query("task.result", run.id, scope, updated).code, "missing");
assert.equal(query("task.result", job.id, scope, updated).code, "missing");
assert.equal(query("build.location", run.id, scope, updated).code, "missing");
assert.deepEqual(readShortContext(scope, updated, run.id), { recent: [] });
assert.equal(readShortContext(scope, updated).lastTask.ref, next.id);
assert.match(display(query("version.summary", updated, scope, updated)), /V2/);
store.debugTransaction(sql => sql.prepare("UPDATE projects SET body='{' WHERE id=?").run(scope.pid));
assert.deepEqual(readShortContext(scope, updated), { recent: [] });
assert.equal(query("task.result", next.id, scope, updated).outcome, "unavailable");
console.log("PASS 草稿切换后拒绝旧版本证据，损坏记录不回退到其他版本");
