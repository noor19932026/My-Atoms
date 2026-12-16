// D08/D10/D11. Isolated storage, cancellation and real browser contention. No external model.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { registerHooks } from "node:module";
import { basename, dirname } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { command, isolated, seed } from "./test-p04-fixtures.mjs";

Object.assign(process.env, { ATOMS_LLM_DISABLED: "1", ATOMS_SHARED_DEMO: "0", ATOMS_AGENT_READONLY: "1",
  ATOMS_CONCURRENCY: "2", ATOMS_BROWSER_CONCURRENCY: "1" });
const child = process.argv[2] === "--resume";
if (child) {
  assert.equal(dirname(process.env.ATOMS_DATA_DIR), tmpdir());
  assert.match(basename(process.env.ATOMS_DATA_DIR), /^atoms-p04-[\w-]+$/);
}
const env = child ? null : await isolated();
const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
  return next(name, ctx);
}});
const [activity, slots] = await Promise.all([import("../src/lib/agents/activity.ts"), import("../src/lib/qa/browser.ts")]);
hook.deregister();
if (child) {
  const scope = JSON.parse(process.argv[3]);
  const latest = activity.readActivity(scope);
  assert.equal(latest.status, "checking");
  assert.equal(latest.requestId, "first");
  assert.equal(latest.revision, 1);
  assert.equal(slots.browserUsage().active, 1);
  assert.equal(await slots.acquireBrowser(100), null);
  activity.resolveActivity(scope, "second-question", "resume");
  process.exit(0);
}

const { store, jobs } = env;
const site = await seed(env, "site"), tool = await seed(env, "tool"), data = await seed(env, "data");
const { scope, saved } = site;
const { owner, pid } = scope;
const base = saved.draftVersionId;
function begin(id, revision = 1) {
  const lease = store.beginWebPreparation(pid, base);
  assert.ok(lease);
  const task = activity.beginActivity(scope, id, base, "调整展示区域", revision, lease);
  const signal = activity.signalForActivity(scope, id);
  assert.equal(task.status, "running");
  return { lease, signal };
}
const current = () => activity.readActivity(scope);
const count = table => store.readTransaction(db => db.prepare("SELECT count(*) n FROM " + table).get().n);
const obsolete = lease => {
  assert.equal(store.renewPreparation(pid, lease), false);
  assert.ok(store.reserveRequest(owner, true, lease));
  store.recordPreparationResult(pid, owner, base, lease, "save");
  assert.equal(count("agent_preparation_results"), 0);
};
const changed = { ...site.spec, web: { ...site.spec.web, css: "main{color:navy}" } };
const files = env.web.webFiles(changed.web);
const artifact = await env.web.buildWeb(files);
const review = await env.orchestrator.reviewCandidate(saved, changed, 0);
const save = lease => store.saveReview(pid, { ...review, prompt: "调整展示区域", baseVersionId: base, source: "llm",
  spec: changed, model: "offline-fixture", verification: { outcome: "partial", digest: artifact.hash, message: "仅检查构建" } },
  undefined, lease, undefined, { owner, files, artifact });
const first = begin("first");
assert.equal(activity.readActivity({ ...scope, owner: tool.scope.owner }), null);
assert.throws(() => activity.pauseActivity(scope, "first", 2, "cross"), store.StaleReview);
activity.pauseActivity(scope, "first", 1, "question");
activity.pauseActivity(scope, "first", 1, "second-question");
assert.throws(() => save(first.lease), store.ActivityPaused);
assert.throws(() => store.savePreparedExchange(pid, {}, first.lease), store.ActivityPaused);
let commits = 0;
const waiting = activity.commitWhenReady(first.lease, () => { commits++; return save(first.lease); });
store.saveExchange(pid, { id: "answer", kind: "answer", prompt: "在做什么", text: "正在处理", ts: Date.now() });
activity.resolveActivity(scope, "question", "resume");
await sleep(160);
assert.equal(commits, 0);
assert.equal(current().status, "checking");
const busy = await slots.acquireBrowser(10_000);
try {
  const controller = new AbortController();
  const queued = slots.acquireBrowser(1000, controller.signal);
  controller.abort();
  assert.equal(await queued, null);
  const unavailable = await env.qa.inspectPreview({ spec: site.spec, artifact: site.artifact, timeoutMs: 100 });
  assert.equal(unavailable.status, "unavailable");
  assert.match(unavailable.summary, /浏览器繁忙/);
  const worker = spawn(process.execPath, [process.argv[1], "--resume", JSON.stringify(scope)],
    { env: process.env, stdio: ["ignore", "ignore", "inherit"], windowsHide: true });
  assert.equal((await once(worker, "exit"))[0], 0);
} finally { busy.release(); }
const proposal = await waiting;
assert.equal(commits, 1);
assert.equal(current().status, "completed");
assert.equal(store.pendingReview(pid).id, proposal.id);
activity.finishActivity(scope, "first", true);
store.finishWebPreparation(first.lease);
store.cancelReview(pid, proposal.id);
console.log("PASS 两条插问暂停同一候选，独立进程恢复快照并放行一次提交，浏览器租约跨进程生效");

const previous = begin("previous");
activity.pauseActivity(scope, "previous", 1, "correct");
const late = assert.rejects(activity.commitWhenReady(previous.lease, () => save(previous.lease)), store.StaleReview);
activity.resolveActivity(scope, "correct", "supersede");
assert.ok(previous.signal.aborted);
assert.equal(current().status, "superseded");
const unrelated = store.beginWebPreparation(pid, base);
assert.throws(() => activity.beginActivity(scope, "wrong", base, "无关目标", 2, unrelated), store.StaleReview);
assert.throws(() => activity.beginActivity(scope, "correct", base, "跳过修订", 3, unrelated), store.StaleReview);
store.finishWebPreparation(unrelated);
const revised = begin("correct", 2);
assert.throws(() => activity.cancelActivity(scope, "previous", 1), store.StaleReview);
assert.throws(() => activity.cancelActivity(scope, "correct", 1), store.StaleReview);
assert.throws(() => activity.cancelActivity({ ...scope, owner: tool.scope.owner }, "correct", 2), store.StaleReview);
await late;
activity.finishActivity(scope, "previous", false);
assert.equal(current().revision, 2);
assert.equal(current().status, "running");
obsolete(previous.lease);
assert.equal(activity.cancelActivity(scope, "correct", 2).status, "cancelled");
assert.ok(revised.signal.aborted);
assert.equal(activity.cancelActivity(scope, "correct", 2).status, "cancelled");
assert.throws(() => save(revised.lease), store.StaleReview);
assert.throws(() => store.savePreparedExchange(pid, {}, revised.lease), store.StaleReview);
obsolete(revised.lease);
const withdrawn = begin("withdrawn");
activity.pauseActivity(scope, "withdrawn", 1, "withdraw");
activity.resolveActivity(scope, "withdraw", "cancel");
assert.equal(current().status, "cancelled");
obsolete(withdrawn.lease);
console.log("PASS 更正、撤回、停止与迟到回写，旧修订不影响新任务，不留下错误的失败索引");

for (const reason of ["hold", "lease", "base"]) {
  const { lease } = begin(reason);
  if (reason === "hold") activity.pauseActivity(scope, reason, 1, "last");
  store.agentTransaction(db => {
    if (reason === "hold") db.prepare("UPDATE activity_inputs SET expires=0 WHERE preparation=?").run(lease);
    if (reason === "lease") db.prepare("UPDATE web_preparations SET expires=0 WHERE id=?").run(lease);
    if (reason === "base") db.prepare("UPDATE workspace_activities SET base='expired' WHERE preparation=?").run(lease);
  });
  assert.equal(current().status, reason === "base" ? "superseded" : "interrupted");
  obsolete(lease);
}
assert.equal(store.pendingReview(pid), null);
assert.equal(store.ownedProject(owner, pid).draftVersionId, base);
assert.equal(count("web_preparations"), 0);
assert.equal(count("agent_preparation_results"), 0);
console.log("PASS 判断中断、租约失效和基准过期均禁止旧候选写入，保留草稿与原有历史");

const enqueue = sample => jobs.enqueue(sample.scope, command(env, sample, "reproduce"), sample.prompt);
const full = e => e.status === 409;
process.env.ATOMS_CONCURRENCY = "1";
const only = enqueue(site);
assert.throws(() => enqueue(tool), full);
assert.equal(jobs.cancelJob(site.scope, only.job.id).status, "cancelled");
assert.throws(() => jobs.checkpoint(only.ticket), full);
process.env.ATOMS_CONCURRENCY = "2";
const left = enqueue(site), right = enqueue(tool);
assert.equal(jobs.getJob(tool.scope, left.job.id), null);
assert.equal(jobs.cancelJob(site.scope, right.job.id), null);
assert.throws(() => enqueue(data), full);
assert.throws(() => enqueue(site), full);
assert.equal(count("web_preparations"), 2);
assert.equal(jobs.debugBrowserBusy(), false);
jobs.cancelJob(tool.scope, right.job.id);
const third = enqueue(data);
jobs.cancelJob(site.scope, left.job.id);
jobs.cancelJob(data.scope, third.job.id);
assert.equal(count("web_preparations"), 0);
console.log("PASS 开发并发 1 或 2、同项目互斥、第三项繁忙、跨作者不可读取或取消、释放后重试");

const runner = { id: store.uid("run_"), projectId: pid, mode: "restore", baseVersionId: base, prompt: "恢复",
  phase: "queued", status: "queued", startedAt: Date.now(), heartbeatAt: Date.now(), credits: 0 };
store.beginRun(runner);
store.progress(runner.id, "verifying", "restore");
assert.ok(store.stopRun(runner.id, "cancelled"));
assert.throws(() => store.commitVersion(runner, "过期恢复", site.spec, store.getVersion(pid, base).files,
  site.artifact, base), /任务已停止/);
assert.equal(store.listVersions(pid).length, 1);
assert.equal(count("requests"), 0);
console.log("PASS 显式停止运行撤销写入，迟到恢复事务不能创建版本");

if (process.argv.includes("--browser")) {
  const plan = env.planner.validatePlan({ goal: "检查开放时间", viewport: "desktop",
    steps: [{ action: "click", target: "开放时间" }, { action: "wait", ms: 400 }],
    checks: [{ id: "notice", role: "goal", required: true, title: "显示周末开放", after: 2,
      target: "@page", assert: "contains", expected: "周末开放" }] });
  const secondPlan = env.planner.validatePlan({ goal: "检查换算", viewport: "desktop",
    steps: [{ action: "fill", target: "长度", value: "3" }, { action: "click", target: "换算" }, { action: "wait", ms: 400 }],
    checks: [{ id: "output", title: "结果", role: "goal", required: true, after: 3,
      target: "@output", assert: "equals", expected: "300" }] });
  for (const maximum of [1, 2]) {
    process.env.ATOMS_BROWSER_CONCURRENCY = String(maximum);
    let peak = 0, overlapping = 0;
    const sample = setInterval(() => {
      const n = slots.browserUsage().active;
      peak = Math.max(peak, n);
      if (n === 2) overlapping++;
    }, 20);
    const running = [[site, enqueue(site), plan], [tool, enqueue(tool), secondPlan]];
    const start = performance.now();
    try {
      await Promise.all(running.map(([item, { job, ticket }, fixed]) =>
        env.debug.runDebug(ticket, job, "reproduce", undefined, { plan: async () => fixed, check: env.qa.runChecks })));
    } finally { clearInterval(sample); }
    const reports = running.map(([item, { job }]) => jobs.getJob(item.scope, job.id));
    const concurrentMs = Math.min(...reports.map(r => r.finishedAt)) - Math.max(...reports.map(r => r.startedAt));
    assert.ok(concurrentMs > 0);
    for (const [i, report] of reports.entries()) {
      assert.equal(report.status, "needs_review", report.message);
      assert.equal(report.baseline[0].status, "failed");
      assert.equal(report.baseline[0].id, i === 0 ? "notice" : "output");
      assert.equal(report.baseline.find(row => row.id === "runtime_guard").status, "passed");
    }
    assert.equal(peak, maximum);
    assert.equal(slots.browserUsage().active, 0);
    assert.equal(count("web_preparations"), 0);
    console.log("PASS 两作者实际复现各自故障", JSON.stringify({ maximum, peak, concurrentMs,
      overlapSamples: overlapping, elapsedMs: Math.round(performance.now() - start) }));
  }
}
