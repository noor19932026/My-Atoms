// Integration smoke, with a real local server and browser. Only --live permits a model call.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { browserEnvironment, pythonExecutable } from "../src/lib/qa/python.ts";
import { command, isolated, seed } from "./test-p04-fixtures.mjs";

const live = process.argv.includes("--live");
const variant = process.argv.includes("--variant");
if (!live) process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_SHARED_DEMO = "0";
process.env.ATOMS_AGENT_READONLY = "1";
const env = await isolated();
if (live) assert.equal(env.llm.llmStatus("TASK").model, "qwen-plus", "需启用本地 qwen-plus 意图模型");
const site = await seed(env, "site");
// Bind this disposable fixture to an independent local author, without enabling shared mode.
const raw = randomBytes(32).toString("hex");
site.scope.owner = env.store.digest("atoms_author:" + raw);
env.store.debugTransaction(sql => {
  sql.prepare("UPDATE projects SET owner=? WHERE id=?").run(site.scope.owner, site.scope.pid);
});
const plan = env.planner.validatePlan({
  goal: "查看开放提示", viewport: "desktop", steps: [{ action: "click", target: "开放时间" }],
  checks: [{ id: "open", title: "出现开放提示", target: "@page", assert: "contains",
    expected: "周末开放", required: true, role: "goal", after: 1 }],
});
const checks = await env.qa.runChecks({ ...site, plan });
assert.equal(checks.find(r => r.id === "open")?.status, "failed");
assert.equal(checks.find(r => r.id === "runtime_guard")?.status, "passed");
const { ticket, job } = env.jobs.enqueue(site.scope, command(env, site, "reproduce"), site.prompt);
env.jobs.checkpoint(ticket, { ...job, plan, baseline: checks, status: "needs_review",
  message: "已复现目标故障。仅复现模式未修改草稿。", finishedAt: Date.now() });

function original() {
  return env.store.readTransaction(sql => [
    ...["runs", "debug_jobs", "proposals", "versions", "deployments", "web_preparations"].map(table =>
      sql.prepare("SELECT count(*) AS n FROM " + table).get().n),
    env.store.digest(sql.prepare("SELECT body FROM projects WHERE id=?").get(site.scope.pid).body),
  ]);
}
const before = original();
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const { port } = socket.address();
socket.close();
await once(socket, "close");
const base = "http://127.0.0.1:" + port + (process.env.NEXT_PUBLIC_ATOMS_BASE_PATH || "");
const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start",
  "-H", "127.0.0.1", "-p", String(port)], {
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" }, windowsHide: true, stdio: "ignore",
});
try {
  for (let i = 0; i < 80; i++) {
    assert.equal(child.exitCode, null, "本地服务未启动");
    if ((await fetch(base + "/api/projects").catch(() => null))?.ok) break;
    assert.ok(i < 79, "需先构建同一站点前缀的生产版");
    await sleep(200);
  }
  const ui = spawn(pythonExecutable(), ["-X", "utf8", "scripts/test-p06-readonly.py"], {
    env: { ...browserEnvironment(), ATOMS_BASE_URL: base, P06_SLUG: site.saved.slug, P06_AUTHOR: raw,
      P06_JOB: job.id, P06_LIVE: String(Number(live)), P06_VARIANT: String(Number(variant)) },
    windowsHide: true, stdio: "inherit",
  });
  const [code] = await once(ui, "exit");
  const data = env.store.readTransaction(sql => {
    const rows = sql.prepare("SELECT kind,body FROM agent_records").all();
    return {
      requests: sql.prepare("SELECT count(*) AS n FROM agent_requests").get().n,
      reservations: sql.prepare("SELECT count(*) AS n FROM requests WHERE model=1").get().n,
      decisions: rows.filter(r => r.kind === "decision").map(r => JSON.parse(r.body).capability),
      stages: rows.filter(r => r.kind === "metric").map(r => {
        const { stage, outcome, durationMs, inputTokens, outputTokens } = JSON.parse(r.body);
        return { stage, outcome, durationMs, inputTokens, outputTokens };
      }),
    };
  });
  console.log(JSON.stringify(data));
  assert.deepEqual(original(), before);
  assert.equal(data.requests, 1);
  assert.equal(data.reservations, Number(live));
  assert.equal(code, 0, "工作台追问未通过");
  assert.deepEqual(data.decisions, live ? ["task.result"] : []);
  assert.deepEqual(data.stages.map(s => s.stage).sort(), live ? ["model", "tool"] : []);
  console.log("PASS 同一请求只执行一次，无新增调试、提案、版本、发布或开发名额占用");
} finally {
  if (child.exitCode === null) {
    const stopped = once(child, "exit");
    child.kill();
    await stopped;
  }
}
