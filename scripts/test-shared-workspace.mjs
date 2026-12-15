// Uses a temporary database and the current production build. No model requests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { isolated, seed } from "./test-p04-fixtures.mjs";
import { pythonExecutable } from "../src/lib/qa/python.ts";

process.env.ATOMS_LLM_DISABLED = "1";
const fixture = await isolated();
const cookie = randomBytes(32).toString("hex");
const owner = fixture.store.digest("atoms_author:" + cookie);
const privateAuthor = { ...fixture, store: { ...fixture.store,
  uid: (prefix) => prefix === "author_" ? owner : fixture.store.uid(prefix) } };
const { saved: legacy } = await seed(privateAuthor, "data");
const live = fixture.store.publish(legacy.id, legacy.draftVersionId, null);
const resource = fixture.store.changeShare(legacy.id, owner, {
  action: "share", expectedRevision: null, expectedDeploymentId: live.deploymentId,
  title: "共享验收图书项目", description: "", author: "验收", category: "工具", allowRemix: true,
});
const otherCookie = randomBytes(32).toString("hex");
const otherOwner = fixture.store.digest("atoms_author:" + otherCookie);
const { saved: otherLegacy } = await seed({ ...fixture, store: { ...fixture.store,
  uid: (prefix) => prefix === "author_" ? otherOwner : fixture.store.uid(prefix) } }, "site");
const discussion = await import("../src/lib/design/store.ts");
const oldDiscussion = discussion.saveTurn(discussion.beginTurn({ owner: otherOwner,
  requestId: randomUUID(), action: "create", prompt: "旧讨论中的图书索引" }).turn, {
  brief: { kind: "data", title: "图书索引", goal: "管理藏书", audience: "测试用户", features: [], design: "",
    constraints: [], assumptions: [], outOfScope: [], acceptanceCriteria: [], openQuestions: ["记录哪些字段？"] },
  source: "llm", model: "storage-unit-test", ready: false, buildPrompt: "", reply: "请确认字段。",
  questions: [{ id: "fields", question: "记录哪些字段？", options: ["书名", "作者"] }],
});
const prefix = process.env.NEXT_PUBLIC_ATOMS_BASE_PATH || "";

async function serve(shared, check) {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  const origin = `http://127.0.0.1:${port}`;
  const base = origin + prefix;
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"], {
    stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
    env: { ...process.env, ATOMS_SHARED_DEMO: shared ? "1" : "0", NEXT_TELEMETRY_DISABLED: "1" },
  });

  async function request(path, { key, body, status = 200, headers } = {}) {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(10000),
      headers: { origin, ...(key ? { cookie: "atoms_author=" + key } : {}), "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(response.status, status, path);
    return response;
  }

  try {
    let ready = false;
    for (let i = 0; i < 100 && server.exitCode === null; i++) {
      if ((await fetch(base + "/api/projects", { signal: AbortSignal.timeout(2000) }).catch(() => null))?.ok) {
        ready = true;
        break;
      }
      await sleep(200);
    }
    assert.ok(ready, "测试服务启动超时");
    await check(request, base);
  } finally {
    if (server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  }
}

async function previewToken(request, path, key) {
  const html = await (await request(path, { key })).text();
  const match = html.match(/token: "([a-f0-9]{64})"/);
  assert.ok(match, "缺少预览授权");
  return { "x-app-token": match[1] };
}

const oldBooks = `/api/runtime/${legacy.id}/books`;
const oldPreview = `/api/preview/${legacy.id}`;
const oldHistory = `/api/projects/${legacy.id}/versions/${legacy.draftVersionId}/preview`;
const discussionPath = `/api/design-sessions/${oldDiscussion.id}`;
const originalBook = "启用共享前创建的图书记录 " + randomUUID();
await serve(false, async (request) => {
  await request(oldBooks, { key: cookie, headers: await previewToken(request, oldPreview, cookie),
    body: { title: originalBook, note: "旧记录" } });
  await request(oldPreview, { key: otherCookie, status: 404 });
  await request(discussionPath, { key: cookie, status: 404 });
});

let copy, sharedToken, sharedHistoryToken;
await serve(true, async (request, base) => {
  const listing = async (key) => (await (await request("/api/projects", { key })).json()).projects.map(p => p.id).sort();
  assert.deepEqual(await listing(), [legacy.id, otherLegacy.id].sort());
  await request(`/w/${legacy.slug}`);
  await request(`/api/projects/${legacy.id}/acceptance`, { key: otherCookie });
  const share = await (await request(`/api/projects/${legacy.id}/share`, { key: otherCookie })).json();
  assert.equal(share.resource.id, resource.id);
  const sessions = await (await request("/api/design-sessions", { key: cookie })).json();
  assert.equal(sessions.sessions[0].id, oldDiscussion.id);
  assert.deepEqual((await (await request(discussionPath)).json()).session.messages, oldDiscussion.messages);
  sharedToken = await previewToken(request, oldPreview, otherCookie);
  sharedHistoryToken = await previewToken(request, oldHistory);
  for (const headers of [sharedToken, sharedHistoryToken]) {
    const old = await (await request(oldBooks, { headers })).json();
    assert.ok(old.data.some(row => row.data.title === originalBook));
  }
  await request(oldBooks, { status: 403, headers: sharedHistoryToken, body: { title: "历史只读" } });
  const cancelled = await (await request(discussionPath + "/cancel", {
    key: cookie, body: { expectedRevision: oldDiscussion.revision, requestId: randomUUID() },
  })).json();
  assert.equal(cancelled.session.status, "cancelled");
  const remix = `/api/resources/${resource.id}/remix`;
  const body = { expectedRevision: resource.revision, requestId: randomUUID() };
  await request(remix, { body, status: 404, headers: { origin: "https://outside.invalid" } });
  const response = await request(remix, { key: cookie, body });
  assert.equal(response.headers.getSetCookie().length, 0);
  ({ project: copy } = await response.json());
  assert.notEqual(copy.id, legacy.id);
  const expected = [legacy.id, otherLegacy.id, copy.id].sort();
  assert.deepEqual(await listing(cookie), expected);
  assert.deepEqual(await listing(otherCookie), expected);
  assert.deepEqual(await listing(), expected);
  const detail = async (key) => (await (await request(`/api/projects/${copy.id}`, { key })).json());
  const first = await detail(cookie), second = await detail(otherCookie);
  for (const field of ["project", "files", "history", "runs", "versions"]) assert.deepEqual(first[field], second[field]);
  await request(`/w/${copy.slug}`, { key: otherCookie });
  const token = (key) => previewToken(request, `/api/preview/${copy.id}`, key);
  const runtime = `/api/runtime/${copy.id}/books`;
  const title = "共享预览测试 " + randomUUID();
  await request(runtime, { key: cookie, headers: await token(cookie), body: { title, note: "测试" } });
  const { data } = await (await request(runtime, { key: otherCookie, headers: await token(otherCookie) })).json();
  assert.ok(data.some(row => row.data.title === title));
  await request(`/p/${legacy.slug}`, { key: otherCookie });
  console.log("PASS 两个会话共享两个旧项目、已有讨论、旧预览记录和新项目，历史读写权限与跨站校验生效");
  if (process.argv.includes("--browser")) {
    const script = [
      "import sys",
      "from playwright.sync_api import expect, sync_playwright",
      "base, legacy, copy = sys.argv[1:]",
      "with sync_playwright() as api:",
      "    browser = api.chromium.launch()",
      "    for user in [browser.new_context(), browser.new_context()]:",
      "        page = user.new_page()",
      "        page.goto(base + '/projects', wait_until='networkidle')",
      "        expect(page.get_by_role('heading', name='工作区项目')).to_be_visible()",
      "        expect(page.locator(f'.gallery a[href$=\"/w/{copy}\"]').first).to_be_visible()",
      "        project = page.locator(f'.gallery a[href$=\"/w/{legacy}\"]').first",
      "        project.click()",
      "        page.wait_for_url(f'**/w/{legacy}')",
      "        expect(page.locator('iframe').first).to_be_visible(timeout=15000)",
      "    browser.close()",
    ].join("\n");
    const browser = spawn(pythonExecutable(), ["-X", "utf8", "-c", script, base, legacy.slug, copy.slug], { stdio: "inherit" });
    assert.equal((await once(browser, "exit"))[0], 0);
    console.log("PASS 两个独立 Chromium 会话打开同一项目的工作台和预览");
  }
});

await serve(false, async (request) => {
  const { projects } = await (await request("/api/projects", { key: cookie })).json();
  assert.deepEqual(projects.map(p => p.id), [legacy.id]);
  await request(`/api/projects/${legacy.id}`, { key: otherCookie, status: 404 });
  await request(`/api/projects/${copy.id}`, { key: cookie, status: 404 });
  await request(discussionPath, { key: cookie, status: 404 });
  assert.equal((await (await request(discussionPath, { key: otherCookie })).json()).session.status, "cancelled");
  await request(oldBooks, { headers: sharedToken, status: 401 });
  await request(oldBooks, { headers: sharedHistoryToken, status: 401 });
  const old = await (await request(oldBooks, { headers: await previewToken(request, oldPreview, cookie) })).json();
  assert.ok(old.data.some(row => row.data.title === originalBook));
  console.log("PASS 关闭共享模式后恢复历史项目和讨论的归属权限，共享预览授权随之失效");
});
