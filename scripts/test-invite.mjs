// Disposable server, existing artifacts and test-only codes. No model access.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { local } from "./p06-local.mjs";
import { browserEnvironment, pythonExecutable } from "../src/lib/qa/python.ts";

assert.ok(!process.argv.includes("--live"));
const codes = execFileSync(process.execPath, ["scripts/generate-invite.mjs", "2"], { encoding: "utf8" }).trim().split(",");
assert.ok(new Set(codes).size === 2 && codes.every(c => /^[A-Za-z0-9_-]{32}$/.test(c)));
const settings = { ATOMS_SHARED_DEMO: "1", ATOMS_INVITE_REQUIRED: "1", ATOMS_INVITE_CODES: codes.join(",") };
let old;
await local(async ({ author, base, meter, env }) => {
  const { saved, run } = await author().fixture("data", ["图书登记", "登记图书"]);
  const web = await author().fixture("site");
  const pid = saved.id;
  const path = "/api/projects/" + pid;
  const call = (url, body, cookie = "", headers = {}) => fetch(base + url, {
    method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", cookie, ...headers },
    body: body && JSON.stringify(body),
  });
  const mode = async cookie => (await (await call("/api/invite", undefined, cookie)).json()).access;
  assert.equal(await mode(), "viewer");
  for (const url of ["/", "/projects", "/w/" + saved.slug, "/api/projects", path, "/api/preview/" + web.saved.id]) {
    const r = await call(url);
    assert.equal(r.status, 200, url);
    const text = await r.text();
    assert.ok(!codes.some(c => text.includes(c)));
    if (url.endsWith(web.saved.id)) assert.ok(text.includes("id=\"root\"") || text.includes("id=root"));
  }
  const payload = { versionId: saved.draftVersionId, expectedDeploymentId: null };
  const files = (await readdir("src/app/api", { recursive: true })).filter(file => file.endsWith("route.ts"));
  let count = 0;
  for (const file of files) {
    const route = file.replaceAll("\\", "/").replace("/route.ts", "");
    if (route === "invite" || route.startsWith("runtime/")) continue;
    if (!/export (?:async )?(?:const|function) POST/.test(await readFile("src/app/api/" + file, "utf8"))) continue;
    const url = "/api/" + route.replace("[id]", route.startsWith("runs/") ? run.id : pid).replace(/\[\w+\]/g, "other");
    const r = await call(url, payload);
    assert.ok([403, 404].includes(r.status), url + " unexpectedly returned " + r.status);
    count++;
  }
  assert.ok(count >= 24);
  assert.equal(env.store.ownedProject(env.store.projectScope(pid, null).owner, pid).publishedVersionId, undefined);
  console.log("PASS 只读浏览，拒绝 " + count + " 个开发接口，未发布草稿");
  const verify = code => call("/api/invite", { code });
  assert.equal((await verify("invalid")).status, 403);
  assert.equal((await call("/api/invite", { code: codes[0] }, "", { origin: "https://invalid.example" })).status, 403);
  const login = await verify(codes[0]);
  assert.equal(login.status, 200);
  const header = login.headers.get("set-cookie");
  assert.ok(/HttpOnly/i.test(header) && /SameSite=lax/i.test(header) && !header.includes(codes[0]));
  const cookie = header.split(";")[0];
  old = cookie;
  assert.equal(await mode(cookie), "editor");
  assert.equal(await mode(cookie + "1"), "viewer");
  assert.equal(await mode(), "viewer");
  assert.equal((await verify(codes[1])).status, 200);
  assert.equal((await call("/api/projects", { prompt: "生成一个新应用" }, cookie)).status, 503);
  assert.equal((await call(path + "/publish", payload, cookie)).status, 200);
  console.log("PASS 双码验证、跨站拒绝、篡改拒绝、授权后进入正常模型检查及发布流程");

  const token = async (url, grant) => {
    const html = await (await call(url, undefined, grant)).text();
    const match = html.match(/token: "([a-f0-9]{64})"/);
    assert.ok(match);
    return match[1];
  };
  const draft = "/api/preview/" + pid;
  const records = "/api/runtime/" + pid + "/books";
  const read = await token(draft), write = await token(draft, cookie), live = await token("/p/" + saved.slug);
  const record = { title: "示例", note: "试读" };
  for (const [grant, status] of [[read, 403], [write, 200], [live, 200]]) {
    const r = await call(records, record, "", { "x-app-token": grant });
    assert.equal(r.status, status);
  }
  const get = await call(records, undefined, "", { "x-app-token": read });
  assert.equal((await get.json()).data.length, 1);
  for (const method of ["PATCH", "DELETE"]) {
    const r = await fetch(base + records, { method, headers: { "x-app-token": read }, body: "{}" });
    assert.equal(r.status, 403);
  }
  console.log("PASS 数据应用只读预览拒绝增改删，编辑预览和已发布访客正常操作");
  if (process.argv.includes("--browser")) {
    const child = spawn(pythonExecutable(), ["-X", "utf8", "scripts/test-invite.py"], {
      env: { ...browserEnvironment(), ATOMS_BASE_URL: base, TEST_SLUG: saved.slug },
      stdio: ["pipe", "inherit", "inherit"], windowsHide: true,
    });
    child.stdin.end(codes[0]);
    assert.equal((await once(child, "exit"))[0], 0);
  }
  assert.equal(meter.length, 0);
}, settings);

for (const [required, list, expected] of [["1", codes[1], "viewer"], ["1", "", "viewer"], ["0", "", "open"]]) {
  await local(async ({ base }) => {
    const status = await fetch(base + "/api/invite", { headers: { cookie: old } });
    assert.equal((await status.json()).access, expected);
  }, { ...settings, ATOMS_INVITE_REQUIRED: required, ATOMS_INVITE_CODES: list });
}
console.log("PASS 删除邀请码后旧会话失效，空列表保持只读，关闭后恢复原模式");
