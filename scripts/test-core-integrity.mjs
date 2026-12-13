// 始终新建合成旧库，不访问项目目录或正在运行的服务。
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-core-"));
process.env.ATOMS_CONCURRENCY = "1";
process.env.ATOMS_REQUESTS_PER_MINUTE = "30";
const db = new DatabaseSync(join(process.env.ATOMS_DATA_DIR, "platform.sqlite"));
db.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY, slug TEXT UNIQUE, owner TEXT NOT NULL, body TEXT NOT NULL);
  CREATE TABLE runs(id TEXT PRIMARY KEY, pid TEXT REFERENCES projects(id), active INTEGER, body TEXT NOT NULL);`);
const now = Date.now();
function project(id, owner) {
  const p = { id, slug: id, name: id, prompt: "测试", spec: null, status: "draft", createdAt: now, updatedAt: now };
  db.prepare("INSERT INTO projects VALUES(?,?,?,?)").run(id, id, owner, JSON.stringify(p));
  return p;
}
function task(p, id) {
  return { id, projectId: p.id, prompt: "相同的需求", mode: "create", status: "queued", phase: "queued",
    credits: 0, startedAt: now, heartbeatAt: now, costUsd: 0, repairRound: 0, cancelRequested: false, model: "test" };
}
const broken = project("p_broken", "alice");
const sibling = project("p_sibling", "alice");
const other = project("p_other", "bob");
const insert = db.prepare("INSERT INTO runs VALUES(?,?,?,?)");
const previous = { ...task(sibling, "prior"), status: "ready", finishedAt: now, credits: 1.5 };
insert.run(previous.id, sibling.id, 0, JSON.stringify(previous));
insert.run("malformed", broken.id, 1, "{");
insert.run("foreign", broken.id, 0, JSON.stringify({ ...task(other, "foreign"), credits: 90 }));
insert.run("active", other.id, 1, JSON.stringify(task(other, "active")));
const store = await import("../src/lib/store.ts");
assert.equal(store.getBalance("alice"), 98.5);
assert.equal(store.getBalance("bob"), 100);
assert.equal(store.getRun("foreign"), null);
assert.equal(store.getRun("malformed"), null);
assert.match(store.reserveRequest("alice", false), /正在处理/);
assert.equal(store.stopRun("active", "cancelled"), true);
assert.equal(store.reserveRequest("alice", false), null);
assert.equal(db.prepare("SELECT heartbeat_ms FROM runs WHERE id='active'").get().heartbeat_ms >= now, true);
assert.equal(db.prepare("SELECT body FROM runs WHERE id='malformed'").get().body, "{");
assert.throws(() => store.beginRun(task(broken, "blocked")), /记录损坏/);
console.log("PASS 旧库迁移保留积分与有效并发限制，异常任务不参与回填，不改原始记录");

const overwrite = db.prepare("UPDATE projects SET body=? WHERE id=?");
for (const raw of ["{", "null", "[]", JSON.stringify(other), JSON.stringify({ ...broken, name: {} }),
  JSON.stringify({ ...broken, spec: { collections: [null] } })]) {
  overwrite.run(raw, broken.id);
  assert.deepEqual(store.listProjects("alice"), [sibling]);
  assert.deepEqual(store.listProjects("bob"), [other]);
  assert.equal(store.ownedProject("alice", broken.id), null);
  assert.equal(store.getProjectBySlug(broken.slug), null);
  assert.equal(store.ownedProject("bob", sibling.id), null);
}
const damage = db.prepare("UPDATE runs SET body=? WHERE id=?");
damage.run("not json", previous.id);
assert.equal(store.getBalance("alice"), 98.5);
assert.deepEqual(store.listRuns(sibling.id), []);
assert.equal(store.getRun(previous.id), null);
// 第二个连接模拟重启。结构化统计不可因后续正文损坏而被再次回填成 0。
const reopened = await import("../src/lib/store.ts?reopened");
assert.equal(reopened.getBalance("alice"), 98.5);
const spec = { appName: "测试", tagline: "测试", accent: "#123456", collections: [], pages: [] };
const files = { "src/main.tsx": "1" };
const artifact = { js: "1", css: "", ms: 1, hash: store.digest(JSON.stringify(files)) };
function generate(p, id) {
  const run = task(p, id);
  store.beginRun(run);
  assert.match(store.reserveRequest("other", false), /正在处理/);
  assert.throws(() => store.progress(id, "ready", "done"));
  assert.throws(() => store.progress(id, "verifying", "test"));
  for (const status of ["planning", "scaffolding", "implementing", "verifying"]) {
    store.progress(id, status, "test");
  }
  store.commitVersion(run, "正常版本", spec, files, artifact);
  assert.equal(store.getRun(id).credits, 4);
  assert.equal(store.reserveRequest("other", false), null);
  return store.listVersions(p.id)[0];
}
const a = generate(sibling, "run_a");
const b = generate(other, "run_b");
assert.equal(store.getBalance("alice"), 94.5);
assert.equal(store.getBalance("bob"), 96);
assert.equal(store.getVersion(sibling.id, b.id), null);
assert.equal(store.getVersion(other.id, a.id), null);
assert.deepEqual(store.getFiles(store.ownedProject("bob", other.id)), files);
console.log("PASS 损坏项目与历史任务不阻断同作者或另一作者的读取、生成、计费");

const live = store.publish(sibling.id, a.id, null);
const mine = store.ownedProject("alice", sibling.id);
const { runId, ...legacySummary } = a;
db.prepare("UPDATE versions SET summary=? WHERE id=?").run(JSON.stringify(legacySummary), a.id);
assert.equal(store.listVersions(sibling.id)[0].runId, runId);
assert.equal(store.getVersion(sibling.id, a.id).runId, runId);
assert.equal(store.getDeployment(mine).runId, a.runId);
assert.equal(store.getDeployment({ ...mine, publishedVersionId: b.id }), null);
const note = { id: "note", ts: now, kind: "answer", prompt: "问答", text: "内容" };
store.saveExchange(sibling.id, note);
db.prepare("INSERT INTO exchanges VALUES(?,?)").run(sibling.id, "null");
db.prepare("INSERT INTO diagnostics VALUES(?,?,?)").run("diag", sibling.id, "{");
db.prepare("INSERT INTO events VALUES(?,?,?)").run(a.runId, 88, "{");
db.prepare("INSERT INTO events VALUES(?,?,?)").run(a.runId, 89, JSON.stringify({ seq: 1, type: "run.done", ts: now, data: {} }));
assert.deepEqual(store.listExchanges(sibling.id), [note]);
assert.deepEqual(store.diagnostics(sibling.id), []);
assert.equal(store.getEvents(a.runId).filter(e => e.type === "run.done").length, 1);
assert.deepEqual(store.getEvents(a.runId, 87), []);
const share = (p, owner, dep) => store.changeShare(p.id, owner, {
  action: "share", expectedRevision: null, expectedDeploymentId: dep.deploymentId, allowRemix: true,
  title: "演示", description: "", category: "工具", author: "测试",
});
const badEntry = share(sibling, "alice", live);
const goodEntry = share(other, "bob", store.publish(other.id, b.id, null));
for (const raw of ["{", "null", '{"title":[]}']) {
  db.prepare("UPDATE community_resources SET metadata=? WHERE id=?").run(raw, badEntry.id);
  assert.deepEqual(store.listResources(), [goodEntry]);
  assert.throws(() => store.getResource(badEntry.id), store.CommunityError);
  assert.throws(() => store.remixResource(badEntry.id, "bob", badEntry.revision, "copy"), store.CommunityError);
}
db.prepare("UPDATE versions SET summary=? WHERE id=?").run(JSON.stringify({ ...a, runId: b.runId }), a.id);
assert.deepEqual(store.listVersions(sibling.id), []);
assert.equal(store.publish(sibling.id, a.id, live.deploymentId), null);
assert.equal(store.ownedProject("alice", sibling.id).deploymentId, live.deploymentId);
assert.deepEqual(store.listVersions(other.id), [b]);
assert.deepEqual(store.getVersion(other.id, b.id).files, files);
console.log("PASS 异常事件与社区条目逐条隔离，拒绝错配版本和损坏快照，不影响其他作品");
db.close();
