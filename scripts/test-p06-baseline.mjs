// Record observations, including known failures, without turning them into requirements.
// Default: offline. --live adds one isolated UI question; no development requests.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { registerHooks } from "node:module";
import { browserEnvironment, pythonExecutable } from "../src/lib/qa/python.ts";
import { visualRequest } from "../src/lib/debug/visual-request.ts";
import { isolated, seed, command } from "./test-p04-fixtures.mjs";

const live = process.argv.includes("--live");
const questionCase = process.argv.includes("--explicit") ? "B08" : "B07";
assert.ok(!process.argv.includes("--explicit") || live, "--explicit 仅用于 --live");
if (!live) process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_CONCURRENCY = "2";
process.env.ATOMS_SHARED_DEMO = "0";
const env = await isolated();
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, ctx);
}});
const { baselineDiagnosis } = await import("../src/lib/debug/diagnosis.ts");
hooks.deregister();

async function fingerprint(files) {
  const parts = await Promise.all(files.sort().map(async file => {
    const body = (await readFile(file, "utf8")).replaceAll("\r\n", "\n");
    return file + "\0" + createHash("sha256").update(body).digest("hex");
  }));
  return createHash("sha256").update(parts.join("\n")).digest("hex");
}
const sources = (await readdir("src", { recursive: true })).map(file => "src/" + file.replaceAll("\\", "/"))
  .filter(file => /\.(tsx?|css|py|m?js)$/.test(file) && file !== "src/lib/agents/contracts.ts");
const [runtime, dataset] = await Promise.all([
  fingerprint([...sources, "package.json", "package-lock.json", "tsconfig.json", "next.config.ts", "requirements.txt"]),
  fingerprint(["scripts/test-p04-fixtures.mjs", "scripts/test-p06-baseline.mjs",
    "scripts/test-p06-workspace.py", "scripts/p06-meter.mjs"]),
]);
const report = { suite: "p06.s0.v1", at: new Date().toISOString(), node: process.version,
  platform: process.platform, runtime, dataset, live };
const site = await seed(env, "site");
const plan = env.planner.validatePlan({
  goal: "查看开放提示", viewport: "desktop", steps: [{ action: "click", target: "开放时间" }],
  checks: [{ id: "open", title: "出现开放提示", target: "@page", assert: "contains",
    expected: "周末开放", required: true, role: "goal", after: 1 }],
});

function languageCases() {
  const selection = "\n请结合以下视觉检查建议调整界面，以我的要求为准。\n" +
    "草稿 V6 桌面首屏 1120 × 800 px · 画布 · 216 × 216 px，左上角 (452, 94)";
  const samples = [
    ["B01", "界面太小，设置成现在的两倍大小", 216],
    ["B02", "这块宽和高都翻一番", 216],
    ["B03", "放大至两倍，按钮都别改", 216],
    ["B04", "先不要把这里改成432×432px", 216],
    ["B05", "设置成现在的两倍大小，页面无滚动条", 432],
    ["B06", "设置成现在的两倍大小，整页不要出现滚动条", 432],
  ];
  return samples.map(([id, prompt, n]) => {
    const text = prompt + selection;
    const check = { id: "size", title: "显示尺寸", target: "@canvas", assert: "layout",
      expected: "size=" + n + "x" + n, role: "goal", required: true, after: 1 };
    let accepted = true;
    try {
      env.planner.verifySuggestion({ goal: "显示尺寸", viewport: "desktop",
        steps: [{ action: "wait", ms: 200 }], checks: [check] }, text, false);
    } catch (error) {
      if (!error.message.startsWith("无法安全复测")) throw error;
      accepted = false;
    }
    return { id, inferredSize: visualRequest(text)?.size ?? null, accepted };
  });
}

async function concurrency() {
  const a = await seed(env, "tool");
  const b = await seed(env, "general");
  const first = command(env, a);
  const add = (item, cmd = command(env, item)) => env.jobs.enqueue(item.scope, cmd, item.prompt);
  const one = add(a, first);
  let concurrentStatus;
  try {
    const replay = add(a, first);
    assert.equal(replay.job.id, one.job.id);
    assert.equal(replay.ticket, undefined);
    assert.equal(env.jobs.getJob(b.scope, one.job.id), null);
    try {
      const two = add(b);
      concurrentStatus = two.job.status;
      env.jobs.cancelJob(b.scope, two.job.id);
    } catch (err) {
      if (err.status !== 409 || !err.message.includes("另一项调试")) throw err;
      concurrentStatus = "global_debug_busy_409";
    }
  } finally {
    env.jobs.cancelJob(a.scope, one.job.id);
  }
  const resumed = add(b);
  env.jobs.cancelJob(b.scope, resumed.job.id);
  return { slots: 2, replaySameJob: true, crossScopeDenied: true, concurrentStatus, afterCancel: resumed.job.status };
}

async function browse() {
  const t0 = performance.now();
  const first = await env.qa.inspectPreview(site);
  const t1 = performance.now();
  const checks = await env.qa.runChecks({ ...site, plan });
  const t2 = performance.now();
  const trace = await env.qa.runDebugObservation({ ...site, plan });
  const t3 = performance.now();
  assert.equal(first.status, "ready");
  for (const rows of [checks, trace.checks]) {
    assert.equal(rows.find(r => r.id === "open")?.status, "failed");
    assert.equal(rows.find(r => r.id === "runtime_guard")?.status, "passed");
  }
  return { checks, ms: [t1 - t0, t2 - t1, t3 - t2, t3 - t0].map(Math.round) };
}

// The UI sees a known, actually measured failure. No mocked model replies or real user records.
async function workspace(checks) {
  assert.equal(env.llm.llmStatus("TASK").model, "qwen-plus", "请检查隔离测试的 TASK 模型配置");
  const { ticket, job } = env.jobs.enqueue(site.scope, command(env, site, "reproduce"), site.prompt);
  env.jobs.checkpoint(ticket, { ...job, plan, baseline: checks,
    diagnosis: baselineDiagnosis(site.prompt, [], "reproduced", plan, checks),
    status: "needs_review", message: "已复现目标故障。仅复现模式未修改草稿。", finishedAt: Date.now() });
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  const base = "http://127.0.0.1:" + port + (process.env.NEXT_PUBLIC_ATOMS_BASE_PATH || "");
  const child = spawn(process.execPath, ["--import", "./scripts/p06-meter.mjs",
    "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: { ...process.env, ATOMS_SHARED_DEMO: "1", NEXT_TELEMETRY_DISABLED: "1", P06_METER: "1" },
    windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const calls = [];
  child.on("message", value => {
    if (value?.kind === "p06-meter") calls.push(value);
  });
  let started = false;
  try {
    for (let i = 0; i < 80 && child.exitCode === null; i++) {
      if ((await fetch(base + "/api/projects").catch(() => null))?.ok) { started = true; break; }
      await sleep(200);
    }
    assert.ok(started, "请先构建本地生产版本并核对子路径");
    const client = spawn(pythonExecutable(), ["-X", "utf8", "scripts/test-p06-workspace.py"], {
      env: { ...browserEnvironment(), ATOMS_BASE_URL: base, P06_SLUG: site.saved.slug, P06_CASE: questionCase },
      windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    client.stdout.on("data", chunk => { output += chunk; });
    const [code] = await once(client, "close");
    report.workspace = { id: questionCase, ...JSON.parse(output || "{}"), calls,
      originalJobOnly: env.jobs.getJob(site.scope)?.id === job.id };
    assert.equal(code, 0, "本地只读追问未完成");
    assert.equal(calls.filter(c => c.phase === "start").length, 1);
    assert.equal(calls.filter(c => c.phase === "end" && c.status === 200).length, 1);
    assert.equal(env.store.listVersions(site.scope.pid).length, 1);
    assert.equal(env.store.pendingReview(site.scope.pid), null);
    report.workspace.readOnlyPass = report.workspace.originalJobOnly && report.workspace.cited &&
      report.workspace.reply === "exchange" && !calls.some(c => c.phase === "denied");
  } finally {
    report.workspace ??= { id: questionCase, calls };
    if (child.exitCode === null) {
      const exit = once(child, "exit");
      child.kill();
      await exit;
    }
  }
}

try {
  if (live) {
    await workspace((await browse()).checks);
  } else {
    report.language = languageCases();
    report.admission = await concurrency();
    report.browserMs = [];
    for (let i = 0; i < 3; i++) report.browserMs.push((await browse()).ms);
  }
  report.completed = true;
} finally {
  console.log(JSON.stringify(report));
}
