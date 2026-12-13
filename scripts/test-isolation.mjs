import assert from "node:assert/strict";
import { confirmProposal, BASE, client, runtimeToken } from "./client.mjs";
import { setTimeout as sleep } from "node:timers/promises";

const a = client();
const b = client();
const json = async response => {
  assert.equal(response.status, 200, response.url);
  return response.json();
};
const post = (call, url, body) => call(BASE + url, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});
async function wait(call, id) {
  for (let i = 0; i < 200; i++) {
    const { run } = await json(await call(BASE + "/api/runs/" + id));
    if (run.status === "ready") return;
    assert.notEqual(run.status, "failed", run.error);
    await sleep(50);
  }
  assert.fail("任务超时");
}
async function create(call) {
  const { project, run } = await json(await post(call, "/api/projects", { prompt: "做一个健身房预约系统" }));
  await wait(call, run.id);
  return { project, run };
}

const [first, second] = await Promise.all([create(a), create(b)]);
const pid = first.project.id;
const other = second.project.id;
const base = "/api/projects/" + pid;
const details = () => a(BASE + base).then(json);
const initial = await details();
const v1 = initial.project.draftVersionId;
assert.equal(initial.deployment, null);
assert.equal(initial.versions[0].runId, first.run.id);
assert.deepEqual(initial.history.map(m => [m.role, m.runId, m.versionId]),
  [["me", first.run.id, v1], ["ai", first.run.id, v1]]);
const beforeB = await json(await b(BASE + "/api/projects/" + other));
assert.deepEqual((await json(await a(BASE + "/api/projects"))).projects.map(p => p.id), [pid]);
for (const url of [base, base + "/files", base + "/export", "/api/preview/" + pid,
  "/api/runs/" + first.run.id, "/api/runs/" + first.run.id + "/stream"]) {
  assert.equal((await b(BASE + url)).status, 404, url);
}
for (const url of [base + "/runs", base + "/restore", base + "/publish", "/api/runs/" + first.run.id + "/cancel"]) {
  assert.equal((await post(b, url, {})).status, 404, url);
}
assert.equal((await post(a, base + "/restore", { versionId: beforeB.project.draftVersionId })).status, 404);
console.log("PASS 作者、任务、文件、导出和版本归属");

const preview = () => a(BASE + "/api/preview/" + pid).then(runtimeToken);
const preview1 = await preview();
const col = initial.project.spec.collections[0];
const payload = Object.fromEntries(col.fields.map(f => [f.name,
  f.type === "number" ? 1 : f.type === "boolean" ? true : f.type === "date" ? "2026-12-13" : f.options?.[0] ?? "样例"]));
function records(token, method = "GET", id = "", project = pid) {
  return a(BASE + "/api/runtime/" + project + "/" + col.name + (id ? "?id=" + id : ""), {
    method, headers: { "x-app-token": token }, body: method === "POST" ? JSON.stringify(payload) : undefined,
  });
}
const count = async token => (await json(await records(token))).data.length;
assert.equal((await records(preview1, "GET", "", other)).status, 401);
await json(await records(preview1, "POST"));
const publish = (versionId, expectedDeploymentId) => post(a, base + "/publish", { versionId, expectedDeploymentId });
const d1 = await json(await publish(v1, null));
const live = (call = a) => call(BASE + d1.url).then(runtimeToken);
const t1 = await live();
assert.equal(await count(t1), 0);
assert.equal(await count(preview1), 1);
const row = (await json(await records(t1, "POST"))).data;
const t2 = await live(b);
assert.equal(await count(t2), 0);
assert.equal((await json(await records(t2, "DELETE", row.id))).ok, false);
assert.equal(await count(await live()), 1);
console.log("PASS 环境、访客记录、跨项目令牌和删除隔离");

const iter = await confirmProposal(a, pid, await json(await post(a, base + "/runs", { prompt: "给预约加一个来源字段" })));
await wait(a, iter.run.id);
const v2 = (await details()).project.draftVersionId;
assert.notEqual(v2, v1);
assert.equal((await records(preview1)).status, 409);
assert.equal(await count(t1), 1);
assert.equal((await publish(v2, null)).status, 409);
const d2 = await json(await publish(v2, d1.deploymentId));
assert.equal((await records(t1)).status, 409);
const restored = await json(await post(a, base + "/restore", { versionId: v1 }));
await wait(a, restored.run.id);
const reset = await details();
assert.deepEqual(reset.files, initial.files);
assert.deepEqual(reset.project.spec, initial.project.spec);
assert.equal(reset.project.publishedVersionId, v2);
assert.equal(reset.deployment.id, d2.deploymentId);
assert.equal(reset.deployment.runId, iter.run.id);
assert.equal(reset.deployment.versionId, v2);
assert.equal(reset.versions[0].runId, restored.run.id);
assert.equal(await count(await preview()), 1);
assert.equal((await json(await publish(v1, d2.deploymentId))).versionId, v1);
assert.equal(await count(await live()), 1);
assert.deepEqual(await json(await b(BASE + "/api/projects/" + other)), beforeB);
console.log("PASS 基线、陈旧授权、恢复草稿、线上回退和 B 项目不变");

const again = await confirmProposal(a, pid, await json(await post(a, base + "/runs", { prompt: "给预约加一个备注二字段" })));
await wait(a, again.run.id);
const fields = (await details()).project.spec.collections[0].fields;
assert.equal(fields.some(f => f.label === "来源"), false);
assert.equal(fields.some(f => f.label === "备注二"), true);
console.log("PASS 后续迭代使用恢复后的 Spec");

// 同一恢复提示两次，中间穿插普通问答，不能靠文本或数组位置推断关联。
const question = await json(await post(a, base + "/runs", { prompt: "会员有哪些字段？" }));
assert.equal(question.exchange.kind, "answer");
const repeat = await json(await post(a, base + "/restore", { versionId: v1 }));
await wait(a, repeat.run.id);
const final = await details();
const answers = final.history.filter(m => !m.runId);
assert.deepEqual(answers.map(m => m.text), [question.exchange.prompt, question.exchange.text]);
assert.ok(answers.every(m => !("versionId" in m)));
assert.equal(final.versions.length, 5);
for (const version of final.versions) {
  const lines = final.history.filter(m => m.runId === version.runId);
  assert.deepEqual(lines.map(m => m.role), ["me", "ai"]);
  assert.ok(lines.every(m => m.versionId === version.id));
}
assert.equal(final.versions[0].runId, repeat.run.id);
assert.notEqual(final.versions[0].id, reset.versions[0].id);
assert.equal(final.deployment.runId, first.run.id);
assert.equal(final.deployment.versionId, v1);
assert.deepEqual((await details()).history, final.history);
console.log("PASS 重复恢复、穿插问答、刷新后的消息与任务、版本、线上部署逐一对应");
