// 仅由 test-m1 在独立临时数据目录和关闭模型的本机服务上执行。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BASE, client } from "./client.mjs";

assert.ok(["localhost", "127.0.0.1"].includes(new URL(BASE).hostname));
assert.equal(process.env.ATOMS_LLM_DISABLED, "1");
assert.match(process.env.ATOMS_M1_AUTHOR ?? "", /^[a-f0-9]{64}$/, "请通过 npm run test:m1 运行");
const alice = client(process.env.ATOMS_M1_AUTHOR);
const bob = client();
const projects = "/api/projects";
const discussions = "/api/design-sessions";

async function request(path, body, code = 200, who = alice, extra = {}) {
  const res = await who(BASE + path, {
    method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...extra },
    body: body && JSON.stringify(body),
  });
  const value = await res.json();
  assert.equal(res.status, code, path + " " + (value.error || "响应状态异常"));
  return value;
}

async function offline(path, body) {
  const value = await request(path, body, 503);
  assert.match(value.error, /模型/);
  assert.match(value.error, /配置|启用|可用/);
  for (const key of ["session", "project", "run", "proposal", "exchange", "clarification"]) {
    assert.ok(!(key in value), path + " 无模型时不应返回 " + key);
  }
}

// 使用 M1 独立测试库核对真实总数，防止接口只隐藏创建失败的空壳。
function counts() {
  const db = new DatabaseSync(join(process.env.ATOMS_DATA_DIR, "platform.sqlite"), { readOnly: true });
  try {
    return Object.fromEntries(["projects", "runs", "events", "versions", "deployments", "proposals",
      "design_sessions", "design_messages", "requirement_versions", "design_requests", "requests",
    ].map(table => [table, db.prepare("SELECT COUNT(*) AS n FROM " + table).get().n]));
  } finally {
    db.close();
  }
}

const before = await request(projects);
assert.equal(before.projects.length, 2, "没有找到 M1 提供的旧数据与 Web 产物，请检查测试目标");
assert.deepEqual((await request(projects, undefined, 200, bob)).projects, []);
assert.deepEqual((await request(discussions)).sessions, []);
const saved = counts();
assert.equal(saved.projects, 2);
assert.equal(saved.runs, 2);
assert.equal(saved.versions, 2);
const idea = { requestId: randomUUID(), prompt: "我想做一个游戏，帮我讨论玩法" };
await request(discussions, { ...idea, owner: "admin" }, 400);
await request(discussions, idea, 404, alice, { "sec-fetch-site": "cross-site" });
await request(projects, { prompt: "  " }, 400);
await request(projects, { prompt: "做一个计时工具" }, 404, alice, { "sec-fetch-site": "cross-site" });
await offline(projects, { prompt: "我想做一个游戏，还没想好玩法" });
await offline(discussions, idea);
await offline(discussions, idea);
await offline(discussions, { ...idea, requestId: randomUUID(), prompt: "制作一个带暂停和归零的倒计时工具" });
assert.deepEqual((await request(discussions)).sessions, []);
assert.deepEqual((await request(discussions, undefined, 200, bob)).sessions, []);
assert.deepEqual(counts(), saved);
console.log("PASS 无模型讨论及重试返回 503 和配置指引，拒绝越权和额外参数，未写入会话、任务或扣费");

for (const prompt of [
  "做一个可以手机滑动的贪吃蛇游戏", "做一个摄影作品集网站，按分类筛选并查看大图",
  "做一个支持暂停和重置的 25 分钟番茄钟", "做一个聚餐费用分摊工具",
  "做一个健身房预约管理系统", "做一个非空行和字符统计应用",
]) await offline(projects, { prompt });
assert.deepEqual(await request(projects), before);
assert.deepEqual(counts(), saved);
console.log("PASS 无模型直接创建拒绝游戏、网站、工具、数据应用与自由需求，不降级生成预制项目");

for (const p of before.projects) {
  const path = projects + "/" + p.id;
  const detail = await request(path);
  assert.equal(detail.versions.length, 1);
  assert.equal(detail.project.draftVersionId, p.draftVersionId);
  assert.equal(detail.project.publishedVersionId, p.publishedVersionId);
  const edit = { prompt: "把主题色换成绿色" };
  await request(path, undefined, 404, bob);
  await request(path + "/runs", edit, 404, bob);
  await offline(path + "/runs", edit);
  const rejected = await request(path);
  assert.deepEqual(rejected.history.slice(-2).map(m=>m.role),["me","ai"]);
  assert.equal(rejected.history.at(-2).text,edit.prompt);
  assert.equal(rejected.history.at(-1).journal.state,"failed");
  assert.deepEqual({...rejected,history:rejected.history.slice(0,-2)},detail);
  const preview = "/api/preview/" + p.id + "?v=" + p.draftVersionId;
  assert.equal((await bob(BASE + preview)).status, 404);
  const page = await alice(BASE + preview);
  assert.equal(page.status, 200);
  const html = await page.text();
  if (p.spec.web) assert.doesNotMatch(html, /window\.__ATOMS__/);
  else assert.match(html, /window\.__ATOMS__/);
}
assert.deepEqual(await request(projects), before);
assert.deepEqual(counts(), saved);
console.log("PASS 无模型修改保留原草稿、发布版、积分与预览权限，其他作者无法操作旧项目");

// 合法的失败对话单独持久化。跨作者与参数格式错误不能写入。
const workbenchDb = new DatabaseSync(join(process.env.ATOMS_DATA_DIR, "platform.sqlite"), { readOnly: true });
try {
  const version = workbenchDb.prepare("PRAGMA data_version");
  const count = workbenchDb.prepare("SELECT count(*) n FROM workspace_messages WHERE pid=?");
  assert.equal(before.projects.filter(p => p.spec.web).length, 1);
  for (const p of before.projects) {
    const path = projects + "/" + p.id;
    const runs = path + "/runs";
    const detail = await request(path);
    const prompt = "把主题色换成绿色";
    const n = count.get(p.id).n;
    const replyTo = "msg_" + randomUUID().replaceAll("-", "");

    // 即使普通问答能直接在本地回答，主动要求讨论也不能写入一条替代回复。
    await offline(runs, { prompt: "当前版本是什么？", discuss: true });
    await offline(runs, { prompt: "先讨论一下再修改" });
    await request(runs, { prompt, discuss: true }, 404, bob);
    await request(runs, { prompt, replyTo }, 404, bob);

    // 两个旧项目都没有待答问题，未知或失效的回复标识不得退回普通修改。
    await request(runs, { prompt, replyTo }, 409);
    await request(runs, { prompt: "先讨论一下再修改", replyTo }, 409);
    const unchanged = version.get().data_version;
    for (const invalid of [
      { discuss: "true" }, { discuss: 1 }, { discuss: null },
      { replyTo: 1 }, { replyTo: null }, { replyTo: "" }, { replyTo: "  " },
      { replyTo, discuss: true },
    ]) await request(runs, { prompt, ...invalid }, 400);

    const rejected = await request(path);
    assert.equal(count.get(p.id).n,n+4);
    assert.ok(rejected.history.slice(-8).every(m=>m.journal.state==="failed"));
    assert.deepEqual({...rejected,history:rejected.history.slice(0,-8)},detail);
    assert.deepEqual(counts(), saved);
    assert.equal(version.get().data_version, unchanged, "无效参数写入了平台库 " + p.id);
  }
} finally {
  workbenchDb.close();
}
console.log("PASS Web 和数据工作台讨论拒绝离线回退，失效回复、跨作者与无效参数均被拦截，合法失败记录独立保留");
