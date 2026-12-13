// 仅在本机运行离线集成测试，隔离工作区数据和模型凭据。
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";

const env = {
  ...process.env,
  ATOMS_DATA_DIR: await mkdtemp(join(tmpdir(), "atoms-test-")),
  ATOMS_LLM_DISABLED: "1",
  NEXT_TELEMETRY_DISABLED: "1",
};
for (const name of Object.keys(env)) {
  if (name.endsWith("_API_KEY")) delete env[name];
}
const port = 35000 + Math.floor(Math.random() * 10000);
env.ATOMS_BASE_URL = "http://127.0.0.1:" + port;
function start() {
  return spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env, windowsHide: true, stdio: "inherit",
  });
}
async function ready(server) {
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    assert.equal(server.exitCode, null, "测试服务启动失败，请先 npm run build");
    const response = await fetch(env.ATOMS_BASE_URL + "/api/projects").catch(() => null);
    if (response?.ok) return;
  }
  assert.fail("测试服务未就绪");
}
async function stop(server) {
  if (server.exitCode !== null || server.signalCode) return;
  const exited = once(server, "exit");
  server.kill();
  await exited;
}
let server = start();
try {
  await ready(server);
  for (const file of [
    "smoke.mjs", "test-isolation.mjs", "test-store.mjs", "test-core-integrity.mjs",
    "test-p0.mjs", "test-p1.mjs", "test-community.mjs", "test-extensions.mjs",
  ]) {
    const task = spawn(process.execPath, ["scripts/" + file], { env, windowsHide: true, stdio: "inherit" });
    const [code] = await once(task, "exit");
    assert.equal(code, 0, file);
  }
  if (process.argv.includes("--browser")) {
    for (const file of [
      "test-browser.py", "test-p0-browser.py", "test-p1-browser.py", "test-studio-browser.py",
      "test-resources-browser.py", "test-community-browser.py", "test-run-history-browser.py",
    ]) {
      const browser = spawn("python", ["-X", "utf8", "scripts/" + file], { env, windowsHide: true, stdio: "inherit" });
      assert.equal((await once(browser, "exit"))[0], 0, file);
    }
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(env.ATOMS_DATA_DIR, "platform.sqlite"), { readOnly: true });
  const { slug } = db.prepare("SELECT p.slug FROM projects p JOIN deployments d ON d.pid=p.id LIMIT 1").get();
  db.close();
  await stop(server);
  server = start();
  await ready(server);
  const response = await fetch(env.ATOMS_BASE_URL + "/p/" + slug);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /window\.__ATOMS__/);
  console.log("PASS 重启后从固定产物恢复已发布页面");
} finally {
  await stop(server);
}
