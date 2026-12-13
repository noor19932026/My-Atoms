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
function verify(id) {
  for (const status of ["planning", "scaffolding", "implementing", "verifying"]) {
    store.progress(id, status, "test");
  }
}
function begin() {
  const run = candidate();
  store.beginRun(run);
  verify(run.id);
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
verify(first.id);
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
verify(attempt.id);
const originalBalance = store.getBalance("owner");
insert("2");
assert.throws(() => store.commitVersion(attempt, "过期候选", candidateSpec, {}, reviewArtifact), store.OutdatedImpact);
store.stopRun(attempt.id, "failed", "已过期");
assert.equal(store.listVersions(reviewPid).length, 1);
assert.equal(store.getBalance("owner"), originalBalance);
console.log("PASS 提交时再次核对风险统计，保留旧版本和积分");

// 仅检查存储事务。这里不调用或替换模型，也不将数据库夹具作为应用验收。
const current = store.ownedProject("owner", reviewPid);
const lastRun = store.listRuns(reviewPid).at(-1);
const context = { baseVersionId, lastRunId: lastRun.id };
const note = { id: store.uid("msg_"), kind: "clarify", ts: Date.now(), prompt: "调整字段", text: "选择模块",
  choices: ["记录"], baseVersionId, basedOnProposal: null, basedOnRun: lastRun.id };
const lease = store.beginWebPreparation(reviewPid, baseVersionId);
assert.ok(lease);
assert.equal(store.beginWebPreparation(reviewPid, baseVersionId), null);
store.saveDiscussion(reviewPid, note, lease, context);
assert.throws(() => store.saveDiscussion(reviewPid, note, lease, context), store.StaleReview);
assert.equal(store.currentClarification(current, note, lastRun).id, note.id);
assert.equal(store.currentClarification(current, { ...note, basedOnRun: first.id }, lastRun), undefined);
assert.equal(store.currentClarification(current, { ...note, baseVersionId: "expired" }, lastRun), undefined);
const afterQuestion = { ...context, lastExchangeId: note.id };
store.finishWebPreparation(lease);
assert.throws(() => store.saveDiscussion(reviewPid, note, lease, afterQuestion), store.StaleReview);
const nextLease = store.beginWebPreparation(reviewPid, baseVersionId);
const reviewData = { baseVersionId, spec: reviewSpec, prompt: "调整字段", source: "rules", model: "test",
  changes: [{ area: "items", label: "enabled", after: "可选" }], unchanged: [] };
const answered = { ...note, id: store.uid("msg_"), choices: undefined, kind: "answer", replyTo: note.id };
const guard = { ...afterQuestion, answer: answered };
const pending = store.saveReview(reviewPid, reviewData, undefined, nextLease, guard);
assert.throws(() => store.saveReview(reviewPid, reviewData, undefined, nextLease, guard), store.StaleReview);
assert.equal(store.listExchanges(reviewPid).filter(e => e.id === answered.id).length, 1);
assert.equal(store.currentClarification(current, note, lastRun), undefined);
store.finishWebPreparation(nextLease);
const followup = { ...note, id: store.uid("msg_"), basedOnProposal: pending.id };
store.saveExchange(reviewPid, followup);
assert.equal(store.currentClarification(current, followup, lastRun).id, followup.id);
assert.throws(() => store.beginRun({ ...candidate(), projectId: reviewPid, baseVersionId, proposalId: pending.id }), store.StaleReview);
assert.throws(() => store.saveReview(reviewPid, reviewData, pending.id), store.StaleReview);
const waiting = store.beginWebPreparation(reviewPid, baseVersionId);
store.cancelReview(reviewPid, pending.id);
assert.throws(() => store.saveDiscussion(reviewPid, note, waiting,
  { ...context, pendingId: pending.id, lastExchangeId: followup.id }), store.StaleReview);
store.finishWebPreparation(waiting);
assert.equal(store.listVersions(reviewPid).length, 1);
assert.equal(store.pendingReview(reviewPid), null);
console.log("PASS 现有项目追问绑定任务与草稿，拒绝并发、重复和过期回答，提案与答复同一事务保存");

// 仅验证本地准入逻辑，不请求模型服务。模拟仍带旧环境变量的安装。
process.env.ATOMS_MODEL_CALLS_PER_DAY = "1";
process.env.ATOMS_REQUESTS_PER_MINUTE = "1";
for (let n = 0; n < 125; n++) assert.equal(store.reserveRequest("volume", true), null);
assert.equal(store.reserveRequest("volume", false), null);
assert.match(store.reserveRequest("volume", false), /频繁/);
assert.equal(store.reserveRequest("volume", true), null);
assert.match(store.reserveRequest("volume", true, lease), /超时/);
assert.match(store.reserveRequest("volume", true, first.id), /停止/);
console.log("PASS 超过旧每日及分钟阈值仍允许模型调用，非模型计数独立，过期任务仍被拒绝");
