// D09 offline: controlled plans test admission, live browser probes provide actual outcomes.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { isolated, seed } from "./test-p04-fixtures.mjs";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_SHARED_DEMO = "0";
const env = await isolated();
const { planner, store } = env;
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, ctx);
} });
const [partial, rebuild, { checkDelivery }, { workspaceHeader }] = await Promise.all([
  "agents/partial", "agents/rebuild", "debug/delivery", "agents/workspace",
].map(file => import("../src/lib/" + file + ".ts")));
hooks.deregister();
const targets = ["@title", "@header", "@nav", "@footer", "@output"];
const words = ["周末工坊", "作品", "展览", "联系", "已开放"];
const quotes = ["标题改为周末工坊", "页眉改为作品", "导航改为展览", "页脚改为联系", "开放状态改为已开放"];
const prompt = quotes.join("，");
const task = { grounded: true, goals: quotes, preserve: [], criteria: quotes.map(quote => ({ type: "goal", quote })) };
const wait = { action: "wait", ms: 300 };
const plan = planner.validatePlan({ goal: "核对五处文字", viewport: "desktop", steps: [wait],
  checks: quotes.map((title, i) => ({ id: "c" + i, title, target: targets[i], assert: "equals",
    after: 1, expected: words[i], role: "goal", required: true })) });
const independent = quotes.map((quote, i) => ({ quote, checkId: plan.checks[i].id }));
const rows = plan.checks.map(({ id, expected }, i) => ({ id, expected: expected || "运行检查",
  actual: i === 4 ? "不匹配" : "匹配", status: i === 4 ? "failed" : "passed" }));
const digest = "a".repeat(64);
const progress = (facts = rows, selected = task, links = independent, method = plan) =>
  partial.partialEvidence(selected, prompt, method, facts, digest, links);
const example = progress();
assert.deepEqual(example.partial.keep, quotes.slice(0, 4));
assert.deepEqual(example.partial.exclude, quotes.slice(4));
assert.deepEqual(example.rebuild.plan.checks.map(c => c.id), ["c0","c1","c2","c3","runtime_guard"]);
assert.equal(example.rebuild.task.rejectedDigest, digest);
assert.equal(plan.checks.length, 6);
const error = partial.attachPartial(new Error("停止"), example);
assert.equal(partial.partialOf(error), error.partial);
assert.equal(partial.rebuildOf(error), example.rebuild);
assert.equal(partial.rebuildOf({ partial: example.partial, rebuild: example.rebuild }), undefined);
console.log("PASS D09 仅提供已通过的独立目标，原计划与运行检查保留");

const missing = rows.map(r => r.id === "c2" ? { ...r, status: "needs_review" } : r);
const action = planner.validatePlan({ goal: plan.goal, viewport: plan.viewport,
  steps: [{ action: "click", target: "确认" }], checks: plan.checks });
for (const result of [progress(missing), progress(rows.slice(0, -1)), progress([...rows, rows[1]]),
  progress(rows.map(r => r.id === "runtime_guard" ? { ...r, status: "failed" } : r)),
  progress(rows, { ...task, grounded: false }), progress(rows, { ...task, layout: { viewport: "desktop" } }),
  progress(rows, task, []), progress(rows, task, independent.slice(1)),
  progress(rows, task, independent.map(r => ({ ...r, checkId: "c0" }))),
  progress(rows, task, independent, action), progress(rows, { ...task, preserve: ["保留效果"] })]) {
  assert.deepEqual(result.partial.keep, []);
  assert.equal(result.rebuild, undefined);
}
const mixed = progress(missing);
assert.deepEqual([mixed.partial.passed.length, mixed.partial.failed.length, mixed.partial.unverified.length], [3, 1, 1]);
const history = partial.debugProgress({ prompt, task, plan, attempts: [
  { digest, checks: rows }, { digest: "b".repeat(64), checks: missing }, { checks: [] }] });
assert.deepEqual(history, mixed.partial);
const sensitive = progress(rows.map((r, i) => i ? r : { ...r, actual: "token=private_marker" }));
assert.doesNotMatch(JSON.stringify(sensitive.partial), /private_marker/);
console.log("PASS 不能拆分跨步骤、缺项、重复、存在回归或未核实的结果，不跨候选合并");

const retain = { ...task, goals: quotes.slice(1), preserve: [quotes[0]],
  criteria: task.criteria.map((c, i) => i ? c : { ...c, type: "preserve" }) };
const guarded = planner.validatePlan({ goal: plan.goal, viewport: plan.viewport, steps: plan.steps,
  checks: plan.checks.map((c, i) => i ? c : { ...c, role: "regression" }) });
const bound = progress(rows, retain, independent, guarded);
assert.deepEqual(bound.rebuild.task.preserve, retain.preserve);
assert.deepEqual(bound.rebuild.plan.checks[0], guarded.checks[0]);
assert.deepEqual(progress(rows.map((r, i) => i ? r : { ...r, status: "failed" }),
  retain, independent, guarded).partial.keep, []);
console.log("PASS 可分离目标的重建计划保留原有回归，保留项失败时只能展示报告");

if (process.argv.includes("--browser")) {
  const noModel = () => assert.fail("冻结计划不得重新调用模型");
  const template = (title, header, nav, footer, state) =>
    'export default function App(){return <main><h1>' + title + '</h1><header>' + header +
    '</header><nav>' + nav + '</nav><footer>' + footer + '</footer><output>' + state + '</output></main>}';
  const site = await seed(env, "site", ["展览", prompt, template("活动", "旧展品", "展讯", "地址", "未开放")]);
  const { scope, saved } = site;
  const draft = () => workspaceHeader(scope.pid, scope.owner);
  const input = async (tsx, requirements) => {
    const spec = structuredClone(site.spec);
    spec.web.tsx = tsx;
    const files = env.web.webFiles(spec.web);
    const artifact = await env.web.buildWeb(files);
    return { spec, files, artifact, prompt: requirements.goals.join("\n"), task: requirements,
      original: async () => ({ spec: site.spec, artifact: site.artifact }) };
  };
  const failedArtifact = await input(template(...words.slice(0, 4), "待核对"), task);
  const frozen = { plan, independent };
  const report = await checkDelivery(failedArtifact, noModel, frozen);
  assert.equal(report.outcome, "failed", report.message);
  assert.deepEqual(report.checks.map(c => c.status), ["passed","passed","passed","passed","failed","passed"]);
  const problem = partial.attachPartial(new Error("未通过"), frozen.progress);
  assert.deepEqual(partial.partialOf(problem).keep, quotes.slice(0, 4));
  const ref = store.uid("req_");
  const details = rebuild.saveProgress(draft(), ref, problem);
  assert.deepEqual(rebuild.progressFor(draft(), ref), details);
  const approved = details.keep.join("\n");
  const invalid = e => e.status === 409;
  assert.throws(() => rebuild.rebuildRequest(draft(), details.ref, approved + "\n另加一项"), invalid);
  assert.throws(() => rebuild.rebuildRequest({ ...draft(), owner: "another" }, details.ref, approved), invalid);
  assert.equal(store.pendingReview(scope.pid), null);
  assert.equal(store.listVersions(scope.pid).length, 1);
  const selected = rebuild.rebuildRequest(draft(), details.ref, approved);
  assert.equal(selected.rejectedDigest, failedArtifact.artifact.hash);
  const same = await checkDelivery({ ...failedArtifact, task: selected }, noModel);
  assert.equal(same.outcome, "failed");
  assert.equal(same.retryGeneration, false);
  const trial = await input(template(...words.slice(0, 4), "未开放"), selected);
  const unknown = await checkDelivery({ ...trial, paint: [
    { id: "pending", expected: "待测", actual: "无法测量", status: "needs_review", detail: "" }] }, noModel);
  assert.equal(unknown.outcome, "failed");
  const fresh = await checkDelivery(trial, noModel);
  assert.equal(fresh.outcome, "checked", fresh.message);
  assert.notEqual(fresh.digest, report.digest);
  assert.ok(fresh.checks.every(row => row.status === "passed"));
  assert.equal(fresh.planDigest, selected.rebuildPlan.digest);
  assert.equal(store.listVersions(scope.pid).length, 1);
  assert.equal(store.pendingReview(scope.pid), null);
  console.log("PASS 网站实测四项通过一项失败，作者选范围后旧产物和未核实试用被拒，新产物重测不自动保存");

  const change = await env.orchestrator.reviewCandidate(saved, trial.spec, 0);
  const proposal = store.saveReview(scope.pid, { ...change, spec: trial.spec, prompt: approved,
    source: "llm", model: "offline-rebuild-fixture", verification: fresh, baseVersionId: saved.draftVersionId },
    undefined, undefined, undefined, { owner: scope.owner, artifact: trial.artifact, files: trial.files, task: selected });
  assert.equal(proposal.evidence.state, "checked");
  assert.deepEqual(proposal.evidence.goals, details.keep);
  assert.equal(store.listVersions(scope.pid).length, 1);
  assert.deepEqual(rebuild.progressFor(draft(), ref).keep, []);
  const candidate = store.proposalEntry(scope.pid, proposal.id).candidate;
  const run = await env.orchestrator.startRun(saved, approved, "iterate", { candidate });
  for (let i = 0; i < 250 && !store.getRun(run.id).finishedAt; i++) await sleep(25);
  assert.equal(store.getRun(run.id).status, "ready");
  assert.equal(store.listVersions(scope.pid).length, 2);
  const committed = store.listVersions(scope.pid)[0];
  assert.equal(store.getArtifact(scope.pid, committed.artifactHash).hash, fresh.digest);
  assert.equal(rebuild.progressFor(draft(), ref), undefined);
  assert.throws(() => rebuild.rebuildRequest(draft(), details.ref, approved), invalid);
  console.log("PASS 新提案独立确认后仅写一个新版本，基准切换使先前重建范围失效");

  const click = target => ({ action: "click", target });
  const fill = (target, value) => ({ action: "fill", target, value });
  for (const [kind, steps, assertion, target, expected] of [
    ["game", [click("开始滑行"), { action: "wait", ms: 750 }], "direction", "@canvas", "right"],
    ["tool", [fill("长度", "3"), click("换算")], "equals", "@output", "300"],
    ["general", [fill("草稿", "松柏"), click("下一步")], "equals", "@output", "松柏"],
    ["data", [click("新增第一条图书"), fill("书名", "月桥"), click("保存"), wait], "persisted", "@row", "月桥"],
  ]) {
    const sample = await seed(env, kind);
    const files = sample.spec.web ? env.web.webFiles(sample.spec.web) : env.codegen.generateApp(sample.spec);
    const state = { plan: planner.validatePlan({ goal: "核对已有操作", viewport: "desktop", steps,
      checks: [{ id: "result", assert: assertion, target, expected, required: true, role: "goal",
        title: "核对结果", after: steps.length },
      { id: "main", title: "主要区域可见", required: true, role: "regression",
        target: "@page", assert: "visible", after: steps.length }] }) };
    const outcome = await checkDelivery({ ...sample, files }, noModel, state);
    assert.equal(outcome.outcome, "failed", kind + " " + outcome.message);
    assert.equal(state.progress.partial.failed.length, 1);
    assert.equal(state.progress.partial.passed.length, 1);
    assert.equal(state.progress.rebuild, undefined);
    assert.equal(store.listVersions(sample.scope.pid).length, 1);
    console.log("PASS", kind, "保留实测通过与未通过事实，关联步骤不拆分，原版本未变");
  }
}
