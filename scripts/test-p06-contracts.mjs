// No model, browser, database or API server. The architecture examples double as wire fixtures.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as c from "../src/lib/agents/contracts.ts";

const [doc, guide, raw] = await Promise.all(["p0-6-agent.md", "p0-6-s0/contracts.md", "p0-6-s0/baseline.json"]
  .map(file => readFile(new URL("../docs/" + file, import.meta.url), "utf8")));
const examples = text => Array.from(text.matchAll(/^```json\r?\n([\s\S]*?)^```/gm), m => JSON.parse(m[1]));
const [turn, investigate, facts, sizing] = examples(doc);
const [message, ack, progress, restored] = examples(guide);
let count = 0;
function expect(schema, value, valid = true) {
  const test = schema.safeParse(value);
  assert.equal(test.success, valid, "contract case " + (count + 1));
  count++;
}
const request = { protocol: c.protocol, requestId: "r8" };
expect(c.submit, message);
expect(c.receipt, ack);
expect(c.event, progress);
assert.equal(ack.requestId, message.requestId);
assert.equal(message.text, turn.message.text);
assert.notEqual(progress.taskId, message.relatedTask);
assert.equal(message.relatedTask, investigate.relation.ref);
assert.equal(message.relatedTask, turn.state.lastTask.ref);
assert.equal(turn.state.lastTask.state, "failed");
assert.equal(progress.requestId, ack.requestId);
expect(c.snapshot, restored);
assert.equal(restored.requestId, progress.requestId);
assert.equal(restored.task.taskId, progress.taskId);
assert.deepEqual(restored.result.evidence, facts.facts.map(f => f.id));
expect(c.requestError, { protocol: c.protocol, code: "stale", message: "基准已过期" });
expect(c.requestError, { protocol: c.protocol, code: "stale", message: "失败", stack: "private" }, false);
const submission = { ...request, conversationRef: "conv1", text: turn.message.text };
const receipt = { ...request, lastSeq: 1, receivedAt: 1, progressPath: "/atoms-mini/api/agent/requests/r8" };
expect(c.submit, submission);
for (const patch of [{ text: " " }, { text: "a".repeat(4001) }, { protocol: "legacy" },
  { owner: "other" }, { kind: "confirm" }, { files: {} }, { tools: [] }]) {
  expect(c.submit, { ...submission, ...patch }, false);
}
expect(c.receipt, receipt);
for (const progressPath of ["https://example.invalid/r8", "/api/agent/requests/r9", "//api/agent/requests/r8"])
  expect(c.receipt, { ...receipt, progressPath }, false);
expect(c.cancel, { ...request, expectedRevision: 1 });
expect(c.cancel, { ...request, expectedRevision: 0 }, false);
console.log("PASS 请求、受理、取消与越权字段");

expect(c.firstTurn, turn);
const recent = Array.from({ length: 10 }, (_, i) => ({ ref: "past" + i, role: i % 2 ? "assistant" : "user", text: "最近对话" }));
expect(c.firstTurn, { ...turn, recent });
for (const patch of [{ files: [] }, { screenshot: "pixels" }, { history: [] },
  { state: { ...turn.state, source: "tsx" } }, { recent: [...turn.recent, ...turn.recent] },
  { recent: [...recent, ...turn.recent] }])
  expect(c.firstTurn, { ...turn, ...patch }, false);
expect(c.decision, investigate);
expect(c.decisionRecord, { requestId: "r8", decisionId: "d8", modelCallId: "m1", taskId: "t8",
  revision: 1, decision: investigate });
assert.ok(c.referencesInScope(turn, investigate));
assert.ok(!c.referencesInScope(turn, { ...investigate, next: { ...investigate.next, ref: "other" } }));
assert.ok(!c.referencesInScope({ ...turn, capabilities: [] }, investigate));
assert.ok(!c.referencesInScope(turn, { ...investigate, goals: [{ ...investigate.goals[0], source: "unknown" }] }));
const prepare = { action: "prepare", capability: "web.edit", target: "v6", goals: ["g1"] };
const edit = { ...investigate, intent: "change", goals: [{ ...investigate.goals[0], mode: "draft_candidate" }],
  next: prepare };
expect(c.decision, edit);
expect(c.decision, { ...investigate, next: prepare }, false);
expect(c.decision, { ...edit, next: { ...prepare, goals: ["missing"] } }, false);
expect(c.decision, { ...edit, goals: investigate.goals }, false);
expect(c.decision, { ...investigate, next: { ...investigate.next, capability: "web.edit" } }, false);
expect(c.decision, { ...investigate, next: { action: "publish" } }, false);
expect(c.decision, { ...investigate, next: { action: "answer", text: "说明", evidence: [] } });
expect(c.decision, { ...investigate, next: { action: "clarify", question: "指哪个版本？", options: [] } });
expect(c.decision, { ...investigate, next: { action: "skill", skillId: "diagnosis", purpose: "核实" } });
console.log("PASS 首轮白名单、来源绑定、禁止只读转开发或代替用户发布");

const skill = { protocol: c.protocol, id: "diagnosis", version: 1, purpose: "只读查证",
  capabilities: ["task.result"], independentReview: false };
const tool = { protocol: c.protocol, id: "task.result", version: 1, purpose: "查结果",
  inputSchema: "taskRef", resultSchema: "facts", effect: "read", resource: "local",
  timeoutMs: 2000, cancellable: true, reusable: true };
expect(c.skill, skill);
expect(c.skill, { ...skill, implementation: "url" }, false);
expect(c.tool, tool);
expect(c.tool, { ...tool, id: "web.edit" }, false);
expect(c.tool, { ...tool, effect: "isolated" }, false);
const call = { callId: "c1", decisionId: "d8", taskId: "t8", requestId: "r8", revision: 1,
  capability: "task.result", ref: "t7", purpose: "停止阶段", deadlineAt: 100 };
expect(c.toolCall, call);
expect(c.toolCall, { ...call, script: "code" }, false);
expect(c.toolResult, facts);
assert.equal(investigate.next.ref, facts.ref);
assert.equal(investigate.next.capability, facts.capability);
expect(c.toolResult, { ...facts, facts: [...facts.facts, ...facts.facts] }, false);
expect(c.toolResult, { outcome: "unavailable", capability: call.capability, ref: call.ref,
  scope: facts.scope, code: "stale", retryable: false });
console.log("PASS Skill、工具、调用与证据来源");

const task = { taskId: "t8", revision: 2, lastMessageSeq: 3, state: "delivered" };
expect(c.taskRevision, task);
expect(c.taskRevision, { ...task, proposalId: "p1" }, false);
const received = { ...request, taskId: "t8", revision: 1, seq: 1, at: 1, kind: "received", summary: "已接收" };
const understood = { ...received, seq: 2, kind: "understood" };
const done = { ...received, seq: 3, revision: 2, kind: "completed" };
expect(c.snapshot, { ...restored, task, lastSeq: 3, terminal: done.kind });
for (const patch of [{ result: undefined }, { terminal: "cancelled" }, { lastSeq: 1 },
  { actions: ["cancel"] }, { terminal: null }, { code: "internal" }])
  expect(c.snapshot, { ...restored, ...patch }, false);
const blocked = { ...restored, task: { ...task, state: "blocked" }, terminal: "blocked",
  summary: "暂时没有可用资源", result: undefined, actions: ["retry"] };
expect(c.snapshot, blocked, false);
expect(c.snapshot, { ...blocked, code: "busy" });
expect(c.snapshot, { ...request, task: { ...task, state: "investigating" }, lastSeq: 2, terminal: null,
  summary: progress.summary, actions: ["cancel"] });
expect(c.eventLog, [received, understood, done]);
expect(c.event, { ...done, kind: "blocked" }, false);
expect(c.event, { ...done, kind: "blocked", code: "busy" });
assert.ok(c.allowsTransition("blocked", "understanding"));
assert.ok(!c.allowsTransition("blocked", "executing"));
assert.ok(!c.allowsTransition("received", "executing"));
for (const state of ["delivered", "cancelled", "failed", "superseded"])
  assert.ok(!c.taskState.options.some(next => c.allowsTransition(state, next)));
for (const rows of [[received, done], [received, received], [received, { ...understood, requestId: "r9" }],
  [received, { ...understood, revision: 3 }, done], [received, { ...understood, kind: "cancelled" }, done]])
  expect(c.eventLog, rows, false);
console.log("PASS 状态快照、事件连续性、修订回退、唯一终态");

const { width, height } = sizing.baseline.cssPixels;
const factor = sizing.goal.factor;
assert.equal(sizing.requiredChecks[0].expected, "size=" + width * factor.width + "x" + height * factor.height);
const required = [{ goalId: "g1", checkId: "size", methodVersion: 1 },
  { goalId: "p1", checkId: "button", methodVersion: 1 }];
const artifactHash = "a".repeat(64);
const checks = required.map(row => ({ ...row, status: "passed", evidence: ["e1"], artifactHash }));
const verified = { taskId: "t7", revision: 2, artifactHash, required, checks, status: "verified" };
expect(c.delivery, verified);
expect(c.delivery, { ...verified, checks: checks.slice(0, 1) }, false);
for (const patch of [{ evidence: [] }, { methodVersion: 2 }, { checkId: "button" }, { goalId: "other" },
  { status: "unverified" }, { status: "failed" }, { artifactHash: "b".repeat(64) }])
  expect(c.delivery, { ...verified, checks: [{ ...checks[0], ...patch }, checks[1]] }, false);
expect(c.delivery, { ...verified, status: "trial", checks: [checks[0], { ...checks[1], status: "unverified" }] });
expect(c.delivery, { ...verified, status: "trial", checks: [checks[0], { ...checks[1], status: "failed" }] }, false);
expect(c.delivery, { ...verified, status: "blocked", proposalId: "p1" }, false);
const metric = { requestId: "r8", spanId: "span1", stage: "model", outcome: "ok",
  durationMs: 300, inputTokens: null, outputTokens: null };
expect(c.metric, metric);
expect(c.metric, { ...metric, raw: "text" }, false);
expect(c.metric, { ...metric, durationMs: -1 }, false);
console.log("PASS 目标与必检项、产物一致性、待试用和统计白名单");
console.log(count, "schema cases");

// Check the historical sample's accounting, not whether a future implementation repeats the old failures.
const baseline = JSON.parse(raw);
const calls = baseline.workspace.flatMap(row => row.calls.filter(c => c.phase === "end"));
calls.push(baseline.pilot);
assert.equal(calls.length, baseline.usage.requests);
for (const key of ["inputTokens", "outputTokens"])
  assert.equal(calls.reduce((n, call) => n + call[key], 0), baseline.usage[key]);
assert.deepEqual(baseline.offline.language.map(row => row.id), ["B01", "B02", "B03", "B04", "B05", "B06"]);
assert.deepEqual(baseline.workspace.map(row => row.id), ["B07", "B08"]);
for (const row of baseline.offline.browserMs) {
  assert.ok(row.length === 4 && Math.abs(row[0] + row[1] + row[2] - row[3]) <= 2);
}
console.log("PASS 冻结样本编号、计时与调用用量核对");
