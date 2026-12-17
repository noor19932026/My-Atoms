// 仅在本机运行离线集成测试，隔离工作区数据和模型凭据。
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { pythonExecutable } from "../src/lib/qa/python.ts";

const env = {
  ...process.env,
  ATOMS_DATA_DIR: await mkdtemp(join(tmpdir(), "atoms-test-")),
  ATOMS_LLM_DISABLED: "1",
  ATOMS_SHARED_DEMO: "0",
  ATOMS_DISABLE_COMPARE: "0",
  ATOMS_DISABLE_DIAGNOSTICS: "0",
  ATOMS_DISABLE_PROTECTION: "0",
  ATOMS_DISABLE_DEBUG: "0",
  ATOMS_DEBUG_REPRODUCE_ONLY: "0",
  ATOMS_DEBUG_MAX_STEPS: "12",
  ATOMS_DEBUG_MAX_CHECKS: "6",
  NEXT_TELEMETRY_DISABLED: "1",
};
for (const name of Object.keys(env)) {
  if (name.endsWith("_API_KEY")) delete env[name];
}

// 构建器单测在自己的临时库中写入并发布 Web、数据两种版本。
// 仅复制它的测试快照，作为升级前已有项目。无模型服务必须只能读取已有制品。
process.env.ATOMS_LLM_DISABLED = "1";
delete process.env.ATOMS_DATA_DIR;
await import("./test-web-build.mjs");
const source = process.env.ATOMS_DATA_DIR;
assert.ok(source && dirname(resolve(source)) === resolve(tmpdir()), "构建单测未提供临时库");
const file = join(env.ATOMS_DATA_DIR, "platform.sqlite");
const snapshot = new DatabaseSync(join(source, "platform.sqlite"), { readOnly: true });
try {
  snapshot.prepare("VACUUM INTO ?").run(file);
} finally {
  snapshot.close();
}
const db = new DatabaseSync(file);
env.ATOMS_M1_AUTHOR = randomBytes(32).toString("hex");
const owner = createHash("sha256").update("atoms_author:" + env.ATOMS_M1_AUTHOR).digest("hex");
const published = db.prepare(`SELECT p.id, p.slug, d.version, json_type(v.spec, '$.web') AS web
  FROM projects p JOIN deployments d ON d.pid=p.id
  JOIN versions v ON v.pid=p.id AND v.id=d.version
  WHERE json_valid(p.body) AND json_extract(p.body, '$.deploymentId')=d.id`).all();
assert.equal(published.length, 2);
assert.equal(published.filter(p => p.web === "object").length, 1);
assert.equal(db.prepare("UPDATE projects SET owner=?").run(owner).changes, 2);
db.close();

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
async function verifySavedPages() {
  const webHashes = [];
  for (const project of published) {
    const author = { headers: { cookie: "atoms_author=" + env.ATOMS_M1_AUTHOR } };
    for (const path of [
      "/api/preview/" + project.id,
      "/api/projects/" + project.id + "/versions/" + project.version + "/preview",
      "/p/" + project.slug,
    ]) {
      const pub = path.startsWith("/p/");
      const response = await fetch(env.ATOMS_BASE_URL + path, pub ? {} : author);
      assert.equal(response.status, 200, path);
      const html = await response.text();
      const policy = response.headers.get("content-security-policy");
      if (project.web) {
        assert.doesNotMatch(html, /window\.__ATOMS__/);
        assert.match(policy, /connect-src 'none'/);
        assert.match(policy, /script-src 'sha256-/);
        webHashes.push(createHash("sha256").update(html).digest("hex"));
      } else {
        assert.match(html, /window\.__ATOMS__/);
        assert.match(html, /token: "[0-9a-f]{64}"/);
        assert.match(policy, /connect-src 'self'/);
      }
      if (!pub) assert.equal((await fetch(env.ATOMS_BASE_URL + path)).status, 404);
    }
  }
  assert.equal(webHashes.length, 3);
  return webHashes;
}
async function browserCheck(file) {
  const browser = spawn(pythonExecutable(), ["-X", "utf8", "scripts/" + file], { env, windowsHide: true, stdio: "inherit" });
  assert.equal((await once(browser, "exit"))[0], 0, file);
}

async function verifyCompare(enabled) {
  const { id, version } = published[0];
  const response = await fetch(env.ATOMS_BASE_URL + "/api/projects/" + id +
    "/compare?from=" + version + "&to=" + version, {
    headers: { cookie: "atoms_author=" + env.ATOMS_M1_AUTHOR },
  });
  assert.equal(response.status, enabled ? 200 : 404);
}

let server = start();
try {
  await ready(server);
  const beforeRestart = await verifySavedPages();
  await verifyCompare(true);
  for (const file of [
    "test-config.mjs", "test-agent-routing.mjs", "test-project-service.mjs", "test-agent-team.mjs",
    "test-p06-contracts.mjs", "test-p06-requests.mjs", "test-p06-decision.mjs", "test-p06-tools.mjs",
    "test-p06-joint.mjs", "test-p06-design.mjs", "test-p06-visual.mjs", "test-p06-views.mjs", "test-p06-goals.mjs", "test-derived-outcomes.mjs",
    "test-p06-candidates.mjs", "test-p06-delivery.mjs", "test-p06-collaboration.mjs", "test-p06-partial.mjs", "test-p06-activity.mjs",
    ...(process.argv.includes("--browser") ? ["test-p06-readonly.mjs", "test-p06-recovery.mjs", "test-p06-routing.mjs", "test-p07-grid.mjs",
      "test-qa-replay.mjs", "test-workspace-journal.mjs", "test-operations.mjs"] : []),
    "test-store.mjs", "test-core-integrity.mjs", "test-extensions.mjs", "test-run-lifecycle.mjs",
    "test-turn-time.mjs", "test-turn-usage-store.mjs", "test-turn-usage-failure.mjs", "test-turn-usage.mjs", "test-repair-patch.mjs", "test-plan-consistency.mjs",
    "test-turn-cache.mjs", "test-project-notes.mjs", "test-debug-progress.mjs",
    "test-project-context.mjs", "test-app-questions.mjs", "test-p07-recovery.mjs", "test-answer-evidence.mjs",
    "test-debug-plan.mjs", "test-debug-service.mjs", "test-debug-evidence.mjs", "test-agent-entry.mjs",
    ...(process.argv.includes("--browser") ? ["test-agent-loop.mjs", "test-agent-observe.mjs", "test-agent-workbench.mjs", "test-style-delivery.mjs"] : []),
    ...(process.argv.includes("--browser") ? ["test-visual-agent.mjs", "test-visual-probe.mjs", "test-visual-focus.mjs", "test-agent-sandbox.mjs",
      "test-visual-server.mjs"] : []),
    "test-debug-diagnosis-chat.mjs", "test-debug-record-replay.mjs", "test-debug-repair-scope.mjs",
    ...(process.argv.includes("--browser") ? ["test-debug-runner.mjs", "test-debug-matrix.mjs"] : []),
    "test-acceptance-ui-replay.mjs", "test-acceptance-service-lifecycle.mjs",
    "test-generation-repair-format.mjs", "test-generation-repair-build.mjs", "test-generation-intent.mjs", "test-web-model.mjs",
    ...(process.argv.includes("--browser") ? ["test-generation-repair-replay.mjs", "test-generation-delivery.mjs"] : []),
    "test-design-store.mjs", "test-design-agent.mjs", "test-design-handoff.mjs", "test-design-api.mjs",
  ]) {
    const args = !process.argv.includes("--browser") ? [] : file === "test-debug-service.mjs" ? ["--browser", "--http"] :
      ["test-p06-delivery.mjs", "test-p06-partial.mjs", "test-p06-activity.mjs", "test-workspace-journal.mjs", "test-operations.mjs"].includes(file) ? ["--browser"] : [];
    const task = spawn(process.execPath, ["scripts/" + file, ...args], { env, windowsHide: true, stdio: "inherit" });
    const [code] = await once(task, "exit");
    assert.equal(code, 0, file);
  }
  if (!process.argv.includes("--browser") && process.argv.includes("--usage")) {
    await browserCheck("test-message-footer.py");
    await browserCheck("test-turn-usage-ui.py");
    await browserCheck("test-debug-ui-offline.py");
  }
  if (process.argv.includes("--browser")) {
    await browserCheck("test-design-browser.py");
    await browserCheck("test-debug-ui-browser.py");
    await browserCheck("test-agent-ui.py");
    await browserCheck("test-p06-ui.py");
    await browserCheck("test-p06-input.py");
    await browserCheck("test-p06-candidates.py");
    await browserCheck("test-p06-activity.py");
    await browserCheck("test-visual-ui.py");
    await browserCheck("test-debug-ui-offline.py");
    await browserCheck("test-debug-diagnosis-ui.py");
    await browserCheck("test-message-footer.py");
    await browserCheck("test-turn-usage-ui.py");
    await browserCheck("test-preview-log.py");
    await browserCheck("test-acceptance-ui-replay-browser.py");
    await browserCheck("test-acceptance-service-rules.py");
    await browserCheck("test-acceptance-service-arithmetic.py");
  }
  await stop(server);
  env.ATOMS_DISABLE_COMPARE = "1";
  server = start();
  await ready(server);
  await verifyCompare(false);
  console.log("PASS 对比开关关闭后作者也不能直调接口，已有产物仍可读取");
  assert.deepEqual(await verifySavedPages(), beforeRestart, "重启后 Web 产物发生变化");
  console.log("PASS 无模型重启前后可读已有 Web 与数据项目的草稿、历史及访客版本，私有预览保持隔离");
  if (process.argv.includes("--browser")) {
    // 兼容性库含构建单测已分享的旧版本。空目录验收使用全新数据库，不清理历史作品。
    await stop(server);
    env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-empty-"));
    env.ATOMS_DISABLE_COMPARE = "0";
    delete env.ATOMS_M1_AUTHOR;
    server = start();
    await ready(server);
    await browserCheck("test-studio-browser.py");
    await browserCheck("test-resources-browser.py");
  }
  console.log("离线回归不再借助模板创建或修改项目。新建、迭代、实际发布和模型讨论请在模型验收中验证。");
} finally {
  await stop(server);
}
