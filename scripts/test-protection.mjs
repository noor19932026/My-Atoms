// 仅在临时数据目录的本机离线服务上运行。
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { BASE, client, runtimeToken } from "./client.mjs";

assert.ok(["127.0.0.1", "localhost"].includes(new URL(BASE).hostname) && process.env.ATOMS_LLM_DISABLED === "1");
const me = client(), other = client();
async function api(path, body, status = 200, who = me) {
  const response = await who(BASE + path, body ? {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  } : {});
  const value = await response.json();
  assert.equal(response.status, status, path + " " + (value.error ?? "意外响应"));
  return value;
}
async function wait({ run }) {
  assert.ok(run?.id);
  for (let i = 0; i < 200; i++) {
    const result = (await api("/api/runs/" + run.id)).run;
    if (result.status === "ready") return result;
    assert.ok(!result.finishedAt, result.error);
    await sleep(50);
  }
  assert.fail("等待生成超时");
}
async function create() {
  const response = await api("/api/projects", { prompt: "健身房预约系统" });
  await wait(response);
  return response.project.id;
}
const pid = await create();
const sibling = await create();
const base = "/api/projects/" + pid;
const read = () => api(base);
const send = (prompt, status) => api(base + "/runs", { prompt }, status);
const decide = (proposal, action, status) => api(base + "/proposals/" + proposal.id, { action }, status);
const rules = (data, status) => api(base + "/protection", data, status);
const confirm = async state => (await rules({
  action: "confirm", pendingId: state.pending.id, expectedRevision: state.revision,
})).protection;
const state = await read();
const v1 = state.project.draftVersionId;
const live = await api(base + "/publish", { versionId: v1, expectedDeploymentId: null });
const preview = () => me(BASE + "/api/preview/" + pid).then(runtimeToken);
const history = base + "/versions/" + v1 + "/preview";
const records = (token, method = "GET", data, suffix = "") => me(BASE + "/api/runtime/" + pid + "/members" + suffix, {
  method, headers: { "x-app-token": token, "content-type": "application/json" }, body: data && JSON.stringify(data),
});
const original = await preview();
const member = (await (await records(original, "POST", { name: "样例会员", phone: "示例", balance: 0 })).json()).data;
assert.ok(member.id);
const old = await runtimeToken(await me(BASE + history));
assert.equal((await other(BASE + history)).status, 404);
assert.equal((await me(BASE + "/api/projects/" + sibling + "/versions/" + v1 + "/preview")).status, 404);
assert.equal((await me(BASE + base + "/versions/v_missing/preview")).status, 404);
for (const method of ["POST", "PATCH", "DELETE"]) {
  assert.equal((await records(old, method, { name: "禁止改写" }, "?id=" + member.id)).status, 403);
}
assert.deepEqual((await (await records(old)).json()).data, [member]);
assert.equal((await records(original)).status, 200);
assert.equal((await me(BASE + "/api/runtime/" + sibling + "/members", { headers: { "x-app-token": old } })).status, 401);
console.log("PASS 历史版本仅作者可打开，历史令牌可读不可写，拒绝跨项目访问，原授权有效");

const stale = (await send("给会员加一个备注字段")).proposal;
assert.ok(stale);
const pending = (await send("保留会员手机号，余额必须为数字")).protection;
assert.equal(pending.pending.rules.length, 2);
assert.deepEqual(pending.rules, []);
assert.deepEqual((await read()).protection, pending);
await api(base + "/protection", undefined, 404, other);
await api(base + "/protection", { action: "confirm", expectedRevision: 0, pendingId: pending.pending.id }, 404, other);
await rules({ action: "confirm", expectedRevision: 0, pendingId: pending.pending.id, rules: [] }, 400);
const active = await confirm(pending);
assert.equal(active.revision, 1);
assert.deepEqual(active.rules.map(r => [r.collection, r.field, r.kind]), [
  ["members", "phone", "exists"], ["members", "balance", "type"],
]);
await rules({ action: "confirm", pendingId: pending.pending.id, expectedRevision: 0 }, 409);
await rules({ action: "propose", prompt: "保留会员不存在字段", expectedRevision: 1 }, 409);
await rules({ action: "propose", prompt: "余额必须为日期", expectedRevision: 1 }, 409);
await decide(stale, "confirm", 409);
assert.equal((await api("/api/projects/" + sibling + "/protection")).protection.rules.length, 0);
const locked = await read();
assert.equal(locked.versions.length, 1);
assert.equal(locked.runs.length, 1);
assert.equal(locked.balance, state.balance);
console.log("PASS A2-01 保护请求须确认，拒绝过期、越权、未知及不满足条件的规则，不生成版本或扣分");

const change = (await send("删除会员手机号并新增生日")).proposal;
assert.ok(change?.conflicts?.some(c => c.ruleId === active.rules[0].id), JSON.stringify(change));
assert.ok(change.changes.some(c => c.label === "生日" && !c.before));
assert.ok(change.changes.some(c => c.label === "手机号" && !c.after));
assert.ok((await decide(change, "confirm", 409)).conflicts.length);
assert.equal((await read()).runs.length, 1);
const kept = (await decide(change, "adjust")).proposal;
assert.deepEqual(kept.conflicts, []);
assert.deepEqual(kept.changes.map(c => c.label), ["生日"]);
await decide(change, "confirm", 409);
const [one, two] = await Promise.all([decide(kept, "confirm"), decide(kept, "confirm")]);
assert.equal(one.run.id, two.run.id);
await wait(one);
const v2 = await read();
const group = v2.project.spec.collections.find(c => c.name === "members");
const birthday = group.fields.find(f => f.label === "生日");
assert.equal(birthday.type, "date");
assert.equal(group.fields.find(f => f.name === "balance").type, "number");
assert.ok(group.fields.some(f => f.name === "phone"));
assert.deepEqual(v2.project.spec.collections[0], state.project.spec.collections[0]);
assert.equal(v2.versions.length, 2);
assert.equal(v2.balance, state.balance - 1.5);
assert.equal(v2.deployment.id, live.deploymentId);
const current = await preview();
const edited = await records(current, "PATCH", { [birthday.name]: "2001-01-01" }, "?id=" + member.id);
assert.equal(edited.status, 200);
const historical = (await (await records(old)).json()).data[0].data;
assert.equal(historical[birthday.name], undefined);
assert.equal(historical.phone, "示例");
assert.equal((await records(original)).status, 409);
console.log("PASS A2-02 复合请求冲突禁止直调，调整只新增日期，幂等确认只扣一次，旧视图不显示新字段");

const birthdayRules = await confirm((await rules({
  action: "propose", prompt: "锁定会员生日", expectedRevision: 1,
})).protection);
const restore = status => api(base + "/restore", { versionId: v1 }, status);
const publish = status => api(base + "/publish", { versionId: v1, expectedDeploymentId: live.deploymentId }, status);
assert.ok((await restore(409)).conflicts.length);
assert.ok((await publish(409)).conflicts.length);
const older = (await send("给会员加一个备注字段")).proposal;
const removal = { action: "remove", ruleId: birthdayRules.rules.at(-1).id, expectedRevision: 2 };
await rules({ ...removal, expectedRevision: 1 }, 409);
assert.equal((await rules(removal)).protection.revision, 3);
await decide(older, "confirm", 409);
await wait(await restore());
const reset = await read();
assert.equal(reset.deployment.id, live.deploymentId);
assert.equal(reset.balance, v2.balance);
assert.equal(reset.versions.length, 3);
assert.deepEqual(reset.project.spec, state.project.spec);
assert.equal((await (await records(await preview())).json()).data[0].data.phone, "示例");
assert.equal((await publish()).versionId, v1);
assert.equal((await read()).protection.rules.length, 2);
console.log("PASS A2-03 保护阻止恢复和发布旧版本，单条解除后可恢复，保留其他规则、线上绑定和业务数据");
