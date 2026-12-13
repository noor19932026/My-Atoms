import { strict as assert } from "node:assert";
import { setTimeout as sleep } from "node:timers/promises";
import { confirmProposal, BASE, client, runtimeToken } from "./client.mjs";

const author = client(), visitor = client(), other = client();
async function json(path, body) {
  const r = await author(BASE + path, body ? {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  } : {});
  const result = await r.json();
  assert.equal(r.status, 200, result.error);
  return result;
}
async function done({ run }) {
  assert.ok(run?.id, "expected generation");
  for (let n = 0; n < 200; n++) {
    const { run: task } = await json("/api/runs/" + run.id);
    assert.notEqual(task.status, "failed", task.error);
    if (task.status === "ready") return task;
    await sleep(60);
  }
  assert.fail("task timeout");
}
const create = await json("/api/projects", { prompt: "做一个健身房预约系统" });
const pid = create.project.id;
const base = "/api/projects/" + pid;
const send = prompt => json(base + "/runs", { prompt });
await done(create);
const start = await json(base);
const first = start.project.draftVersionId;
const { url } = await json(base + "/publish", { versionId: first, expectedDeploymentId: null });
const ask = await send("会员有哪些字段？");
assert.match(ask.exchange.text, /姓名/);
assert.doesNotMatch(ask.exchange.text, /预约日期/);
assert.equal((await send("帮我接入微信支付")).exchange.kind, "unsupported");
assert.equal((await send("做一个完全不同的页面布局")).exchange.kind, "unchanged");
const pending = await send("加一个来源字段");
assert.deepEqual(pending.exchange.choices, ["预约记录", "会员"]);
const check = await json(base);
assert.deepEqual(check.history.at(-1).choices, pending.exchange.choices);
assert.equal(check.runs.length, 1);
assert.equal(check.balance, start.balance);
assert.equal(check.versions.length, 1);
const reply = await done(await confirmProposal(author, pid, await send("会员")));
assert.match(reply.summary, /会员新增 来源/);
assert.equal(reply.source, "rules");
const modified = await json(base);
assert.deepEqual(modified.project.spec.collections[0], start.project.spec.collections[0]);
assert.equal(modified.project.spec.collections[1].fields.at(-1).label, "来源");
assert.equal(modified.project.publishedVersionId, first);
assert.equal((await send("给会员加一个来源字段")).exchange.kind, "unchanged");
assert.equal((await json(base)).balance, modified.balance);
assert.match((await send("当前线上是哪个版本？")).exchange.text, /线上 V1/);
await done(await confirmProposal(author, pid, await send("把主题色换成绿色")));
const changed = await json(base);
assert.equal(changed.project.spec.accent, "#11805c");
assert.deepEqual(changed.project.spec.collections, modified.project.spec.collections);
assert.equal(changed.versions.length, 3);
assert.equal((await send("把主题色换成绿色")).exchange.kind, "unchanged");
console.log("PASS 问答、澄清、精确修改、无变化不扣分、主题、活动与线上版本");

const token = await runtimeToken(await visitor(BASE + url));
const secondary = await runtimeToken(await other(BASE + url));
const request = (grant, method, data, id) => visitor(BASE + "/api/runtime/" + pid + "/members" + (id ? "?id=" + id : ""), {
  method, headers: { "x-app-token": grant }, body: JSON.stringify(data),
});
const { data: row } = await (await request(token, "POST", { name: "体验一", phone: "123", balance: 1 })).json();
assert.equal((await request(secondary, "PATCH", { name: "其他人" }, row.id)).status, 404);
assert.equal((await request(token, "PATCH", { name: "   " }, row.id)).status, 400);
assert.equal((await request(token, "PATCH", { level: "非法选项" }, row.id)).status, 400);
const edit = await request(token, "PATCH", { name: "体验二", phone: null, balance: 0, ignored: true }, row.id);
assert.equal(edit.status, 200);
const list = (await (await request(token, "GET")).json()).data;
assert.equal(list.length, 1);
assert.equal(list[0].id, row.id);
assert.deepEqual(list[0].data, { name: "体验二", balance: 0 });
assert.equal((await (await request(token, "DELETE", undefined, row.id)).json()).ok, true);
console.log("PASS 更新记录、清空选填、保留零值、字段校验与跨访客隔离");
