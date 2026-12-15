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

let copy;
await serve(true, async (request, base) => {
  const listing = async (key) => (await (await request("/api/projects", { key })).json()).projects.map(p => p.id);
  assert.deepEqual(await listing(cookie), []);
  await request(`/api/projects/${legacy.id}`, { key: cookie, status: 404 });
  await request(`/w/${legacy.slug}`, { status: 404 });
  const remix = `/api/resources/${resource.id}/remix`;
  const body = { expectedRevision: resource.revision, requestId: randomUUID() };
  await request(remix, { body, status: 404, headers: { origin: "https://outside.invalid" } });
  const response = await request(remix, { key: cookie, body });
  assert.equal(response.headers.getSetCookie().length, 0);
  ({ project: copy } = await response.json());
  assert.notEqual(copy.id, legacy.id);
  assert.deepEqual(await listing(cookie), [copy.id]);
  assert.deepEqual(await listing(otherCookie), [copy.id]);
  assert.deepEqual(await listing(), [copy.id]);
  const detail = async (key) => (await (await request(`/api/projects/${copy.id}`, { key })).json());
  const first = await detail(cookie), second = await detail(otherCookie);
  for (const field of ["project", "files", "history", "runs", "versions"]) assert.deepEqual(first[field], second[field]);
  await request(`/w/${copy.slug}`, { key: otherCookie });
  const token = async (key) => {
    const html = await (await request(`/api/preview/${copy.id}`, { key })).text();
    const match = html.match(/token: "([a-f0-9]{64})"/);
    assert.ok(match, "缺少预览授权");
    return { "x-app-token": match[1] };
  };
  const runtime = `/api/runtime/${copy.id}/books`;
  const title = "共享预览测试 " + randomUUID();
  await request(runtime, { key: cookie, headers: await token(cookie), body: { title, note: "测试" } });
  const { data } = await (await request(runtime, { key: otherCookie, headers: await token(otherCookie) })).json();
  assert.ok(data.some(row => row.data.title === title));
  await request(`/p/${legacy.slug}`, { key: otherCookie });
  console.log("PASS 两个会话及匿名浏览器共享项目、源码、历史和预览数据，旧草稿与跨站写入仍受限");
  if (process.argv.includes("--browser")) {
    const script = [
      "import sys",
      "from playwright.sync_api import expect, sync_playwright",
      "base, slug = sys.argv[1:]",
      "with sync_playwright() as api:",
      "    browser = api.chromium.launch()",
      "    for user in [browser.new_context(), browser.new_context()]:",
      "        page = user.new_page()",
      "        page.goto(base + '/projects', wait_until='networkidle')",
      "        expect(page.get_by_role('heading', name='工作区项目')).to_be_visible()",
      "        project = page.locator(f'.gallery a[href$=\"/w/{slug}\"]').first",
      "        project.click()",
      "        page.wait_for_url(f'**/w/{slug}')",
      "        expect(page.locator('iframe').first).to_be_visible(timeout=15000)",
      "    browser.close()",
    ].join("\n");
    const browser = spawn(pythonExecutable(), ["-X", "utf8", "-c", script, base, copy.slug], { stdio: "inherit" });
    assert.equal((await once(browser, "exit"))[0], 0);
    console.log("PASS 两个独立 Chromium 会话打开同一项目的工作台和预览");
  }
});

await serve(false, async (request) => {
  const { projects } = await (await request("/api/projects", { key: cookie })).json();
  assert.deepEqual(projects.map(p => p.id), [legacy.id]);
  await request(`/api/projects/${legacy.id}`, { key: otherCookie, status: 404 });
  await request(`/api/projects/${copy.id}`, { key: cookie, status: 404 });
  console.log("PASS 关闭共享模式可重新访问原工作区，演示数据保留在独立工作区");
});
