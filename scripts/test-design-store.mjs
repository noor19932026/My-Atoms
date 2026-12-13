// Node 24。临时库中的事务与故障注入测试，无模型和 HTTP 调用。
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-design-store-"));
process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_CONCURRENCY = "2";
process.env.ATOMS_REQUESTS_PER_MINUTE = "30";
const store = await import("../src/lib/design/store.ts");
const owner = "alice";
const start = { owner, requestId: "same", action: "create", prompt: "想做一个游戏" };
const draft = {
  brief: { kind: "game", title: "休闲游戏", goal: "手机休闲", features: [], audience: "玩家",
    design: "", constraints: [], assumptions: [], outOfScope: [], acceptanceCriteria: [], openQuestions: ["玩法？"] },
  source: "llm", model: "storage-unit-test", ready: false, buildPrompt: "", reply: "喜欢哪种玩法？",
  questions: [{ id: "play", question: "玩法？", options: ["贪吃蛇"] }],
};
const ready = { ...draft, brief: { ...draft.brief, features: ["贪吃蛇"], openQuestions: [],
  acceptanceCriteria: ["可开始并重玩"] }, ready: true, questions: [], buildPrompt: "做一个贪吃蛇游戏", reply: "方案已整理" };
const status = code => e => e instanceof store.DesignError && e.status === code;
const first = store.beginTurn(start).turn;
assert.ok(store.beginTurn(start).busy);
const a = store.saveTurn(first, draft);
assert.deepEqual(store.beginTurn(start).replay, a);
assert.equal(a.messages.length, 2);
assert.equal(a.messages[0].ts, first.startedAt);
assert.equal(a.messages[1].ts, a.updatedAt);
assert.ok(a.messages[0].ts <= a.messages[1].ts);
assert.equal(a.status, "clarifying");
assert.equal("buildPrompt" in a, false);
assert.equal("owner" in a, false);
assert.deepEqual(store.listSessions("bob"), []);
assert.throws(() => store.getSession("bob", a.id), status(404));
assert.throws(() => store.beginTurn({ ...start, prompt: "别的需求" }), status(409));
const b = store.saveTurn(store.beginTurn({ ...start, owner: "bob" }).turn, ready);
assert.notEqual(a.id, b.id);
const step = (session, action, requestId, prompt) => ({
  owner, action, requestId, prompt, sessionId: session.id, expectedRevision: session.revision,
});
assert.throws(() => store.beginTurn(step(a, "confirm", "early")), status(409));
const msg = step(a, "messages", "msg1", "经典贪吃蛇");
const working = store.beginTurn(msg).turn;
assert.ok(store.beginTurn(msg).busy);
assert.throws(() => store.beginTurn({ ...msg, requestId: "another" }), status(409));
assert.throws(() => store.saveTurn(working, { ...draft, ready: true }), status(503));
store.releaseTurn(working);
assert.equal(store.getSession(owner, a.id).pendingMessage, msg.prompt);
assert.equal(store.getSession(owner, a.id).needsRevision, true);
const current = store.saveTurn(store.beginTurn(msg).turn, ready);
assert.equal(current.status, "pending_confirmation");
assert.equal(current.revision, 2);
assert.equal(current.messages.length, 4);
assert.deepEqual(store.beginTurn(msg).replay, current);
assert.throws(() => store.beginTurn(step(a, "plan", "stale")), status(409));
assert.throws(() => store.beginTurn(step(a, "confirm", "old")), status(409));
console.log("PASS 讨论和作者隔离、修订冲突、重复发送、模型结果校验与失败重试");

const later = store.saveTurn(store.beginTurn({ ...start, requestId: "later" }).turn, draft);
const slow = store.beginTurn(step(later, "plan", "slow")).turn;
const cancel = step(later, "cancel", "stop");
const cancelled = store.cancelDiscussion(store.beginTurn(cancel).turn);
assert.equal(cancelled.status, "cancelled");
assert.throws(() => store.saveTurn(slow, ready), status(409));
assert.deepEqual(store.beginTurn(cancel).replay, cancelled);
assert.throws(() => store.beginTurn(step(cancelled, "messages", "again", "新消息")), status(409));

const sql = new DatabaseSync(join(process.env.ATOMS_DATA_DIR, "platform.sqlite"));
const abandoned = store.beginTurn(step(current, "messages", "lost", "调整")).turn;
sql.prepare("UPDATE design_requests SET expires=0 WHERE request=?").run("lost");
const replacement = store.beginTurn(step(current, "messages", "lost", "调整")).turn;
assert.throws(() => store.saveTurn(abandoned, ready), status(409));
store.releaseTurn(replacement);
const reopened = (await import("../src/lib/design/store.ts?restart")).getSession(owner, a.id);
assert.equal(reopened.needsRevision, true);
assert.equal(reopened.pendingMessage, "调整");
assert.throws(() => store.beginTurn(step(current, "confirm", "unsafe")), status(409));
assert.throws(() => store.beginTurn(step(current, "plan", "bypass")), status(409));
assert.equal(sql.prepare("SELECT count(*) n FROM requirement_versions WHERE sid=?").get(a.id).n, 2);
console.log("PASS 取消后拒绝迟到响应，过期租约可重试，重开数据库仍可恢复历史消息和版本");

// 使用平台真实项目、任务、首事件和额度表，检查绑定后发生故障时能否完整回滚。
const core = await import("../src/lib/store.ts");
assert.deepEqual(core.listProjects(owner), []);
const approved = store.saveTurn(store.beginTurn(step(current, "messages", "recover", "调整")).turn, ready);
assert.equal(approved.needsRevision, undefined);
assert.throws(() => store.beginTurn(step(current, "confirm", "outdated")), status(409));
const confirm = step(approved, "confirm", "confirm1");
const binding = store.beginTurn(confirm).turn;
assert.ok(store.beginTurn({ ...confirm, requestId: "confirm2" }).busy);
const now = Date.now();
const project = { id: "p1", slug: "snake", name: "测试", prompt: binding.buildPrompt, status: "draft",
  spec: null, createdAt: now, updatedAt: now };
const run = { id: "run1", projectId: project.id, mode: "create", status: "queued", phase: "queued",
  prompt: project.prompt, model: "test", credits: 0, costUsd: 0, repairRound: 0, cancelRequested: false,
  startedAt: now, heartbeatAt: now };
const insert = bind => core.beginRun(run, { owner, project, bind, reserveModel: false });
assert.throws(() => insert(db => store.bindProject(db, { ...binding, buildPrompt: "替换" }, project, run)), status(409));
assert.throws(() => insert((db, p, r) => {
  store.bindProject(db, binding, p, r);
  throw new Error("模拟绑定后提交失败");
}), /模拟绑定后提交失败/);
const count = table => sql.prepare("SELECT count(*) n FROM " + table).get().n;
for (const table of ["projects", "runs", "events", "requests"]) assert.equal(count(table), 0);
assert.deepEqual(store.getSession(owner, a.id), approved);
insert((db, p, r) => store.bindProject(db, binding, p, r));
const handed = store.getSession(owner, a.id);
assert.equal(handed.status, "handed_off");
assert.deepEqual(handed.project, { id: project.id, slug: project.slug });
assert.equal(handed.runId, run.id);
assert.equal(store.getFrozenPrompt(owner, project.id).prompt, ready.buildPrompt);
assert.equal(store.getFrozenPrompt("bob", project.id), undefined);
assert.deepEqual(store.beginTurn(confirm).replay, handed);
assert.deepEqual(store.beginTurn({ ...confirm, requestId: "confirm2" }).replay, handed);
assert.throws(() => store.beginTurn(step(handed, "cancel", "late")), status(409));
assert.deepEqual(store.getSession("bob", b.id), b);
for (const table of ["projects", "runs", "events", "requests"]) assert.equal(count(table), 1);
sql.close();
console.log("PASS 已冻结方案和首次任务在同一事务提交或回滚，重复确认始终返回首次项目与任务");
