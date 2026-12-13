import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// 永远只在本脚本新建的临时库中注入故障。
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-lifecycle-"));
process.env.ATOMS_CONCURRENCY = "1";
const store = await import("../src/lib/store.ts");
const owner = "owner";
const now = Date.now();
const project = { id: "p_first", name: "预约", slug: "fitness", status: "draft", spec: null,
  prompt: "健身房预约系统", createdAt: now, updatedAt: now };
const pid = project.id;
const first = { owner, project };
const task = (id, version) => ({
  id, projectId: pid, status: "queued", phase: "queued", prompt: "预约", startedAt: now,
  mode: version ? "iterate" : "create", baseVersionId: version, heartbeatAt: now, credits: 0,
  costUsd: 0, repairRound: 0, cancelRequested: false, model: "test",
});
const get = () => store.ownedProject(owner, pid);
assert.equal(get(), null);
const db = new DatabaseSync(join(process.env.ATOMS_DATA_DIR, "platform.sqlite"));
function count(table) {
  return db.prepare("SELECT count(*) AS n FROM " + table).get().n;
}
function fault(table) {
  db.exec("CREATE TRIGGER block_insert BEFORE INSERT ON " + table + " BEGIN SELECT RAISE(ABORT, 'test failure'); END");
}
for (const table of ["runs", "events"]) {
  fault(table);
  assert.throws(() => store.beginRun(task("broken"), first), /test failure/);
  for (const name of ["projects", "runs", "events"]) assert.equal(count(name), 0);
  db.exec("DROP TRIGGER block_insert");
}
const run = task("initial");
store.beginRun(run, first);
assert.equal(store.getEvents(run.id)[0].data.status, "queued");
assert.throws(() => store.progress(run.id, "implementing", "skip"));
assert.throws(() => store.progress(run.id, "planning", "bad", [["run.done", {}]]));
assert.equal(store.getRun(run.id).status, "queued");
const verify = id => {
  for (const phase of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(id, phase, phase);
};
verify(run.id);
assert.throws(() => store.progress(run.id, "planning", "back"));
const spec = { appName: "会员", tagline: "测试", accent: "#123456", pages: [],
  collections: [{ name: "members", label: "会员", fields: [{ name: "phone", label: "手机号", type: "text" }] }] };
const files = { "src/main.tsx": "1" };
const artifact = { js: "1", css: "", ms: 1, hash: store.digest(JSON.stringify(files)) };
const commit = (r, target = spec) => store.commitVersion(r, "版本", target, files, artifact);
commit(run);
assert.throws(() => commit(run));
assert.throws(() => store.progress(run.id, "repairing", "late"));
assert.equal(store.stopRun(run.id, "cancelled"), false);
const v1 = get().draftVersionId;
const live = store.publish(pid, v1, null);
const balance = store.getBalance(owner);
assert.equal(count("versions"), 1);
assert.equal(balance, 96);
console.log("PASS 首次项目、入队和首事件同时提交或回滚，拒绝状态跳跃、重复结算与终态回退");

const abandoned = task("abandoned", v1);
store.beginRun(abandoned);
verify(abandoned.id);
db.prepare("UPDATE runs SET heartbeat_ms=? WHERE id=?").run(now - 180_000, abandoned.id);
assert.throws(() => commit(abandoned));
const reopened = await import("../src/lib/store.ts?restart");
assert.equal(reopened.getRun(abandoned.id).status, "failed");
reopened.recoverExpiredRuns();
const done = id => store.getEvents(id).filter(e => e.type === "run.done");
assert.equal(done(abandoned.id).length, 1);
assert.throws(() => commit(abandoned));
const failed = task("failed", v1);
store.beginRun(failed);
fault("diagnostics");
assert.equal(store.stopRun(failed.id, "failed", "生成中断"), true);
assert.equal(done(failed.id).length, 1);
db.exec("DROP TRIGGER block_insert");
console.log("PASS 重启回收过期租约一次，拒绝迟到提交，诊断表异常不阻断终态");

const protect = () => {
  const pending = store.changeProtection(pid, 0, { action: "propose", baseVersionId: v1, prompt: "保留会员手机号",
    rules: [{ id: "temporary", collection: "members", field: "phone", kind: "exists", label: "保留会员手机号" }] });
  return store.changeProtection(pid, 0, { action: "confirm", pendingId: pending.pending.id });
};
const race = task("in-flight", v1);
store.beginRun(race);
verify(race.id);
const rules = protect();
assert.equal(rules.revision, 1);
assert.throws(() => commit(race), store.ProtectionError);
assert.equal(store.stopRun(race.id, "failed"), true);
assert.throws(() => store.beginRun(task("stale", v1)), store.ProtectionError);
const blocked = { ...task("blocked", v1), ruleRevision: 1 };
store.beginRun(blocked);
verify(blocked.id);
assert.throws(() => commit(blocked, { ...spec, collections: [] }), store.ProtectionError);
store.stopRun(blocked.id, "cancelled");
process.env.ATOMS_DISABLE_PROTECTION = "1";
assert.throws(() => store.publish(pid, v1, live.deploymentId, 1), store.ProtectionError);
assert.deepEqual(reopened.protection(pid), rules);
assert.equal(get().draftVersionId, v1);
assert.equal(get().deploymentId, live.deploymentId);
assert.equal(store.getBalance(owner), balance);
assert.equal(count("versions"), 1);
assert.equal(count("deployments"), 1);
assert.equal(count("rule_changes"), 1);
db.close();
console.log("PASS A2-04 构建中新增规则、旧修订和关闭保护均阻止写入，版本、部署和积分不变");
