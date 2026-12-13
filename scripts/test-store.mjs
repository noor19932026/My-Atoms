import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// 独立的存储层测试。仅使用合成的文件和产物，不运行生成代码。
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-store-"));
const store = await import("../src/lib/store.ts");
const pid = store.uid("p_");
const slug = store.uid("");
const project = () => store.getProjectBySlug(slug);
const draft = { status: "draft", spec: null, name: "测试", prompt: "测试", createdAt: Date.now(), updatedAt: Date.now() };
store.createProject("owner", { ...draft, id: pid, slug });
function candidate() {
  return {
    id: store.uid("run_"), projectId: pid, baseVersionId: project().draftVersionId,
    status: "queued", mode: "iterate", credits: 0, heartbeatAt: Date.now(),
    prompt: "测试", phase: "queued", startedAt: Date.now(),
  };
}
const spec = { appName: "测试", tagline: "测试", accent: "#123456", collections: [], pages: [] };
const commit = run => store.commitVersion(run, "测试", spec, { "src/main.tsx": "1" },
  { js: "1", css: "", ms: 1, hash: "fixture" });
function begin() {
  const run = candidate();
  store.beginRun(run);
  store.progress(run.id, "verifying", "test");
  return run;
}
const stale = candidate();
commit(begin());
assert.throws(() => store.beginRun(stale));
const original = project().draftVersionId;
const live = store.publish(pid, original, null);
const balance = store.getBalance("owner");
for (const status of ["failed", "cancelled"]) {
  const run = begin();
  assert.throws(() => store.beginRun(candidate()));
  assert.equal(store.stopRun(run.id, status), true);
  assert.equal(store.stopRun(run.id, status), false);
  assert.throws(() => commit(run));
  assert.equal(store.getEvents(run.id).filter(e => e.type === "run.done").length, 1);
  assert.equal(project().draftVersionId, original);
  assert.equal(store.getBalance("owner"), balance);
}
console.log("PASS 并发拒绝、取消、迟到的提交、失败保护和积分");
for (let i = 0; i < 31; i++) commit(begin());
assert.equal(store.listVersions(pid).length, 32);
assert.equal(project().publishedVersionId, original);
const version = store.getVersion(pid, original);
assert.equal(store.getArtifact(pid, version.artifactHash).js, "1");
const db = new DatabaseSync(join(process.env.ATOMS_DATA_DIR, "platform.sqlite"));
db.prepare("UPDATE artifacts SET body=? WHERE pid=?").run("{}", pid);
assert.equal(store.getArtifact(pid, version.artifactHash), null);
assert.equal(store.publish(pid, original, live.deploymentId), null);
assert.equal(project().deploymentId, live.deploymentId);
db.close();
console.log("PASS 32 个版本保留线上快照，损坏制品拒绝发布");


// 在确认任务入队与最终版本提交之间模拟一次真实预览数据写入。
const reviewPid = store.uid("p_");
const reviewSpec = {
  ...spec, appName: "变更保护", pages: [], collections: [
    { name: "items", label: "记录", fields: [{ name: "enabled", label: "启用", type: "boolean" }] },
  ],
};
store.createProject("owner", { ...draft, id: reviewPid, slug: store.uid("") });
const first = { ...candidate(), projectId: reviewPid, mode: "create", baseVersionId: undefined };
store.beginRun(first);
store.progress(first.id, "verifying", "test");
const reviewArtifact = { js: "1", css: "", ms: 1, hash: "test" };
store.commitVersion(first, "基线", reviewSpec, {}, reviewArtifact);
const baseVersionId = store.listVersions(reviewPid)[0].id;
const previewToken = store.issueGrant(reviewPid, "owner", "preview", baseVersionId);
const insert = (id) => store.withRecords(reviewPid, previewToken, "items", (sql, subject) => {
  sql.prepare("INSERT INTO records VALUES(?,?,?,?)").run(subject, "items", id, JSON.stringify({ data: { enabled: false } }));
  return new Response();
});
insert("1");
const candidateSpec = { ...reviewSpec, collections: [] };
const review = store.saveReview(reviewPid, {
  baseVersionId, spec: candidateSpec, prompt: "移除字段", source: "rules", model: "test", unchanged: [],
  changes: [{ area: "items", label: "enabled", before: "布尔", risk: { collection: "items", field: "enabled", check: "filled" } }],
});
assert.equal(review.impacts[0].count, 1, "false 也属于有值");
const attempt = { ...candidate(), projectId: reviewPid, baseVersionId, proposalId: review.id };
store.beginRun(attempt);
store.progress(attempt.id, "verifying", "test");
const originalBalance = store.getBalance("owner");
insert("2");
assert.throws(() => store.commitVersion(attempt, "过期候选", candidateSpec, {}, reviewArtifact), store.OutdatedImpact);
store.stopRun(attempt.id, "failed", "已过期");
assert.equal(store.listVersions(reviewPid).length, 1);
assert.equal(store.getBalance("owner"), originalBalance);
console.log("PASS 提交时再次核对风险统计，保留旧版本和积分");
