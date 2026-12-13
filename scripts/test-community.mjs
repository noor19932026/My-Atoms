// Node 24，针对使用临时 ATOMS_DATA_DIR 和 ATOMS_LLM_DISABLED=1 启动的本机服务运行。
// ATOMS_BASE_URL 指向该服务。脚本只通过 HTTP 创建虚构项目，成功时撤下测试作品。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { BASE, client, confirmProposal, runtimeToken } from "./client.mjs";

assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(BASE).hostname),
  "社区验收会写入测试项目，请指定隔离的本机服务");

const owner = client();
const reader = client();
const other = client();
const catalog = "/api/resources";
const marker = randomUUID();
const metadata = {
  title: "测试作品 " + marker.slice(0, 8), description: "预约与会员登记", category: "生活",
  author: "测试作者", allowRemix: false,
};

async function listing() {
  const result = await json(other, catalog);
  assert.deepEqual(Object.keys(result), ["resources"]);
  assert.ok(Array.isArray(result.resources));
  return result.resources;
}

async function json(who, path, body, expected = 200, headers = {}) {
  const response = await who(BASE + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const label = path + " 返回 " + response.status;
  assert.equal(response.status, expected, label);
  const data = await response.json();
  if (!response.ok) assert.ok(typeof data.error === "string" && data.error.trim(), label + " 缺少 error");
  return data;
}

async function waitReady(who, id) {
  for (let i = 0; i < 200; i++) {
    const { run } = await json(who, "/api/runs/" + id);
    if (run.status === "ready") return;
    assert.ok(!run.finishedAt, "测试项目构建未成功");
    await sleep(60);
  }
  assert.fail("等待测试项目构建超时");
}

async function revise(who, pid, prompt) {
  const path = "/api/projects/" + pid;
  const proposal = await json(who, path + "/runs", { prompt });
  const { run } = await confirmProposal(who, pid, proposal);
  await waitReady(who, run.id);
  return json(who, path);
}

// 使用页面实际注入的运行时地址和授权，不假设社区预览沿用源项目 ID。
async function openApp(who, path) {
  const response = await who(BASE + path);
  assert.equal(response.status, 200, path);
  assert.match(response.headers.get("content-type") || "", /text\/html/i);
  const html = await response.clone().text();
  const token = await runtimeToken(response);
  const runtime = html.match(/window\.__ATOMS__\s*=\s*\{[^}]*?projectId:\s*"([^"]+)"/)?.[1];
  assert.ok(runtime && html.includes('id="root"') && html.includes('type="module"'), "应用未加载构建产物");
  if (path.startsWith(catalog + "/")) {
    assert.match(response.headers.get("content-security-policy") || "", /frame-ancestors\s+'self'/i);
    assert.notEqual(response.headers.get("x-frame-options")?.toUpperCase(), "DENY");
    assert.equal(encodeURIComponent(runtime), path.split("/")[3], "社区运行时应绑定公开作品 ID");
    assert.ok(![marker, project.id, project.slug, "作者草稿", "线上记录"].some(value => html.includes(value)),
      "社区预览包含私有内容");
  }
  const headers = { "x-app-token": token };
  const records = (data, expected = 200, target = runtime) =>
    json(who, "/api/runtime/" + encodeURIComponent(target) + "/members", data, expected, headers);
  return {
    records,
    async add(data) {
      return (await records(data)).data.data;
    },
    async names() {
      return (await records()).data.map(row => row.data.name).sort();
    },
  };
}

// 先确认目标服务已支持社区接口，避免给旧构建创建无用项目。
await listing();
const { project, run } = await json(owner, "/api/projects", { prompt: "做一个健身房预约系统 " + marker });
await waitReady(owner, run.id);
const base = "/api/projects/" + project.id;
const sharePath = base + "/share";
const first = await json(owner, base);
const v1 = first.project.draftVersionId;
const publish = (versionId, expectedDeploymentId) =>
  json(owner, base + "/publish", { versionId, expectedDeploymentId });
const share = (expectedDeploymentId, expectedRevision, changes = {}) => ({
  ...metadata, ...changes, action: "share", expectedDeploymentId, expectedRevision,
});
const withdraw = expectedRevision => ({ action: "unshare", expectedRevision });
const remix = (expectedRevision, requestId = randomUUID()) => ({ expectedRevision, requestId });

assert.equal((await json(owner, sharePath)).resource, null);
await json(owner, sharePath, share("未发布", null), 409);
const live1 = await publish(v1, null);
assert.equal((await json(owner, sharePath)).resource, null);
assert.ok(!(await listing()).some(item => item.title === metadata.title));
await json(other, catalog + "/" + project.id, undefined, 404);
await json(other, sharePath, undefined, 404);
await json(other, sharePath, share(live1.deploymentId, null), 404);
for (const invalid of [
  { title: "" }, { title: "字".repeat(61) }, { description: "字".repeat(201) },
  { author: "" }, { author: "字".repeat(31) }, { category: "不存在" }, { allowRemix: "false" },
]) await json(owner, sharePath, share(live1.deploymentId, null, invalid), 400);
assert.equal((await json(owner, sharePath)).resource, null);
console.log("PASS 仅作者可显式分享已发布版本，默认私有，拒绝无效元数据");

const draft = await openApp(owner, "/api/preview/" + project.id);
const live = await openApp(reader, live1.url);
await draft.records({ name: "作者草稿" });
await live.records({ name: "线上记录" });
const { resource: initial } = await json(owner, sharePath, share(live1.deploymentId, null));
assert.ok(typeof initial.id === "string" && initial.id);
const itemPath = catalog + "/" + encodeURIComponent(initial.id);
const previewPath = itemPath + "/preview";
const remixPath = itemPath + "/remix";
const keys = [...Object.keys(metadata), "id", "updatedAt", "accent", "version", "remixCount", "revision"].sort();

async function verifyResource(resource, fields, version, count) {
  assert.deepEqual(Object.keys(resource).sort(), keys, "公开资源字段与约定不符");
  for (const [key, value] of Object.entries(fields)) assert.equal(resource[key], value, key);
  assert.ok(Number.isSafeInteger(resource.updatedAt) && resource.updatedAt > 1e12, "需要毫秒时间戳");
  assert.ok(typeof resource.revision === "string" && resource.revision);
  assert.equal(resource.id, initial.id);
  assert.equal(resource.version, version);
  assert.equal(resource.remixCount, count);
  assert.equal(resource.accent, first.project.spec.accent);
  const detail = await json(reader, itemPath);
  assert.deepEqual(Object.keys(detail), ["resource"]);
  assert.deepEqual(detail.resource, resource);
  assert.deepEqual((await listing()).filter(item => item.id === resource.id), [resource]);
  assert.deepEqual((await json(owner, sharePath)).resource, resource);
  for (const value of [marker, project.id, project.slug, v1, run.id, live1.deploymentId, "作者草稿", "线上记录"]) {
    assert.ok(!JSON.stringify(resource).includes(value), "公开数据泄露私有信息");
  }
}

await verifyResource(initial, metadata, 1, 0);
await json(other, sharePath, withdraw(initial.revision), 404);
await json(reader, remixPath, remix(initial.revision), 403);
assert.equal((await json(reader, "/api/projects")).projects.length, 0);
const trial = await openApp(reader, previewPath);
const authorTrial = await openApp(owner, previewPath);
assert.deepEqual(await trial.names(), []);
assert.deepEqual(await authorTrial.names(), []);
await trial.records({ name: "试用甲" });
assert.deepEqual(await (await openApp(reader, previewPath)).names(), ["试用甲"]);
const anotherTrial = await openApp(other, previewPath);
assert.deepEqual(await anotherTrial.names(), []);
await anotherTrial.records({ name: "试用乙" });
assert.deepEqual(await trial.names(), ["试用甲"]);
assert.deepEqual(await draft.names(), ["作者草稿"]);
assert.deepEqual(await live.names(), ["线上记录"]);
console.log("PASS 目录、详情、作者视图一致，禁用 Remix 生效，社区试用按访客和环境隔离");

const second = await revise(owner, project.id, "给会员增加一个可选生日字段");
const v2 = second.project.draftVersionId;
const birthday = second.project.spec.collections.find(c => c.name === "members").fields.find(f => f.label === "生日");
assert.ok(v2 !== v1 && birthday?.type === "date");
await verifyResource(initial, metadata, 1, 0);
const editable = {
  ...metadata, title: "测".repeat(60), description: "试".repeat(200), author: "甲".repeat(30), allowRemix: true,
};
const { resource: shared } = await json(owner, sharePath, share(live1.deploymentId, initial.revision, editable));
assert.notEqual(shared.revision, initial.revision);
await verifyResource(shared, editable, 1, 0);
await trial.records(undefined, 409);
const frozen = await openApp(reader, previewPath);
const live2 = await publish(v2, live1.deploymentId);
await verifyResource(shared, editable, 1, 0);
const probe = { name: "快照校验", [birthday.name]: "2000-01-02" };
const latest = await openApp(reader, live2.url);
assert.equal((await latest.add(probe))[birthday.name], probe[birthday.name]);
assert.equal((await frozen.add(probe))[birthday.name], undefined);
const reopened = await openApp(other, previewPath);
assert.equal((await reopened.add(probe))[birthday.name], undefined);
await json(owner, sharePath, share(live1.deploymentId, shared.revision), 409);
await json(owner, sharePath, share(live2.deploymentId, initial.revision), 409);
await verifyResource(shared, editable, 1, 0);
console.log("PASS 草稿和重新发布不改变社区快照，旧部署或旧修订不能覆盖当前作品");

const request = remix(shared.revision);
await json(reader, remixPath, remix(shared.revision, ""), 400);
const { project: copy } = await json(reader, remixPath, request);
assert.ok(copy.id && copy.slug && copy.id !== project.id && copy.slug !== project.slug);
const retries = await Promise.all([json(reader, remixPath, request), json(reader, remixPath, request)]);
for (const retry of retries) assert.equal(retry.project.id, copy.id);
assert.deepEqual((await json(reader, "/api/projects")).projects.map(p => p.id), [copy.id]);
const copyPath = "/api/projects/" + copy.id;
const fork = await json(reader, copyPath);
assert.equal(fork.versions.length, 1);
assert.equal(fork.project.draftVersionId, fork.versions[0].id);
assert.notEqual(fork.project.draftVersionId, v1);
assert.deepEqual(fork.project.spec, first.project.spec);
assert.deepEqual(fork.files, first.files);
assert.ok(!fork.project.publishedVersionId && !fork.project.deploymentId && !fork.project.deployUrl);
assert.ok(!JSON.stringify(fork).includes(marker), "副本包含源项目的私有对话");
assert.equal(fork.runs.length, 1);
assert.notEqual(fork.runs[0].id, run.id);
assert.equal(fork.runs[0].source, "snapshot");
assert.equal(fork.runs[0].credits, 0);
assert.equal((await json(reader, copyPath + "/share")).resource, null);
await json(owner, copyPath, undefined, 404);
await json(reader, base, undefined, 404);
const forkPreview = await openApp(reader, "/api/preview/" + copy.id);
assert.deepEqual(await forkPreview.names(), []);
await frozen.records(undefined, 401, copy.id);
await forkPreview.records(undefined, 401, project.id);
await forkPreview.records({ name: "副本记录" });
await verifyResource({ ...shared, remixCount: 1 }, editable, 1, 1);
console.log("PASS Remix 复制已分享的 V1，重复请求只创建一个独立、未发布、空数据的项目");

const updated = { ...metadata, title: metadata.title + " 第二版", category: "工具", description: "", allowRemix: true };
const { resource: current } = await json(owner, sharePath, share(live2.deploymentId, shared.revision, updated));
assert.notEqual(current.revision, shared.revision);
await verifyResource(current, updated, 2, 1);
await frozen.records(undefined, 409);
await frozen.records({ name: "旧授权写入" }, 409);
await json(reader, remixPath, remix(shared.revision), 409);
await json(reader, remixPath, remix(current.revision, request.requestId), 409);
await json(owner, sharePath, withdraw(shared.revision), 409);
const currentTrial = await openApp(reader, previewPath);
assert.deepEqual(await currentTrial.names(), []);
assert.equal((await currentTrial.add(probe))[birthday.name], probe[birthday.name]);

// reader 已有作者会话，先并发提交同一新请求。另一个作者可独立使用同一请求编号。
const concurrent = remix(current.revision);
const [left, right] = await Promise.all([
  json(reader, remixPath, concurrent), json(reader, remixPath, concurrent),
]);
assert.equal(left.project.id, right.project.id);
assert.notEqual(left.project.id, copy.id);
const newest = await json(reader, "/api/projects/" + left.project.id);
assert.equal(newest.versions.length, 1);
assert.deepEqual(newest.project.spec, second.project.spec);
assert.deepEqual((await json(reader, "/api/projects")).projects.map(p => p.id).sort(), [copy.id, left.project.id].sort());
const separate = await json(other, remixPath, concurrent);
assert.notEqual(separate.project.id, left.project.id);
await json(reader, "/api/projects/" + separate.project.id, undefined, 404);
await json(other, "/api/projects/" + left.project.id, undefined, 404);
await verifyResource({ ...current, remixCount: 3 }, updated, 2, 3);
console.log("PASS 同一作者并发 Remix 只生成一个首版，另一作者复用请求编号仍拥有独立副本");

assert.equal((await json(owner, sharePath, withdraw(current.revision))).resource, null);
assert.equal((await json(owner, sharePath)).resource, null);
assert.ok(!(await listing()).some(item => item.id === initial.id));
await json(other, itemPath, undefined, 404);
await json(other, previewPath, undefined, 404);
await json(other, remixPath, remix(current.revision), 404);
await currentTrial.records(undefined, 409);
await currentTrial.records({ name: "已撤下" }, 409);
assert.deepEqual(await latest.names(), ["快照校验", "线上记录"].sort());
console.log("PASS 显式更新后展示 V2，撤下后目录、详情、预览、Remix 和旧授权失效，线上应用不变");

const edited = await revise(reader, copy.id, "给会员加一个来源字段");
assert.equal(edited.versions.length, 2);
assert.ok(edited.project.spec.collections.find(c => c.name === "members").fields.some(f => f.label === "来源"));
assert.deepEqual(await (await openApp(reader, "/api/preview/" + copy.id)).names(), ["副本记录"]);
assert.deepEqual((await json(owner, base)).project.spec, second.project.spec);
assert.deepEqual(await (await openApp(owner, "/api/preview/" + project.id)).names(), ["作者草稿"]);
console.log("PASS 撤下原作品后副本仍可独立迭代，原项目结构和数据保持不变");
