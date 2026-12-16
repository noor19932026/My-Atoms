// D12. Storage and approval tests with actually compiled controlled fixtures in a temporary database.
// The trial status below means no browser behaviour has been asserted. No model or network is used.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { isolated, seed } from "./test-p04-fixtures.mjs";

Object.assign(process.env, { ATOMS_LLM_DISABLED: "1", ATOMS_SHARED_DEMO: "0", ATOMS_CONCURRENCY: "2" });
const env = await isolated();
const { store, orchestrator, web, builder, codegen } = env;
const task = { goals: ["更新标题"], preserve: ["保留操作"],
  criteria: [{ quote: "更新标题", type: "goal" }, { quote: "保留操作", type: "preserve" }] };
const prompt = "更新标题，保留操作";
const sql = fn => store.agentTransaction(fn);
async function create(kind) {
  const { saved, scope: { pid, owner }, spec } = await seed(env, kind);
  const base = saved.draftVersionId;
  const name = spec.appName + "修订";
  const next = { ...spec, appName: name, ...(spec.web && { web: { ...spec.web, title: name,
    css: spec.web.css + "\nmain{font-size:18px}" } }) };
  const files = next.web ? web.webFiles(next.web) : codegen.generateApp(next);
  const artifact = await (next.web ? web.buildWeb(files) : builder.buildProject(files));
  const built = { owner, files, artifact, task };
  const report = { outcome: "partial", digest: artifact.hash, message: "本项仅验证构建，尚未实测操作。" };
  const diff = await orchestrator.reviewCandidate(saved, next, 0);
  const draft = { ...diff, prompt, model: "offline-storage-fixture", source: "llm",
    baseVersionId: base, spec: next, verification: report };
  const save = (extra = {}, overrides = {}) =>
    store.saveReview(pid, { ...draft, ...extra }, undefined, undefined, undefined, { ...built, ...overrides });
  const current = () => store.ownedProject(owner, pid);
  const approve = candidate => orchestrator.startRun(current(), prompt, "iterate", { candidate });
  const entry = id => store.proposalEntry(pid, id).candidate;
  return { pid, owner, base, next, built, report, save, current, approve, entry };
}
async function finished(run) {
  for (let i = 0; i < 250; i++) {
    const latest = store.getRun(run.id);
    if (latest.finishedAt) {
      assert.equal(latest.status, "ready", latest.error);
      return;
    }
    await sleep(25);
  }
  assert.fail("隔离候选确认没有结束");
}

for (const kind of ["site", "data"]) {
  const { pid, base, built, report, save, current, approve, entry, next } = await create(kind);
  const old = store.publish(pid, base, null);
  assert.equal(old.versionId, base);
  const visitor = store.issueGrant(pid, "visitor", "live", old.deploymentId);
  const readLive = () => store.withRecords(pid, visitor, "books", (_db, subject) => subject);
  for (const invalid of [{ ...report, outcome: "failed" }, { ...report, digest: "wrong" },
    { ...report, outcome: "checked" }, { ...report, layout: { viewport: "desktop", size: "432x432" } },
    { ...report, checks: [{ id: "broken", status: "failed" }] }]) {
    assert.throws(() => save({ verification: invalid }), store.StaleReview);
  }
  assert.throws(() => save({}, { owner: "other" }), store.StaleReview);
  assert.throws(() => save({}, { files: {} }), store.StaleReview);
  assert.equal(store.pendingReview(pid), null);
  const preview = save();
  assert.deepEqual(preview.evidence, { state: "trial", source: "request", goals: task.goals, preserve: task.preserve });
  assert.equal("spec" in preview || "checksum" in preview || "fingerprint" in preview, false);
  const first = entry(preview.id);
  const refreshed = await orchestrator.reviseProposal(current(), first, false);
  assert.equal(refreshed.evidence.state, "trial");
  assert.notEqual(refreshed.id, preview.id);
  await assert.rejects(approve(first), store.StaleReview);
  const id = refreshed.id;
  const candidate = entry(id);
  const update = value => sql(db => db.prepare("UPDATE proposals SET body=? WHERE id=?").run(JSON.stringify(value), id));
  for (const patch of [{ prompt: "其他目标" }, { evidence: { ...candidate.evidence, goals: [] } },
    { evidence: undefined, verification: undefined }, { verification: { ...report, outcome: "checked" } },
    { verification: { ...report, checks: [] } }, { ruleRevision: 4 }]) {
    update({ ...candidate, ...patch });
    assert.equal(store.pendingReview(pid).evidence.state, "blocked");
    assert.throws(() => store.verifyReview(pid, candidate), store.StaleReview);
    await assert.rejects(approve(entry(id)), store.StaleReview);
    update(candidate);
  }
  const files = store.getVersion(pid, base).files;
  sql(db => db.prepare("UPDATE versions SET files=? WHERE id=?").run(JSON.stringify({ ...files,
    [Object.keys(files)[0]]: "invalid" }), base));
  await assert.rejects(approve(candidate), store.StaleReview);
  sql(db => db.prepare("UPDATE versions SET files=? WHERE id=?").run(JSON.stringify(files), base));
  assert.equal(store.listRuns(pid).length, 1);
  assert.equal(store.listVersions(pid).length, 1);
  for (const key of ["js", "css"]) assert.throws(() => store.verifyReview(pid, candidate,
    { ...built, artifact: { ...built.artifact, [key]: built.artifact[key] + " " } }), store.StaleReview);
  assert.throws(() => store.verifyReview(pid, candidate, { ...built, artifact: {
    ...built.artifact, previewMap: { files: ["other.tsx"], lines: {} },
  } }), store.StaleReview);
  store.verifyReview(pid, candidate, built);
  const [left, right] = await Promise.all([approve(candidate), approve(candidate)]);
  assert.equal(left.id, right.id);
  await finished(left);
  assert.equal(store.listVersions(pid).length, 2);
  assert.equal(store.listRuns(pid).length, 2);
  assert.equal(store.proposalEntry(pid, id).run, left.id);
  const version = current().draftVersionId;
  assert.deepEqual(store.getVersion(pid, version).spec, next);
  assert.equal(current().publishedVersionId, base);
  if (kind === "data") assert.equal(readLive(), "visitor");
  const restore = await orchestrator.startRun(current(), "恢复原稿", "restore", { restore: store.getVersion(pid, base) });
  await finished(restore);
  assert.equal(store.getVersion(pid, current().draftVersionId).restoredFrom, base);
  assert.equal(current().publishedVersionId, base);
  assert.throws(() => store.verifyReview(pid, candidate), store.StaleReview);
  assert.equal(store.publish(pid, version, old.deploymentId).versionId, version);
  if (kind === "data") assert.equal(readLive(), 409);
  console.log("PASS " + kind + " 候选来源、基线、目标、源码和实际产物绑定，重复确认一次，恢复不影响发布");
}

const { pid, base, current, report, built, next, save, entry, approve } = await create("data");
function protect() {
  const next = store.changeProtection(pid, 0, { action: "propose", baseVersionId: base,
    prompt: "保护书名", rules: [{ collection: "books", field: "title", kind: "required", label: "书名必填" }] });
  return store.changeProtection(pid, 0, { action: "confirm", pendingId: next.pending.id });
}
const prior = entry(save().id);
const revision = protect().revision;
assert.equal(revision, 1);
await assert.rejects(approve(prior), store.ProtectionError);
assert.equal(store.pendingReview(pid), null);
const conflict = structuredClone(next);
conflict.collections[0].fields[0].required = false;
const diff = await orchestrator.reviewCandidate(current(), conflict, revision);
const files = codegen.generateApp(conflict);
const artifact = await builder.buildProject(files);
const blocked = entry(save({ ...diff, spec: conflict, verification: { ...report, digest: artifact.hash } },
  { files, artifact }).id);
assert.equal(blocked.evidence.state, "blocked");
await assert.rejects(approve(blocked), e => e instanceof store.StaleReview || e instanceof store.ProtectionError);
const adjusted = await orchestrator.reviseProposal(current(), blocked, true);
assert.equal(adjusted.evidence.state, "unverified");
assert.equal(adjusted.verification, undefined);
const active = entry(adjusted.id);
assert.equal(active.spec.collections[0].fields[0].required, true);
const run = { mode: "iterate", id: store.uid("run_"), projectId: pid, baseVersionId: base, proposalId: active.id,
  prompt, status: "queued", phase: "queued", credits: 0, startedAt: Date.now(), heartbeatAt: Date.now(), ruleRevision: revision };
store.beginRun(run);
for (const stage of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(run.id, stage, stage);
assert.throws(() => store.commitVersion(run, "拒绝不一致的产物", active.spec, built.files, {
  ...built.artifact, js: built.artifact.js + " ",
}), store.StaleReview);
assert.equal(store.listVersions(pid).length, 1);
store.stopRun(run.id, "failed", "实际产物不符");
assert.equal(current().draftVersionId, base);
assert.equal(store.readTransaction(db => db.prepare("SELECT count(*) n FROM requests WHERE model=1").get().n), 0);
console.log("PASS 保护规则变更拒绝旧提案，调整后清空旧结论，提交前拒绝被替换的编译产物，无模型调用");
