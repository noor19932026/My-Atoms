// Node 24。ATOMS_BASE_URL 指向使用临时数据目录和 ATOMS_LLM_DISABLED=1 的本机服务。
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { BASE, client, confirmProposal, runtimeToken } from "./client.mjs";

assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(BASE).hostname), "请使用隔离的本机测试服务");
const owner = client(), visitor = client();
const marker = randomUUID();

async function api(who, path, body, expected = 200, headers = {}) {
  const response = await who(BASE + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, expected, path + " " + (data.error ?? "意外响应"));
  return data;
}

async function ready(who, { run }) {
  assert.ok(run?.id, "缺少生成任务");
  for (let i = 0; i < 300; i++) {
    const state = (await api(who, "/api/runs/" + run.id)).run;
    if (state.status === "ready") return state;
    assert.ok(!state.finishedAt, state.error ?? state.status);
    await sleep(60);
  }
  assert.fail("等待离线生成超时");
}

async function create(prompt) {
  const result = await api(owner, "/api/projects", { prompt });
  assert.equal((await ready(owner, result)).source, "rules");
  return api(owner, "/api/projects/" + result.project.id);
}

function privateFree(text, extra = []) {
  assert.ok(!/window\.__ATOMS__|x-app-token|\/api\/runtime\/|["']?token["']?\s*:\s*["'][a-f0-9]{64}/i.test(text),
    "Web 页面或源码包含数据应用授权");
  for (const value of [marker, ...extra]) assert.ok(!text.includes(value), "泄露了源项目私有信息");
}

// 不依赖模板里的按钮与文案。对比实际内容摘要，确保历史和线上没有错用当前草稿。
async function webPage(who, path, extra = []) {
  const page = await who(BASE + path);
  assert.equal(page.status, 200, path);
  assert.match(page.headers.get("content-type") || "", /text\/html/);
  const policy = page.headers.get("content-security-policy") || "";
  assert.match(policy, /\bsandbox allow-scripts(?:;|$)/);
  assert.match(policy, /connect-src 'none'/);
  assert.doesNotMatch(policy, /allow-same-origin|unsafe-eval/);
  const html = await page.text();
  privateFree(html, extra);
  const script = html.match(/<script>([\s\S]*?)<\/script>/i)?.[1];
  assert.ok(script, "缺少可运行的 Web 产物");
  const hash = createHash("sha256").update(script).digest("base64");
  assert.ok(policy.includes("'sha256-" + hash + "'"), "脚本与 CSP 摘要不一致");
  return createHash("sha256").update(html).digest("hex");
}

async function propose(who, base, prompt) {
  const { proposal } = await api(who, base + "/runs", { prompt });
  assert.ok(proposal?.id && proposal.changes.length && proposal.source === "rules");
  assert.ok(!("spec" in proposal) && !("fingerprint" in proposal), "候选源码应保留在服务端");
  return proposal;
}

const projects = "/api/projects";
assert.match((await api(owner, projects, { prompt: "给摄影作品集接入微信支付" }, 422)).error, /支付/);
assert.match((await api(owner, projects, { prompt: "做一个拖拽式在线画板" }, 422)).error, /模型/);
assert.equal((await api(owner, projects)).projects.length, 0);
for (const prompt of ["制作预约摄影课程的网站，显示价格和作品", "摄影作品集网站，需要课程报名", "摄影作品集，无需预约，但要报名"]) {
  assert.match((await api(owner, projects, { prompt }, 422)).error, /预约或报名/);
}
const vague = await api(owner, projects, { prompt: "帮我做一个游戏" });
assert.ok(vague.clarification.question && vague.clarification.options.length && !vague.run);
assert.equal((await api(owner, projects)).projects.length, 0);

const data = await create("做一个游戏成绩登记表");
const dataId = data.project.id;
assert.ok(!data.project.spec.web && data.project.spec.collections.length);
const group = data.project.spec.collections[0];
const token = await runtimeToken(await owner(BASE + "/api/preview/" + dataId));
const auth = { "x-app-token": token };
const records = "/api/runtime/" + dataId + "/" + group.name;
const values = Object.fromEntries(group.fields.map(f => [f.name, f.type === "number" ? 0 :
  f.type === "boolean" ? false : f.type === "date" ? "2026-12-13" : f.options?.[0] ?? marker]));
const saved = (await api(owner, records, values, 200, auth)).data;
await api(visitor, records, undefined, 401);
const dataBase = projects + "/" + dataId;
const field = group.fields[0];
const { protection } = await api(owner, dataBase + "/runs", { prompt: "保留" + field.label + "字段" });
await api(owner, dataBase + "/protection", {
  action: "confirm", pendingId: protection.pending.id, expectedRevision: protection.revision,
});
const removal = await propose(owner, dataBase, "删除" + field.label + "字段");
assert.ok(removal.conflicts?.length);
await api(owner, dataBase + "/proposals/" + removal.id, { action: "confirm" }, 409);
console.log("PASS 游戏成绩登记走数据路径，授权与字段保护生效，支付和无模型的未知需求未建项目");

for (const [prompt, kind, template] of [
  ["做一个摄影作品集网站，不需要在线支付，无需预约", "site", "site"],
  ["做一个 25 分钟番茄钟", "tool", "timer"],
  ["制作旅行费用分摊器", "tool", "split"],
]) {
  const state = await create(prompt);
  assert.equal(state.project.spec.web?.kind, kind);
  assert.equal(state.project.spec.web.template, template);
  await webPage(owner, "/api/preview/" + state.project.id);
  if (template === "timer") {
    const timer = projects + "/" + state.project.id;
    const one = await propose(owner, timer, "改成 15 分钟，保留暂停功能");
    assert.equal((await api(owner, timer + "/runs", { prompt: "支持暂停吗？" })).exchange.kind, "answer");
    const two = await propose(owner, timer, "再把主题色换成 #17a17a");
    assert.notEqual(one.id, two.id);
    await api(owner, timer + "/proposals/" + one.id, { action: "confirm" }, 409);
    await ready(owner, await confirmProposal(owner, state.project.id, { proposal: two }));
    const edited = (await api(owner, timer)).project.spec.web;
    assert.equal(edited.settings.minutes, 15);
    assert.equal(edited.accent, "#17a17a");
  }
}

const first = await create("生成一个带背景音乐的单屏贪吃蛇 H5 游戏，右侧计分，支持滑动。" + marker);
assert.match(first.runs[0].summary, /未添加背景音乐/);
const { id, slug, draftVersionId: v1 } = first.project;
const base = projects + "/" + id;
const preview = "/api/preview/" + id;
const history = base + "/versions/" + v1 + "/preview";
const read = () => api(owner, base);
const web = first.project.spec.web;
assert.equal(web.kind, "game");
assert.equal(web.template, "snake");
assert.equal(web.settings.top, false);
assert.equal(first.files["src/App.tsx"], web.tsx);
assert.equal(first.files["src/styles.css"], web.css);
assert.deepEqual((await api(owner, base + "/export")).files, first.files);
privateFree(JSON.stringify(first.files));
const original = await webPage(owner, preview);
await api(owner, "/api/runtime/" + id + "/" + group.name, undefined, 401, auth);
for (const path of [base, base + "/export", preview, history, "/p/" + slug]) {
  assert.equal((await visitor(BASE + path)).status, 404, path);
}
console.log("PASS 四类本地模板可创建，Web 源码与预览无数据令牌，未发布版本仅作者可见");

assert.equal((await api(owner, base + "/runs", { prompt: "怎么操作？" })).exchange.kind, "answer");
assert.equal((await api(owner, base + "/runs", { prompt: "接入微信支付" })).exchange.kind, "unsupported");
const abandoned = await propose(owner, base, "把主题色改成 #cd4488");
const decision = proposal => base + "/proposals/" + proposal.id;
await api(owner, decision(abandoned), { action: "cancel" });
await api(owner, decision(abandoned), { action: "confirm" }, 409);
const unchanged = await read();
assert.equal(unchanged.balance, first.balance);
assert.equal(unchanged.runs.length, 1);
assert.deepEqual(unchanged.files, first.files);

const change = await propose(owner, base, "把计分栏移到顶部，速度保持不变");
assert.equal(change.baseVersionId, v1);
assert.equal((await read()).proposal.id, change.id);
await api(visitor, decision(change), { action: "confirm" }, 404);
await api(owner, decision(change), { action: "confirm", spec: {} }, 400);
const task = await ready(owner, await confirmProposal(owner, id, { proposal: change }));
const retry = await api(owner, decision(change), { action: "confirm" });
assert.ok(retry.replay && retry.run.id === task.id);
const second = await read();
const v2 = second.project.draftVersionId;
assert.notEqual(v2, v1);
assert.equal(second.versions.length, 2);
assert.equal(second.project.spec.web.settings.top, true);
assert.equal(second.project.spec.web.settings.speed, web.settings.speed);
const diff = await api(owner, base + "/compare?from=" + v1 + "&to=" + v2);
assert.ok(diff.changes.length && diff.files.some(f => ["src/App.tsx", "src/styles.css"].includes(f.path)));
assert.equal(await webPage(owner, history), original);
const changed = await webPage(owner, preview);
assert.notEqual(changed, original);
const live = await api(owner, base + "/publish", { versionId: v2, expectedDeploymentId: null });
assert.equal(await webPage(visitor, live.url), changed);
await ready(owner, await api(owner, base + "/restore", { versionId: v1 }));
const restored = await read();
assert.equal(restored.project.publishedVersionId, v2);
assert.equal(await webPage(owner, preview), original);
assert.equal(await webPage(visitor, live.url), changed);
console.log("PASS 问答、取消不改草稿，重复确认只生成一版，历史、对比、恢复和独立发布均匹配");

const share = base + "/share";
const { resource } = await api(owner, share, {
  action: "share", title: "测试旅行游戏 " + randomUUID().slice(0, 8), category: "工具",
  author: "测试作者", description: "Web 副本迭代", allowRemix: true,
  expectedRevision: null, expectedDeploymentId: live.deploymentId,
});
const item = "/api/resources/" + resource.id;
const hidden = [id, slug, v1, v2, live.deploymentId, task.id, token];
try {
  const listed = (await api(visitor, "/api/resources")).resources.find(r => r.id === resource.id);
  assert.deepEqual(listed, resource);
  privateFree(JSON.stringify(listed), hidden);
  await webPage(visitor, item + "/preview", hidden);
  const { project: copy } = await api(visitor, item + "/remix", {
    expectedRevision: resource.revision, requestId: randomUUID(),
  });
  const fork = projects + "/" + copy.id;
  assert.notEqual(copy.id, id);
  assert.ok(!copy.publishedVersionId && !copy.deploymentId);
  const before = await api(visitor, fork);
  assert.deepEqual(before.files, second.files);
  privateFree(JSON.stringify(before), hidden);
  await api(owner, fork, undefined, 404);
  const proposal = await propose(visitor, fork, "把标题改为「雨林探索」");
  await ready(visitor, await confirmProposal(visitor, copy.id, { proposal }));
  const edited = await api(visitor, fork);
  assert.equal(edited.project.spec.appName, "雨林探索");
  assert.equal(edited.project.spec.web.settings.top, true);
  assert.equal(edited.versions.length, 2);
  assert.deepEqual((await read()).files, restored.files);
  assert.equal(await webPage(visitor, live.url), changed);
  assert.deepEqual((await api(owner, records, undefined, 200, auth)).data, [saved]);
} finally {
  await api(owner, share, { action: "unshare", expectedRevision: resource.revision });
}
assert.equal((await visitor(BASE + item + "/preview")).status, 404);
console.log("PASS 社区复制已发布快照，私有需求与授权隔离，副本独立修改，数据项目记录保留");
