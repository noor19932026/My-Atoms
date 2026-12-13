// Node 24: node scripts/test-extensions.mjs。只使用测试替身，不启动应用或访问磁盘数据。
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { createRegistry } from "../src/lib/extensions/registry.ts";
import { createRunner } from "../src/lib/extensions/runner.ts";

const call = { requestId: "request-1", projectId: "demo", baseVersionId: "v1", runId: "run-1" };
const input = {
  changes: [{ collection: "members", field: "birthday", attribute: "add", after: "date" }],
  candidate: {
    appName: "预约", tagline: "", accent: "#119977", pages: [],
    collections: [{ name: "members", label: "会员", fields: [{ name: "birthday", label: "生日", type: "date" }] }],
  },
};
const pass = () => ({
  decision: "pass", code: "matched", message: "目标符合要求",
  targets: [{ collection: "members", field: "birthday" }], evidence: { field: "birthday" },
});
const block = () => ({ decision: "block", code: "protected", message: "受保护的字段" });
const required = [{ operation: "iterate", stage: "afterPlan", ids: ["guard"] }];
const checker = (id = "guard", check = pass) => ({
  extension: { id, apiVersion: 1, kind: "check", stages: ["afterPlan"], capabilities: ["changes"], check },
  operations: ["iterate"], grants: ["changes"],
  validatePass: (result, view) => result.evidence?.field === view.changes[0].field &&
    result.targets?.[0].collection === view.changes[0].collection,
});
const tool = (execute, id = "version-compare") => ({
  extension: {
    id, apiVersion: 1, kind: "tool", command: "compare", resultKind: "comparison", capabilities: ["snapshots"], execute,
  },
  grants: ["snapshots"],
});
const observer = (id, handle) => ({
  extension: { id, apiVersion: 1, kind: "observer", events: ["afterCommit"], capabilities: ["event"], handle },
  grants: ["event"],
});
const runner = (bindings, policy = required) => createRunner(createRegistry(bindings, policy), () => false);
const run = (engine, host = call, view = input) => engine.runChecks("afterPlan", "iterate", host, view);
const snapshot = { id: "v1", projectId: "demo", spec: input.candidate, files: {}, prompt: "private" };
const snapshots = { from: snapshot, to: { ...snapshot, id: "v2" } };
const comparison = () => ({ kind: "comparison", data: { changes: [], unchanged: [], files: [] } });

async function registration() {
  const order = [];
  const ordered = (id, priority) => ({
    ...checker(id, async () => {
      order.push(id + "+");
      await sleep(1);
      order.push(id + "-");
      return pass();
    }), order: priority,
  });
  const bindings = [ordered("z", 2), ordered("guard", 1), ordered("a", 2)];
  const expected = ["guard+", "guard-", "a+", "a-", "z+", "z-"];
  for (const config of [bindings, [...bindings].reverse()]) {
    order.length = 0;
    const engine = runner(config);
    const report = await run(engine, { ...call, required: [], modules: ["z"] });
    assert.equal(report.ok, true);
    assert.deepEqual(order, expected);
    assert.deepEqual(report.steps.map(s => s.id), ["guard", "a", "z"]);
    assert.deepEqual(await engine.runChecks("beforeBuild", "create", call, {}), { ok: true, steps: [] });
  }
  const base = checker();
  const invalid = changes => ({ ...base, extension: { ...base.extension, ...changes } });
  assert.throws(() => runner([base, checker()]), /模块 ID/);
  assert.throws(() => runner([tool(pass), { ...tool(pass, "disabled"), enabled: false }]), /工具命令/);
  assert.throws(() => runner([invalid({ apiVersion: 2 })]), /接口版本/);
  assert.throws(() => runner([invalid({ stages: ["untrusted"] })]), /stages/);
  assert.throws(() => runner([{ ...base, timeoutMs: 0 }]), /执行配置/);
  assert.throws(() => runner([invalid({ capabilities: ["candidate"] })]), /capabilities/);
  assert.throws(() => runner([{ ...base, grants: ["db"] }]), /grants/);
  assert.throws(() => runner([{ ...base, validatePass: undefined }]), /证据校验/);
  assert.throws(() => runner([base], [...required, ...required]), /必检清单/);
  assert.throws(() => runner([base], [{ ...required[0], stage: "fake" }]), /必检清单/);
  const original = checker();
  const policy = structuredClone(required);
  const engine = runner([original], policy);
  original.extension.check = block;
  original.extension.stages.length = 0;
  policy[0].ids.push("missing");
  assert.ok((await run(engine)).ok, "装配后修改原配置不应影响注册表");
  console.log("PASS E01 反转清单仍串行执行", order.join(" → "), "注册冲突和越权声明均拒绝");
}

async function contracts() {
  const seen = [];
  const source = structuredClone(input);
  const probe = checker("guard", (ctx, view) => {
    seen.push({ ctx, view });
    assert.ok(Object.isFrozen(ctx) && Object.isFrozen(view.changes[0]));
    assert.throws(() => { view.changes[0].field = "phone"; }, TypeError);
    assert.throws(() => { view.candidate.collections[0].fields.push({}); }, TypeError);
    return pass();
  });
  probe.extension.capabilities.push("candidate");
  probe.grants.push("candidate");
  const restricted = checker("second", (ctx, view) => {
    assert.deepEqual(Object.keys(view), ["changes"]);
    assert.notEqual(seen[0].view.changes, view.changes);
    return pass();
  });
  const original = runner([probe, restricted]);
  const report = await run(original, {
    ...call, db: {}, cookie: "private", secret: "private", store: { publish() {} }, headers: {},
  }, {
    ...source, records: ["private"],
    candidate: { ...source.candidate, token: "private" },
    changes: [{ ...source.changes[0], raw: "private" }],
  });
  assert.equal(report.ok, true);
  assert.deepEqual(seen[0].view, input);
  assert.deepEqual(Object.keys(seen[0].ctx).sort(),
    [...Object.keys(call), "operation", "stage", "signal", "remainingMs"].sort());
  assert.deepEqual(source, input);
  assert.ok(!Object.isFrozen(source.candidate.collections));
  // 候选在宿主侧变化时，后一个模块也只能看到本次调用开始时的快照。
  const executing = run(original, call, source);
  source.changes[0].field = "phone";
  assert.equal((await executing).ok, true);
  assert.equal(seen[1].view.changes[0].field, "birthday");
  const next = runner([checker("guard", block), restricted]);
  const denied = await run(next);
  assert.equal(denied.code, "blocked");
  assert.equal(denied.steps.length, 1);
  assert.equal(denied.steps[0].result.code, "protected");
  assert.equal((await run(original, call, {})).code, "invalid_input");
  console.log("PASS E02 guard 同 ID 替换 pass → block，只读投影与原始候选互相独立");
}

async function mandatory() {
  const state = { draft: "v1", deployment: "live-1", credits: 96 };
  const before = { ...state };
  const codes = [];
  // 这里只模拟宿主根据报告决定能否写入，真实事务留给 A1。
  async function reject(engine, expected, host = call) {
    const report = await run(engine, host);
    if (report.ok) Object.assign(state, { draft: "v2", credits: 94.5 });
    assert.equal(report.ok, false);
    assert.equal(report.code, expected);
    assert.ok(!JSON.stringify(report).includes("private"));
    assert.deepEqual(state, before);
    codes.push(expected);
  }
  await reject(runner([checker("guard", block)]), "blocked");
  const missing = runner([tool(comparison)]);
  await reject(missing, "missing", { ...call, required: [] });
  assert.equal((await missing.executeTool("compare", call, { snapshots })).ok, true);
  assert.equal((await missing.runChecks("beforePublish", "publish", call, {})).ok, true);
  await reject(runner([{ ...checker(), enabled: false }]), "missing");
  await reject(runner([{ ...checker(), operations: ["create"] }]), "missing");
  await reject(runner([checker("guard", () => { throw new Error("private"); })]), "exception");
  for (const bad of [null, { ...pass(), decision: "skip" }, { ...pass(), id: "another" },
    { ...pass(), evidence: undefined }, { ...pass(), evidence: { field: "birthday", invalid: new Map() } },
    { ...pass(), targets: [{ collection: "bookings" }] }]) {
    await reject(runner([checker("guard", () => bad)]), "invalid_result");
  }
  const never = () => new Promise(() => {});
  await reject(runner([{ ...checker("guard", never), timeoutMs: 20 }]), "timeout");
  await reject(runner([checker("guard", never)]), "timeout", { ...call, deadlineAt: Date.now() + 25 });
  let started = false;
  const stopped = runner([checker("guard", () => { started = true; return pass(); })]);
  const cancelled = new AbortController();
  cancelled.abort();
  await reject(stopped, "cancelled", { ...call, signal: cancelled.signal });
  await reject(stopped, "timeout", { ...call, deadlineAt: Date.now() - 1 });
  assert.ok(!started);
  const abort = new AbortController();
  let release, signal;
  const delayed = runner([checker("guard", ctx => {
    signal = ctx.signal;
    return new Promise(resolve => { release = resolve; });
  })]);
  const waiting = reject(delayed, "cancelled", { ...call, signal: abort.signal });
  abort.abort("private");
  await waiting;
  assert.ok(signal.aborted && signal !== abort.signal && signal.reason !== "private");
  release(pass());
  await sleep(0);
  assert.deepEqual(state, before);
  assert.equal((await run(runner([checker()]))).ok, true, "新请求不受前一请求取消影响");
  console.log("PASS E03", [...new Set(codes)].join(", "), "写入前后", before, state);
}

async function isolation() {
  let writing = false;
  const trace = [];
  const compare = tool((ctx, view) => {
    trace.push("compare");
    assert.ok(!writing && Object.isFrozen(view.snapshots.from.files));
    assert.equal(view.snapshots.from.prompt, undefined);
    return comparison();
  });
  const emit = { eventId: "e-1", type: "afterCommit", projectId: "demo", runId: "run-1",
    occurredAt: Date.now(), payload: { code: "ready", cookie: "private" } };
  const bindings = [
    checker("guard", () => { trace.push("check"); return pass(); }), compare,
    observer("a", () => { trace.push("observer-fail"); throw new Error("private"); }),
    observer("b", async (ctx, event) => {
      trace.push("observer-ok");
      assert.ok(!writing && Object.isFrozen(event.payload));
      assert.deepEqual(event.payload, { code: "ready" });
      await sleep(1);
      return { code: "saved", evidence: "完成", action: "查看预览" };
    }),
  ];
  const registry = createRegistry(bindings, required);
  const engine = createRunner(registry, () => writing);
  const off = runner([{ ...compare, enabled: false }], []);
  assert.equal((await off.executeTool("compare", call, { snapshots })).code, "disabled");
  assert.equal((await engine.executeTool("unknown", call, {})).code, "disabled");
  assert.deepEqual(registry.commands, ["compare"]);
  assert.equal((await engine.executeTool("compare", call, { snapshots })).ok, true);
  assert.equal((await engine.executeTool("compare", { ...call, projectId: "other" }, { snapshots })).code, "invalid_input");
  const badTool = runner([tool(() => ({ kind: "guidance", data: { text: "private" } }))], []);
  assert.equal((await badTool.executeTool("compare", call, { snapshots })).code, "invalid_result");
  const failed = runner([tool(() => ({ code: "no_version", message: "版本已变化" }))], []);
  assert.deepEqual(await failed.executeTool("compare", call, { snapshots }),
    { ok: false, code: "no_version", message: "版本已变化" });
  const state = { draft: "v1", deployment: "live-1", credits: 96 };
  const report = await run(engine);
  assert.ok(report.ok);
  writing = true;
  trace.push("begin");
  assert.equal((await run(engine)).code, "transaction");
  assert.equal((await engine.executeTool("compare", call, { snapshots })).code, "transaction");
  await assert.rejects(engine.notify(call, emit), /事务/);
  state.draft = "v2";
  state.credits -= 1.5;
  trace.push("commit");
  writing = false;

  const [first, duplicate] = await Promise.all([engine.notify(call, emit), engine.notify(call, emit)]);
  assert.equal(first[0].code, "exception");
  assert.equal(first[1].result.code, "saved");
  assert.ok(!JSON.stringify(first).includes("private"));
  assert.deepEqual(duplicate, []);
  assert.deepEqual(await engine.notify({ ...call, requestId: "reconnect" }, emit), []);
  assert.deepEqual(trace, ["compare", "check", "begin", "commit", "observer-fail", "observer-ok"]);
  assert.deepEqual(state, { draft: "v2", deployment: "live-1", credits: 94.5 });
  console.log("PASS E04", trace.join(" → "), "并发与重放去重，已提交状态", state);
  await assert.rejects(engine.notify(call, { ...emit, projectId: "foreign" }), /上下文/);
  const another = { ...call, projectId: "other" };
  assert.equal((await engine.notify(another, { ...emit, projectId: another.projectId })).length, 2);
  const unreliable = runner([
    { ...observer("a", () => new Promise(() => {})), timeoutMs: 20 },
    observer("b", () => ({ code: "unsafe", evidence: "x", action: "x", extra: "private" })),
    observer("c", () => undefined),
  ], []);
  const results = await unreliable.notify(call, emit);
  assert.deepEqual(results.map(r => r.ok ? "pass" : r.code), ["timeout", "invalid_result", "pass"]);
  assert.ok(!JSON.stringify(results).includes("private"));
}

await registration();
await contracts();
await mandatory();
await isolation();
