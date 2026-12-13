// ATOMS_BASE_URL=http://127.0.0.1:3115 node scripts/test-acceptance-service.mjs --live
// 仅用于独立测试服务。--live 创建一个真实项目并消耗额度。已有隔离会话可直接调用 verify。
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { BASE, client } from "./client.mjs";
import { expectedModel } from "./live-model.mjs";

async function api(who, path, body, status = 200) {
  assert.equal(new URL(BASE).origin, "http://127.0.0.1:3115");
  const response = await who(BASE + path, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal(response.status, status, path + " HTTP " + response.status);
  return response.json();
}

export async function verify(author, pid, rule, expectedStatus = "passed") {
  const other = client();
  const path = "/api/projects/" + pid;
  const before = await api(author, path);
  const draft = before.project.draftVersionId;
  assert.ok(draft);
  const route = path + "/acceptance";
  const body = { expectedVersionId: draft };
  await api(other, route, undefined, 404);
  await api(other, route, body, 404);
  await api(author, route, { expectedVersionId: "obsolete" }, 409);
  await api(author, route, { ...body, url: "about:blank" }, 400);
  const old = await api(author, route);
  const [a, b] = await Promise.all([api(author, route, body), api(author, route, body)]);
  assert.equal(a.report.id, b.report.id);
  if (old.report?.finishedAt) assert.notEqual(a.report.id, old.report.id);
  let report;
  for (let i = 0; i < 130; i++) {
    ({ report } = await api(author, route));
    assert.equal(report.id, a.report.id);
    assert.equal(report.versionId, draft);
    if (report.finishedAt) break;
    await sleep(500);
  }
  assert.ok(report.finishedAt >= report.startedAt);
  assert.deepEqual(Object.keys(report).sort(), ["checks", "finishedAt", "id", "startedAt", "status", "versionId"]);
  assert.doesNotMatch(JSON.stringify(report), /token|cookie|atoms_author|__ATOMS__|https?:|<script|[a-f0-9]{64}/i);
  assert.equal(report.status, expectedStatus, JSON.stringify(report.checks));
  assert.ok(report.checks.some(c => c.id === rule));
  if (expectedStatus === "passed") {
    assert.ok(!["mobile", "runtime", "unknown", "load"].includes(rule));
    assert.ok(report.checks.every(c => c.status === "passed"));
  }
  const after = await api(author, path);
  assert.deepEqual(after.project, before.project);
  assert.deepEqual(after.versions, before.versions);
  assert.deepEqual(after.files, before.files);
  assert.deepEqual(after.runs, before.runs);
  console.log("PASS", rule, report.status, "版本绑定、并发合并、越权拒绝、无业务任务或源码改动");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.ok(process.argv.includes("--live"), "调用模型需要显式传入 --live");
  const model = expectedModel();
  const author = client();
  const created = await api(author, "/api/projects", {
    prompt: "开发中文演讲提词卡应用，首页显示首张卡。三张卡各有一句原创演讲正文。上一张和下一张按钮切换可见正文，适配手机。",
  });
  for (let i = 0; i < 390; i++) {
    const { run } = await api(author, "/api/runs/" + created.run.id);
    if (run.finishedAt) {
      assert.equal(run.status, "ready");
      assert.equal(run.source, "llm");
      assert.equal(run.model, model);
      await verify(author, created.project.id, "cue");
      break;
    }
    assert.ok(i < 389, "生成超时");
    await sleep(1000);
  }
}
