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
store.createProject("owner", { id: pid, slug, status: "draft", spec: null });
function candidate() {
  return {
    id: store.uid("run_"), projectId: pid, baseVersionId: project().draftVersionId,
    status: "queued", mode: "iterate", credits: 0, heartbeatAt: Date.now(),
  };
}
const spec = { appName: "测试", collections: [], pages: [] };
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
