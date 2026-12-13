// Offline presentation contracts only. No generation, project writes or browser verdicts.
import assert from "node:assert/strict";
import { candidateState, appliedState } from "../src/components/acceptance/repair.ts";
import { inProgress, interrupted, outcome, repairDraft } from "../src/components/acceptance/report.ts";

const legacy = { verification: "重新输入并观察，已验证", cause: "编译通过" };
for (const replay of [undefined, null, {}, { status: "passed", detail: " " },
  { status: "needs_review", detail: "仅通过基础检查" }, { status: "other", detail: "已验证" }]) {
  const state = candidateState({ ...legacy, replay });
  assert.equal(state.verified, false);
  assert.equal(state.label, "候选待复测");
}
const verified = candidateState({ ...legacy, replay: { status: "passed", detail: "原异常操作已复测" } });
assert.equal(verified.label, "候选已验证");
assert.equal(verified.detail, "原异常操作已复测");
console.log("PASS 候选仅采信明确的复测状态和非空证据，兼容旧版提案");

const marker = "修复已应用 · 已验证";
const pending = "修复已应用 · 待复测";
const run = { mode: "iterate", status: "ready", summary: marker + "\r\n复测记录" };
assert.equal(appliedState(run, "").detail, "复测记录");
assert.equal(appliedState(run, "").label, marker);
assert.equal(appliedState({ ...run, summary: undefined }, marker).label, pending);
for (const summary of ["修复方案已应用到新草稿，编译通过。请在预览中复测。\n已验证", pending + "\n" + marker]) {
  assert.equal(appliedState({ ...run, summary }, "").label, pending);
}
for (const other of [{ mode: "restore" }, { mode: "create" }, { status: "failed" }, { status: "cancelled" },
  { status: "verifying" }, { summary: "已修改应用\n" + marker }]) {
  assert.equal(appliedState({ ...run, ...other }, marker), null);
}
console.log("PASS 仅已完成的修改任务可展示应用结果，历史编译记录和自由文本不能冒充复测");

for (const status of ["timed_out", "superseded"]) {
  for (const result of ["pending", "skipped", "passed", "failed"]) {
    const report = { status, checks: [{ id: "json", title: "JSON", status: result }] };
    assert.equal(inProgress(report), false);
    assert.equal(interrupted(report), true);
    assert.equal(outcome(report), status);
    assert.equal(repairDraft(report, 2), "");
  }
}
assert.equal(outcome({ status: "passed", checks: [{ id: "json", status: "skipped" }] }), "needs_review");
assert.equal(outcome({ status: "passed", checks: [] }), "needs_review");
console.log("PASS 超时与失效均停止轮询，旧结果不计入通过，也不会带入修复需求");
