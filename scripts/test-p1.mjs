import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { BASE, client, runtimeToken } from "./client.mjs";
const me = client(), stranger = client();
const post = (url, payload, who = me) => who(BASE + url, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
});
async function json(r) {
  const data = await r.json();
  assert.equal(r.status, 200, data.error || r.url);
  return data;
}
async function wait(run) {
  for (let i = 0; i < 200; i++) {
    const { run: task } = await json(await me(BASE + "/api/runs/" + run.id));
    if (task.finishedAt) { assert.equal(task.status, "ready", task.error); return; }
    await sleep(50);
  }
  assert.fail("task timeout");
}

const { project, run } = await json(await post("/api/projects", { prompt: "健身房预约登记" }));
await wait(run);
const base = "/api/projects/" + project.id;
const read = () => me(BASE + base).then(json);
const before = await read();
const first = before.project.draftVersionId;
const request = async prompt => {
  const data = await json(await post(base + "/runs", { prompt }));
  assert.equal(data.run, undefined);
  assert.ok(data.proposal?.id, JSON.stringify(data.exchange));
  assert.equal(data.proposal.spec, undefined);
  assert.equal(data.proposal.fingerprint, undefined);
  return data.proposal;
};
const path = p => base + "/proposals/" + p.id;
const decide = (p, action = "confirm") => post(path(p), { action });
const live = await json(await post(base + "/publish", { versionId: first, expectedDeploymentId: null }));
const a = await request("给会员加一个可选生日字段");
assert.equal(a.baseVersionId, first);
assert.match(a.changes[0].after, /日期 · 选填/);
assert.deepEqual(a.unchanged, ["预约记录"]);
assert.equal((await read()).proposal.id, a.id);
assert.equal((await post(path(a), { action: "confirm" }, stranger)).status, 404);
assert.equal((await post(path(a), { action: "confirm", spec: {} })).status, 400);
await json(await decide(a, "cancel"));
assert.equal((await read()).proposal, null);
assert.equal((await decide(a)).status, 409);
const rename = await request("把余额改成文本，应用名字改叫「预约记录小助手」");
assert.ok(rename.changes.some(c => c.area === "会员" && c.label === "余额 · 类型" && c.after === "文本"));
assert.ok(rename.changes.some(c => c.area === "应用" && c.after === "预约记录小助手"));
assert.deepEqual(rename.unchanged, ["预约记录"]);
const multi = await request("给会员加一个生日字段，同时将预约记录的状态选项改为待确认、已完成，主题换成绿色");
assert.ok(multi.changes.some(c => c.label === "生日"));
assert.ok(multi.changes.some(c => c.label === "状态 · 选项" && c.risk.check === "options"));
assert.ok(multi.changes.some(c => c.label === "主题色"));
assert.equal(multi.unchanged.length, 0);
const b = await request("给会员加一个来源字段");
const c = await request("给会员加一个生日字段");
assert.equal((await decide(b)).status, 409);
const unchanged = await read();
assert.deepEqual(unchanged.files, before.files);
assert.equal(unchanged.runs.length, before.runs.length);
assert.equal(unchanged.balance, before.balance);
const [one, two] = await Promise.all([decide(c).then(json), decide(c).then(json)]);
assert.equal(one.run.id, two.run.id);
await wait(one.run);
const v2 = await read();
assert.equal(v2.balance, before.balance - 1.5);
assert.equal(v2.versions.length, 2);
assert.equal(v2.project.publishedVersionId, first);
assert.equal(v2.proposal, null);
const second = v2.project.draftVersionId;
const compare = (from, to, who = me) => who(BASE + base + "/compare?from=" + from + "&to=" + to);
const diff = await json(await compare(first, second));
assert.equal(diff.changes[0].label, "生日");
assert.ok(diff.files.some(f => f.path.endsWith("MembersPage.tsx") && f.lines.some(line => line.includes("生日"))));
assert.equal((await compare(first, second, stranger)).status, 404);
assert.equal((await compare("unknown", first)).status, 404);
assert.equal((await json(await compare(second, first))).changes[0].after, undefined);
console.log("PASS 提案取消、替换、禁止注入候选、并发幂等、跨作者隔离与双向文件对比");

const preview = await runtimeToken(await me(BASE + "/api/preview/" + project.id));
const published = await runtimeToken(await stranger(BASE + live.url));
const record = async (token, data, id) => json(await me(BASE + "/api/runtime/" + project.id + "/members" + (id ? "?id=" + id : ""), {
  method: !data ? "GET" : id ? "PATCH" : "POST",
  headers: { "x-app-token": token }, body: JSON.stringify(data),
}));
await record(published, { name: "访客", phone: "visitor-value" });
await record(preview, { name: "甲", phone: "private-value", balance: 0 });
const r2 = await record(preview, { name: "乙" });
const required = await request("将会员余额改为必填");
assert.equal(required.impacts[0].count, 1);
const remove = await request("删除会员手机号");
assert.equal(remove.impacts[0].manual, 1);
assert.doesNotMatch(JSON.stringify(remove), /private-value|visitor-value/);
await record(preview, { phone: "new-value" }, r2.data.id);
assert.equal((await decide(remove)).status, 409);
assert.equal((await read()).versions.length, 2);
const { proposal: updated } = await json(await decide(remove, "refresh"));
assert.equal(updated.impacts[0].count, 2);
assert.notEqual(updated.id, remove.id);
await wait((await json(await decide(updated))).run);
const current = await runtimeToken(await me(BASE + "/api/preview/" + project.id));
assert.ok((await record(current)).data.every(r => !Object.hasOwn(r.data, "phone")));
const old = await request("把主题色换成绿色");
await wait((await json(await post(base + "/restore", { versionId: second }))).run);
assert.equal((await decide(old)).status, 409);
const restored = await runtimeToken(await me(BASE + "/api/preview/" + project.id));
assert.ok((await record(restored)).data.every(r => r.data.phone));
const last = await read();
assert.equal(last.project.publishedVersionId, first);
assert.equal((await json(await compare(second, last.project.draftVersionId))).files.length, 0);
console.log("PASS 预览风险统计、零值、数据变化阻止确认、刷新分析、旧值恢复及历史草稿失效");

const diagnostic = { action: "report", versionId: last.project.draftVersionId, status: 400, message: "private-value" };
assert.equal((await post(base + "/diagnostics", diagnostic, stranger)).status, 404);
assert.equal((await post(base + "/diagnostics", { ...diagnostic, versionId: first })).status, 409);
const { diagnostics } = await json(await post(base + "/diagnostics", diagnostic));
assert.equal(diagnostics[0].code, "invalid");
assert.doesNotMatch(JSON.stringify(diagnostics), /private-value/);
const question = await json(await post(base + "/runs", { prompt: "为什么保存失败？" }));
assert.match(question.exchange.text, /HTTP 400/);
const explained = await json(await post(base + "/diagnostics", { action: "explain", diagnosticId: diagnostics[0].id }));
assert.equal(explained.source, "本地诊断");
assert.equal((await read()).runs.length, last.runs.length);
assert.equal((await read()).balance, last.balance);
console.log("PASS 诊断按项目和版本隔离、脱敏、追问不产生任务");
