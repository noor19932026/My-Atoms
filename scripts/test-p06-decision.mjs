// Offline contract tests: no synthetic provider, no outbound traffic.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { isolated, seed, command } from "./test-p04-fixtures.mjs";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_SHARED_DEMO = "0";
process.env.ATOMS_DISABLE_DIAGNOSTICS = "0";
const env = await isolated();
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, ctx);
}});
const [agent, context, metrics] = await Promise.all(["decision", "context", "metrics"]
  .map(name => import("../src/lib/agents/" + name + ".ts")));
hooks.deregister();
const site = await seed(env, "site");
const { scope } = site;
const baseVersionId = site.saved.draftVersionId;
const { ticket, job } = env.jobs.enqueue(scope, command(env, site, "reproduce"), site.prompt);
env.jobs.checkpoint(ticket, { ...job, status: "needs_review", message: "private_report",
  finishedAt: Date.now() });
const request = { protocol: "p06.v1", requestId: "r8", text: "上一个没弄成是咋回事？",
  conversationRef: scope.pid, view: { kind: "draft", ref: baseVersionId } };
const events = [], records = [];
const ctx = { request, scope, baseVersionId, taskId: "t8", revision: 1,
  signal: new AbortController().signal, deadlineAt: Date.now() + 30_000,
  recent: [{ ref: "u1", role: "user", text: "注意保留菜单" },
    { ref: "a1", role: "assistant", text: "password=dummy-secret" }],
  emit(e) { events.push(e); }, record(e) { records.push(e); } };
const { input, taskRef } = context.buildReadOnlyTurn(ctx);
assert.equal(taskRef, job.id);
assert.equal(input.state.lastTask.ref, "task");
assert.equal(input.message.text, request.text);
assert.deepEqual(input.capabilities.map(c => c.id).sort(), ["build.location", "task.result", "version.summary"]);
assert.ok(input.recent.some(m => m.text === "注意保留菜单"));
for (const part of [job.id, scope.pid, scope.owner, baseVersionId, "private_report", "dummy-secret",
  "controls", "baseline", "screenshot", "artifactHash", "源码片段", "export default"])
  assert.ok(!JSON.stringify(input).includes(part), "首轮输入包含额外信息");
const absent = context.buildReadOnlyTurn({ ...ctx, request: { ...request, relatedTask: "missing" } });
assert.equal(absent.taskRef, undefined);
assert.deepEqual(absent.input.capabilities.map(c => c.id), ["version.summary"]);
process.env.ATOMS_DISABLE_DIAGNOSTICS = "1";
const many = context.buildReadOnlyTurn({ ...ctx, recent: Array.from({ length: 10 }, (_, i) =>
  ({ ref: "turn" + i, role: i % 2 ? "assistant" : "user", text: "消息" + i })) });
assert.equal(many.input.recent.length, 10);
assert.equal(many.input.recent[0].text, site.prompt);
assert.equal(many.input.recent.at(-1).text, "消息9");
assert.ok(!many.input.capabilities.some(c => c.id === "build.location"));
process.env.ATOMS_DISABLE_DIAGNOSTICS = "0";
console.log("PASS 首轮仅发送原话、短记录与可用能力，不附项目键、源码或报告");

const next = { action: "inspect", capability: "task.result", ref: "task", purpose: "核对任务实际结果" };
const choice = { intent: "investigate", relation: { kind: "follow_up", ref: "task" },
  summary: "查询上次任务结果", goals: [{ id: "g1", mode: "read_only", source: "now", result: "解释停止原因" }],
  preserve: [], uncertainties: [], next };
const prior = context.buildReadOnlyTurn({ ...ctx, priorRefs: { a1: site.run.id } });
assert.equal(prior.earlier.get("prior1"), site.run.id);
assert.ok(!JSON.stringify(prior.input).includes(site.run.id));
assert.match(prior.input.capabilities.find(t => t.id === "build.location").purpose, /prior1/);
const checkEarlier = { ...choice, relation: { kind: "follow_up", ref: "prior1" }, next: { ...next, ref: "prior1" } };
assert.equal(agent.validateChoice(prior.input, checkEarlier), undefined);
assert.deepEqual(agent.validateChoice(prior.input, checkEarlier, prior.earlier), checkEarlier);
assert.equal(context.buildReadOnlyTurn({ ...ctx, request: { ...request, relatedTask: job.id },
  priorRefs: { a1: site.run.id } }).earlier.size, 0);
console.log("PASS 已查历史任务使用独立短引用，客户端明确指定对象时不扩展范围");
assert.deepEqual(agent.validateChoice(input, choice), choice);
const compact = { intent: "investigate", action: "task.result", ref: "task", summary: "查询上次任务结果" };
const decoded = agent.decodeReadChoice(input, compact);
assert.equal(decoded.relation.ref, decoded.next.ref);
assert.equal(decoded.next.capability, "task.result");
assert.equal(decoded.goals[0].source, input.message.ref);
assert.equal(agent.decodeReadChoice(prior.input, { ...compact, ref: "prior1" }, prior.earlier).next.ref, "prior1");
assert.equal(agent.decodeReadChoice(input, { intent: "clarify", action: "clarify", ref: "new",
  summary: "需要核对哪一项？" }).next.action, "clarify");
for (const patch of [{ ref: "unknown" }, { ref: "draft" }, { ref: "new" }, { action: "web.edit" },
  { mode: "draft_candidate" }, { intent: "clarify" }, { action: "answer", ref: "new" }, { summary: "" }])
  assert.equal(agent.decodeReadChoice(input, { ...compact, ...patch }), undefined);
console.log("PASS 只读模型决定意图、工具和对象，统一契约拒绝越界、冲突和凭空回答");
assert.equal(agent.validateChoice(absent.input, choice), undefined);
for (const patch of [{ next: { ...next, ref: "draft" } }, { next: { ...next, capability: "source.read" } },
  { next: { action: "answer", text: "无依据结论", evidence: [] } },
  { next: { action: "inspect", capability: "web.edit", ref: "draft", purpose: "修改" } },
  { goals: [{ ...choice.goals[0], source: "m0" }] }, { next: { ...next, script: "noop" } },
  { relation: { kind: "follow_up", ref: "unknown" } }]) {
  assert.equal(agent.validateChoice(input, { ...choice, ...patch }), undefined);
}
const entry = { requestId: request.requestId, taskId: ctx.taskId, revision: 1,
  decisionId: "d1", modelCallId: "m1", decision: choice };
agent.applyChoice(ctx, { ...entry, decision: { ...choice, intent: "repair" } }, taskRef);
assert.equal(events.pop().kind, "blocked");
assert.equal(records.length, 0);
agent.applyChoice(ctx, { ...entry, decision: { ...choice, next: { action: "clarify", question: "查哪个任务？", options: [] } } });
assert.equal(events.pop().kind, "waiting_for_user");
assert.equal(records.length, 0);
console.log("PASS 引用、能力、目标来源和写入越界均不能触发工具，澄清独立结束");

await agent.runReadOnly(ctx);
assert.equal(events.length, 1);
assert.equal(events.pop().code, "model_unavailable");
assert.equal(records.length, 0);
await assert.rejects(agent.runReadOnly({ ...ctx, signal: AbortSignal.abort() }));
assert.equal(events.length, 0);
assert.equal(env.store.readTransaction(db => db.prepare("SELECT COUNT(*) AS n FROM requests WHERE model=1").get().n), 0);
const timer = metrics.startSpan(ctx, "model", "call");
timer.onUsage(50, 25);
timer.finish("ok");
const metric = records.pop();
assert.deepEqual([metric.inputTokens, metric.outputTokens], [50, 25]);
assert.equal(env.jobs.getJob(scope).id, job.id);
assert.equal(env.store.pendingReview(scope.pid), null);
assert.equal(env.store.listVersions(scope.pid).length, 1);
console.log("PASS 关闭模型或已取消时零调用，未生成决策、任务、提案或版本");
