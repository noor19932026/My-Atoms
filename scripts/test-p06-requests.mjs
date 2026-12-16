// S1-01 存储和传输边界。全程使用临时项目和关闭的模型，不模拟模型响应。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { isolated, seed } from "./test-p04-fixtures.mjs";

Object.assign(process.env, {
  ATOMS_LLM_DISABLED: "1", ATOMS_CONCURRENCY: "1", ATOMS_SHARED_DEMO: "0",
  ATOMS_REQUESTS_PER_MINUTE: "100", NEXT_PUBLIC_ATOMS_BASE_PATH: "/atoms-mini",
});
const child = process.argv[2] === "--race";
if (child) {
  assert.equal(dirname(process.env.ATOMS_DATA_DIR), tmpdir());
  assert.match(basename(process.env.ATOMS_DATA_DIR), /^atoms-p04-[\w-]+$/);
}
const env = child ? null : await isolated();
const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
    name += existsSync(new URL(name + ".ts", ctx.parentURL)) ? ".ts" : "/index.ts";
  return next(name, ctx);
}});
const [api, c, { streamResponse }, { runReadOnly }, { executeReadOnlyTool }] = await Promise.all(
  ["requests", "contracts", "events", "decision", "tools"].map(file => import("../src/lib/agents/" + file + ".ts"))
);
hook.deregister();
if (child) {
  const { owner, input } = JSON.parse(process.argv[3]);
  const { ticket } = api.acceptRequest(owner, input);
  if (ticket) await api.executeRequest(ticket, runReadOnly);
  console.log(ticket ? "admitted" : "replayed");
  process.exit(0);
}

const { store } = env;
const a = await seed(env, "site");
const b = await seed(env, "tool");
const { owner, pid } = a.scope;
const base = a.saved.draftVersionId;
const protocol = c.protocol;
const message = id => ({ protocol, requestId: id, conversationRef: pid, text: "刚才为什么失败了？",
  view: { kind: "draft", ref: base }, relatedTask: a.run.id });
const send = id => api.acceptRequest(owner, message(id));
const get = id => api.requestSnapshot(owner, id);
const stop = (id, expectedRevision = 1, requestId = "stop_" + id) =>
  api.cancelRequest(owner, id, { protocol, requestId, expectedRevision });
const fails = (code, work) => assert.throws(work, e => e instanceof api.AgentRequestError && e.code === code);
const counts = () => store.readTransaction(sql => ["runs", "web_preparations", "debug_jobs", "proposals", "versions",
  "deployments", "exchanges"].map(t => sql.prepare("SELECT count(*) AS n FROM " + t).get().n));
const before = counts();
for (const patch of [{ owner }, { extra: true }, { view: undefined }, { text: " " }, { replyTo: "m" },
  { attachments: [] }, { view: { kind: "published", ref: base } }]) {
  fails("invalid_request", () => api.acceptRequest(owner, { ...message("bad"), ...patch }));
}
fails("not_found", () => api.acceptRequest(b.scope.owner, message("bad")));
fails("not_found", () => api.acceptRequest(owner, { ...message("bad"), relatedTask: b.run.id }));
fails("stale", () => api.acceptRequest(owner, { ...message("bad"), view: { kind: "draft", ref: b.saved.draftVersionId } }));
const delayed = send("delayed");
const first = send("first");
c.receipt.parse(first.receipt);
assert.equal(first.receipt.progressPath, "/atoms-mini/api/agent/requests/first");
assert.equal(first.receipt.lastSeq, 1);
assert.deepEqual(send("first"), { receipt: first.receipt, ticket: null });
assert.equal(get("first").task.state, "received");
const disconnected = streamResponse(new AbortController().signal, 1,
  after => api.requestEvents(owner, "first", after));
await disconnected.body.cancel();
assert.equal(get("first").terminal, null);
fails("key_conflict", () => api.acceptRequest(owner, { ...message("first"), text: "另一条" }));
fails("not_found", () => api.requestSnapshot(b.scope.owner, "first"));
fails("not_found", () => api.requestEvents(b.scope.owner, "first", 0));
fails("not_found", () => api.cancelRequest(b.scope.owner, "first", { protocol, requestId: "x", expectedRevision: 1 }));
console.log("PASS 严格输入、基准与对象鉴权、子路径回执、异作者不可读写、同键重放及冲突");

// 独立进程竞争一个 SQLite 去重键，真实执行关闭模型的入口，只应接收一次。
const competitor = async () => {
  const proc = spawn(process.execPath, [process.argv[1], "--race", JSON.stringify({ owner, input: message("race") })],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let output = "", errors = "";
  proc.stdout.on("data", data => { output += data; });
  proc.stderr.on("data", data => { errors += data; });
  assert.equal((await once(proc, "close"))[0], 0, errors);
  return output.trim();
};
assert.deepEqual((await Promise.all([competitor(), competitor()])).sort(), ["admitted", "replayed"]);
assert.equal(get("race").code, "model_unavailable");
assert.equal(get("race").lastSeq, 2);
assert.equal(send("race").ticket, null);
console.log("PASS 两进程同键只受理一次，无模型时明确受阻，断线重放不会启动第二次判断");

// 仅测试状态机事件与传输。回调不构造模型决策或模拟项目证据。
let calls = 0;
const events = async ctx => {
  calls++;
  ctx.emit({ kind: "understood", summary: "正在查证" });
  ctx.record({ requestId: ctx.request.requestId, spanId: "span", stage: "tool", durationMs: 0,
    outcome: "ok", inputTokens: null, outputTokens: null });
  ctx.emit({ kind: "evidence_ready", summary: "记录可读" });
  ctx.emit({ kind: "completed", summary: "答复已保存", result: { text: "状态机传输样例", evidence: [] } });
};
await Promise.all([api.executeRequest(first.ticket, events), api.executeRequest(first.ticket, events)]);
assert.equal(calls, 1);
const full = api.requestEvents(owner, "first", 0);
c.eventLog.parse(full.events);
assert.equal(full.finished, true);
assert.deepEqual(full.events.map(item => item.kind), ["received", "understood", "evidence_ready", "completed"]);
const stream = streamResponse(new AbortController().signal, 2, after => api.requestEvents(owner, "first", after));
assert.match(stream.headers.get("cache-control"), /no-store/);
const frames = (await stream.text()).trim().split("\n\n");
assert.deepEqual(frames.map(frame => frame.split("\n")[0]), ["id: 3", "id: 4"]);
assert.deepEqual(frames.map(frame => JSON.parse(frame.split("data: ")[1])), full.events.slice(2));
assert.equal(get("first").result.text, "状态机传输样例");
assert.deepEqual(stop("first"), get("first"));
assert.equal(send("first").receipt.lastSeq, 4);
fails("stale", () => api.requestEvents(owner, "first", 5));
fails("invalid_request", () => api.requestEvents(owner, "first", -1));
const again = send("again");
assert.ok(again.ticket);
let previous;
await api.executeRequest(delayed.ticket, async ctx => {
  previous = ctx.recent;
  await runReadOnly(ctx);
});
assert.deepEqual(previous, []);
await api.executeRequest(again.ticket, async ctx => {
  previous = ctx.recent;
  await runReadOnly(ctx);
});
assert.equal(get("again").code, "model_unavailable");
assert.deepEqual(previous.map(m => m.text), [message("first").text, "状态机传输样例"]);

// 没有 Run 的准备阶段也可以被查询。已核实的历史对象仅关联答复，版本查询不能变成新的任务指针。
process.env.ATOMS_AGENT_READONLY = "1";
const preparation = store.beginWebPreparation(pid, base);
assert.ok(preparation);
store.recordPreparationResult(pid, owner, base, preparation, "prepare");
store.finishWebPreparation(preparation);
const target = store.readTransaction(sql => sql.prepare("SELECT id FROM agent_preparation_results").get().id);
const lookup = api.acceptRequest(owner, { ...message("lookup"), relatedTask: target });
for (const [key, user, version] of [["otherOwner", b.scope.owner, base], ["otherBase", owner, b.saved.draftVersionId]]) {
  store.agentTransaction(sql => sql.prepare("INSERT INTO agent_preparation_results VALUES(?,?,?,?,?,?)")
    .run(key, pid, user, version, "prepare", Date.now()));
  fails("not_found", () => api.acceptRequest(owner, { ...message("bad"), relatedTask: key }));
}
for (const [ticket, capability, ref] of [[lookup.ticket, "task.result", target], [send("draft").ticket, "version.summary", base]]) {
  await api.executeRequest(ticket, async ctx => {
    const output = executeReadOnlyTool(ctx.scope, base, { capability, ref, callId: "q", decisionId: "d",
      requestId: ctx.request.requestId, taskId: ctx.taskId, revision: 1, deadlineAt: ctx.deadlineAt, purpose: "查询" });
    ctx.emit({ kind: "completed", resultRef: ref, summary: "查证完成", result: {
      text: output.facts.map(f => f.summary).join("\n"), evidence: output.facts.map(f => f.id),
    } });
  });
  assert.equal(get(ticket.id).terminal, "completed");
}
const follow = send("follow");
let followRefs;
await api.executeRequest(follow.ticket, async ctx => {
  followRefs = ctx.priorRefs;
  await runReadOnly(ctx);
});
assert.deepEqual(followRefs, { ["a_" + get("lookup").task.taskId]: target });
console.log("PASS 快照与 SSE 续读、主动追问只带同版本早先记录、无 Run 的准备失败引用与授权");

const cancelling = send("cancel");
fails("stale", () => stop("cancel", 2));
fails("key_conflict", () => stop("cancel", 1, "stop_first"));
let pending;
const running = api.executeRequest(cancelling.ticket, async ctx => {
  pending = ctx;
  await once(ctx.signal, "abort");
});
assert.equal(get("cancel").task.state, "understanding");
const closed = stop("cancel");
assert.deepEqual(stop("cancel"), closed);
assert.ok(pending.signal.aborted);
fails("stale", () => pending.emit({ kind: "completed", summary: "迟到", result: { text: "迟到", evidence: [] } }));
await running;
assert.equal(get("cancel").terminal, "cancelled");
assert.equal(get("cancel").lastSeq, 2);
const lost = send("lost");
store.agentTransaction(sql => sql.prepare("UPDATE agent_requests SET expires=0 WHERE id='lost'").run());
assert.equal(get("lost").code, "interrupted");
assert.equal(send("lost").ticket, null);
await api.executeRequest(lost.ticket, events);
assert.equal(calls, 1);
const timed = send("timed");
store.agentTransaction(sql => sql.prepare("UPDATE agent_requests SET deadline=0 WHERE id='timed'").run());
await api.executeRequest(timed.ticket, events);
assert.equal(get("timed").code, "timeout");
console.log("PASS 取消幂等、过期修订拒绝、撤销租约后丢弃迟到结果、超时与中断不重发");

process.env.ATOMS_SHARED_DEMO = "1";
const shared = api.acceptRequest("demo", message("shared"));
let sharedScope;
await api.executeRequest(shared.ticket, async ctx => {
  sharedScope = ctx.scope;
  await runReadOnly(ctx);
});
assert.deepEqual(sharedScope, a.scope);
assert.equal(api.requestSnapshot("demo", "shared").code, "model_unavailable");
process.env.ATOMS_SHARED_DEMO = "0";
fails("not_found", () => api.requestSnapshot("demo", "shared"));
const prep = store.beginWebPreparation(b.scope.pid, b.saved.draftVersionId);
assert.ok(prep);
assert.ok(store.reserveRequest(owner, false));
const query = send("full");
await api.executeRequest(query.ticket, runReadOnly);
assert.equal(get("full").code, "model_unavailable");
store.finishWebPreparation(prep);
process.env.ATOMS_REQUESTS_PER_MINUTE = "1";
fails("rate_limited", () => send("limited"));
assert.equal(send("full").ticket, null);
process.env.ATOMS_REQUESTS_PER_MINUTE = "100";
assert.deepEqual(counts(), before);
console.log("PASS 共享工作区绑定原作者、开发名额满仍可查证、速率限制不拦重放，无开发与版本副作用");

const outdated = send("outdated");
store.agentTransaction(sql => sql.prepare("UPDATE projects SET body=json_set(body,'$.draftVersionId','other') WHERE id=?").run(pid));
await api.executeRequest(outdated.ticket, events);
assert.equal(calls, 1);
assert.equal(get("outdated").task.state, "superseded");
assert.deepEqual(get("first").actions, []);
assert.equal(send("outdated").ticket, null);
console.log("PASS 草稿变更使旧请求失效，旧结果只可查看，不沿用旧授权");
