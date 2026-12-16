// S1-06 independent comparison. Defaults to model-disabled checks. --live permits
// one real qwen-plus call per selected case. Never execute or rewrite the S0 sampler.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { eventLog, metric, snapshot } from "../src/lib/agents/contracts.ts";
import { browserEnvironment, pythonExecutable } from "../src/lib/qa/python.ts";
import { command, isolated, seed } from "./test-p04-fixtures.mjs";

const questions = { B07: "刚才为什么修改失败了？", B08: "刚才为什么修改失败了？先不要改。", D02: "上一个没弄成是咋回事" };
const args = process.argv.slice(2);
const live = args.includes("--live");
const flags = args.filter(a => a !== "--live");
const selected = flags[0] === "--case" ? flags[1] : flags[0]?.match(/^--case=(.+)$/)?.[1];
if (flags.length && (!Object.hasOwn(questions, selected) || flags.length !== (flags[0] === "--case" ? 2 : 1)))
  throw Error("用法 node scripts/test-p06-compare.mjs [--case B07|B08|D02] [--live]");
if (!live) process.env.ATOMS_LLM_DISABLED = "1";
Object.assign(process.env, { ATOMS_SHARED_DEMO: "0", ATOMS_AGENT_READONLY: "1", ATOMS_DISABLE_DIAGNOSTICS: "0",
  ATOMS_CONCURRENCY: "2", NEXT_TELEMETRY_DISABLED: "1" });
const hash = value => createHash("sha256").update(value).digest("hex");
const build = async () => hash(await readFile(".next/BUILD_ID"));
const guarded = ["projects", "runs", "debug_jobs", "proposals", "versions", "deployments",
  "artifacts", "web_preparations", "agent_preparation_results", "exchanges", "protections"];
function capture(store) {
  return store.readTransaction(sql => Object.fromEntries(guarded.map(name => {
    const rows = sql.prepare("SELECT * FROM " + name + " ORDER BY rowid").all();
    return [name, { count: rows.length, digest: hash(JSON.stringify(rows)) }];
  })));
}

function audit(env, site, job, before) {
  const after = capture(env.store);
  const changed = guarded.filter(name => before[name].digest !== after[name].digest);
  const delta = Object.fromEntries(guarded.map(name => [name, after[name].count - before[name].count]));
  return env.store.readTransaction(sql => {
    const requests = sql.prepare("SELECT task_id,snapshot,lease FROM agent_requests").all();
    const saved = requests[0];
    const view = saved && snapshot.parse(JSON.parse(saved.snapshot));
    const events = saved ? eventLog.parse(sql.prepare("SELECT body FROM agent_events WHERE task_id=? ORDER BY seq")
      .all(saved.task_id).map(r => JSON.parse(r.body))) : [];
    const records = sql.prepare("SELECT task_id,kind,body FROM agent_records").all();
    const decisions = records.filter(r => r.kind === "decision").map(r => JSON.parse(r.body));
    const spans = records.filter(r => r.kind === "metric").map(r => metric.parse(JSON.parse(r.body)));
    const taskOnly = decisions.length === 1 && decisions[0].action === "inspect" && decisions[0].capability === "task.result";
    const metrics = spans.map(({ stage, durationMs, inputTokens, outputTokens, outcome }) =>
      ({ stage, durationMs, inputTokens, outputTokens, outcome }));
    return { requests: requests.length, decisions: decisions.length, taskOnly, metrics,
      reservations: sql.prepare("SELECT count(*) AS n FROM requests WHERE model=1").get().n,
      terminal: view?.terminal ?? null, code: view?.code ?? null, events: events.map(e => e.kind),
      linked: !!view && saved.lease === null && view.task.baseVersionId === site.saved.draftVersionId &&
        view.lastSeq === events.length && events.every(e => e.taskId === saved.task_id && e.requestId === view.requestId) &&
        records.every(r => r.task_id === saved.task_id) && (!live ||
          (view.resultRef === job.id && events.slice(1).every(e => e.resultRef === job.id))),
      changed, delta };
  });
}

async function runCase(row) {
  row.stage = "prepare";
  const env = await isolated();
  if (live) {
    row.stage = "qwen_config";
    assert.equal(process.env.ATOMS_LLM_DISABLED, "0");
    assert.equal(env.llm.llmStatus("TASK").model, "qwen-plus");
  }
  row.stage = "fixture";
  const hooks = registerHooks({ resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  } });
  const { baselineDiagnosis } = await import("../src/lib/debug/diagnosis.ts");
  hooks.deregister();
  const site = await seed(env, "site");
  const author = randomBytes(32).toString("hex");
  site.scope.owner = env.store.digest("atoms_author:" + author);
  env.store.debugTransaction(sql =>
    sql.prepare("UPDATE projects SET owner=? WHERE id=?").run(site.scope.owner, site.scope.pid));
  const plan = env.planner.validatePlan({ goal: "查看开放提示", viewport: "desktop",
    steps: [{ action: "click", target: "开放时间" }], checks: [{ id: "open", title: "出现开放提示",
      target: "@page", assert: "contains", expected: "周末开放", required: true, role: "goal", after: 1 }] });
  const checks = await env.qa.runChecks({ ...site, plan });
  const failed = checks.find(c => c.id === "open");
  assert.ok(failed?.status === "failed" && failed.actual === "可见内容不匹配");
  assert.equal(checks.find(c => c.id === "runtime_guard")?.status, "passed");
  const { ticket, job } = env.jobs.enqueue(site.scope, command(env, site, "reproduce"), site.prompt);
  env.jobs.checkpoint(ticket, { ...job, plan, baseline: checks,
    diagnosis: baselineDiagnosis(site.prompt, [], "reproduced", plan, checks),
    status: "needs_review", message: "已复现目标故障。仅复现模式未修改草稿。", finishedAt: Date.now() });
  row.fixture = "browser_failed_runtime_passed";
  const before = capture(env.store);
  row.stage = "server";
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  const origin = "http://127.0.0.1:" + port;
  const base = origin + (process.env.NEXT_PUBLIC_ATOMS_BASE_PATH || "");
  const question = questions[row.id];
  const child = spawn(process.execPath, ["--import", "./scripts/p06-compare-meter.mjs",
    "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: { ...process.env, P06_COMPARE_METER: "1", P06_LOCAL_ORIGIN: origin,
      P06_COMPARE_LIVE: live ? "1" : "0", P06_INPUT_HASH: hash(JSON.stringify([question, site.prompt])) },
    windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  child.on("message", message => {
    if (message?.tag === "p06-compare") row.meter.push(message.row);
  });
  try {
    for (let i = 0; i < 80; i++) {
      assert.equal(child.exitCode, null);
      if ((await fetch(base + "/api/projects").catch(() => null))?.ok) break;
      assert.ok(i < 79);
      await sleep(200);
    }
    row.stage = "browser";
    const ui = spawn(pythonExecutable(), ["-X", "utf8", "scripts/test-p06-compare.py"], {
      env: { ...browserEnvironment(), ATOMS_BASE_URL: base, P06_AUTHOR: author, P06_SLUG: site.saved.slug,
        P06_JOB: job.id, P06_QUESTION: question },
      stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 180000,
    });
    let output = "";
    ui.stdout.on("data", data => { output += data; });
    const [exit] = await once(ui, "close");
    row.ui = JSON.parse(output);
    row.ui.exit = exit;
  } finally {
    if (child.exitCode === null) {
      const stopped = once(child, "exit");
      child.kill();
      await stopped;
    }
    row.audit = audit(env, site, job, before);
  }
  row.stage = "assessment";
  const { ui, audit: a, meter } = row;
  const model = a.metrics.find(m => m.stage === "model");
  const tool = a.metrics.find(m => m.stage === "tool");
  const [input, result] = meter;
  const checksByName = {
    browser: ui.exit === 0 && ui.stage === "done" && ui.consistent && ui.terminalMs !== null,
    receipt: ui.httpStatus === 202 && ui.receiptMs !== null,
    replay: ui.sameReceipt && ui.conflictRejected && a.requests === 1 && a.reservations === Number(live),
    scoped: a.linked,
    unchanged: a.changed.length === 0,
    payload: live ? meter.length === 2 && input?.kind === "start" && result?.kind === "end" && result.status === 200 &&
      model?.outcome === "ok" && result.inputTokens === model.inputTokens && result.outputTokens === model.outputTokens :
      meter.length === 0,
    action: live ? a.taskOnly && a.metrics.length === 2 && tool?.outcome === "ok" :
      a.decisions === 0 && !a.metrics.length,
    visible: live ? a.terminal === "completed" && ui.answerMatches && ui.cited && ui.visibleAnswerMs !== null &&
      a.events.join(",") === "received,understood,evidence_ready,completed" :
      a.terminal === "blocked" && a.code === "model_unavailable" && ui.retained,
  };
  row.failures = Object.keys(checksByName).filter(name => !checksByName[name]);
  row.passed = !row.failures.length;
  row.stage = "done";
}

async function isolatedCase(id) {
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(temp, "p06-case-"));
  try {
    const worker = spawn(process.execPath, [process.argv[1], "--case", id, ...(live ? ["--live"] : [])], {
      env: { ...process.env, TEMP: directory, TMP: directory, TMPDIR: directory, P06_COMPARE_WORKER: "1" },
      windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    worker.stdout.on("data", data => { output += data; });
    const [code] = await once(worker, "close");
    if (code !== 0) throw Error();
    return JSON.parse(output);
  } catch {
    return { id, stage: "worker", passed: false, meter: [], failures: ["worker"] };
  } finally {
    // Only this newly created worker's temporary fixture. Its SQLite connections are now closed.
    assert.equal(await realpath(directory), directory);
    assert.equal(path.dirname(directory), temp);
    assert.match(path.basename(directory), /^p06-case-[\w-]+$/);
    await rm(directory, { recursive: true, maxRetries: 4, retryDelay: 250 });
  }
}

if (process.env.P06_COMPARE_WORKER === "1") {
  const row = { id: selected, at: new Date().toISOString(), passed: false, meter: [] };
  try {
    await runCase(row);
  } catch {
    row.failures = [row.stage];
  }
  console.log(JSON.stringify(row));
} else {
  const [old, buildId] = await Promise.all([readFile("docs/p0-6-s0/baseline.json", "utf8"), build()]);
  const baseline = JSON.parse(old);
  const cases = [];
  for (const id of selected ? [selected] : Object.keys(questions)) {
    const row = await isolatedCase(id);
    const prior = baseline.workspace.find(entry => entry.id === id);
    row.s0 = prior ? { receiptMs: prior.receiptMs, httpBodyMs: prior.httpBodyMs,
      visibleAnswerMs: prior.visibleAnswerMs, readOnlyPass: prior.readOnlyPass } : null;
    row.readOnlyPass = live ? row.passed : null;
    const answer = row.ui?.answerMatches && row.ui.cited ? row.ui.visibleAnswerMs : null;
    const times = [row.ui?.understandingMs, answer].filter(Number.isFinite);
    row.firstFeedbackMs = times.length ? Math.min(...times) : null;
    row.answerDeltaMs = row.readOnlyPass && Number.isFinite(prior?.visibleAnswerMs) ? answer - prior.visibleAnswerMs : null;
    cases.push(row);
  }
  const stableBuild = buildId === await build();
  const passed = stableBuild && cases.every(row => row.passed);
  const calls = cases.flatMap(row => row.meter.filter(entry => entry.kind === "start"));
  const usage = cases.flatMap(row => row.meter.filter(entry => entry.kind === "end"));
  const sum = key => usage.length === calls.length && usage.every(r => Number.isInteger(r[key])) ?
    usage.reduce((total, r) => total + r[key], 0) : null;
  console.log(JSON.stringify({ suite: "p06.s1.compare.v1", live, buildId, stableBuild, node: process.version,
    viewport: [1420, 930], subpath: !!process.env.NEXT_PUBLIC_ATOMS_BASE_PATH, s0: hash(old),
    passed, cases, usage: { requests: calls.length, inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), cost: null } }));
  if (!passed) process.exitCode = 1;
}
