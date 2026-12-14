import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { isolated, seed } from "./test-p04-fixtures.mjs";

const hook = registerHooks({ resolve(name, context, next) {
  if (context.parentURL?.includes("/src/lib/") && name.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(name))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, context);
} });
const { replayRecordConstraint } = await import("../src/lib/debug/record-replay.ts");
hook.deregister();
const env = await isolated();
const { spec, artifact, scope, saved } = await seed(env, "data");
const prompt = "无法保存。只把备注改为选填。";
const field = env.replay.verifyOffline({ before: spec, feedback: prompt, observations: [] }).field;
const signal = new AbortController().signal;
const rejected = await replayRecordConstraint(spec, artifact, field, signal);
assert.equal(rejected?.checks[0]?.status, "failed");
assert.equal(rejected?.evidence[0]?.code, "record.required");

const candidate = structuredClone(spec);
candidate.collections[0].fields.find(row => row.name === field.name).required = false;
const newFiles = env.codegen.generateApp(candidate);
const newArtifact = await env.builder.buildProject(newFiles);
const accepted = await replayRecordConstraint(candidate, newArtifact, field, signal);
assert.equal(accepted?.checks[0]?.status, "passed");
assert.equal(accepted?.evidence[0]?.code, "record.readback");
assert.equal(env.store.listVersions(scope.pid).length, 1);
assert.equal(env.store.pendingReview(scope.pid), null);
assert.equal(await replayRecordConstraint(candidate, newArtifact, { ...field, name: "unknown" }, signal), null);
await assert.rejects(replayRecordConstraint(candidate, newArtifact, field, AbortSignal.abort()), { name: "AbortError" });
console.log("PASS 真实临时记录接口复验、独立读回、无版本写入及取消");

const plan = env.planner.validatePlan({ goal: "保存后读回", viewport: "desktop",
  steps: [{ action: "click", target: "当前页面没有的快捷保存" }],
  checks: [{ id: "persisted", title: "读回", target: "@row", assert: "persisted",
    expected: "隔离用记录", role: "goal", required: true, after: 1 }],
});
const cmd = { mode: "repair", baseVersionId: saved.draftVersionId, requestId: env.store.uid("req_"), prompt };
const { ticket, job } = env.jobs.enqueue(scope, cmd, prompt);
assert.ok(ticket);
await env.debug.runDebug(ticket, job, cmd.mode, undefined, {
  plan: async () => plan, check: env.qa.runChecks,
  alternate: env.replay.verifyOffline, recordReplay: replayRecordConstraint,
  revise: async () => candidate,
});
const report = env.jobs.getJob(scope, job.id);
assert.equal(report.status, "needs_review");
assert.equal(report.diagnosis.reproduction, "unverified");
assert.ok(report.diagnosis.evidence.some(row => row.code === "record.required"));
assert.ok(report.attempts[0].evidence.some(row => row.code === "record.readback"));
assert.equal(env.store.listVersions(scope.pid).length, 1);
assert.equal(env.store.pendingReview(scope.pid), null);
console.log("PASS 浏览器无复现结果时完成底层接口复测，页面保持待验证");
