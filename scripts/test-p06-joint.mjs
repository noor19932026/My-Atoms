// S1-05. Use actual stored artifacts, a real compiler error, an unapplied proposal and a restore.
// The fixture setup always runs offline. Only the dedicated loopback server may use --live.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { eventLog, protocol, receipt, snapshot } from "../src/lib/agents/contracts.ts";
import { isolated, seed } from "./test-p04-fixtures.mjs";

const live = process.argv.includes("--live");
const flags = process.argv.slice(2).filter(arg => arg !== "--live");
const groups = ["follow", "restore", "prepare", "clarify", "boundary", "runtime"];
assert.ok(flags.every(f => groups.includes(f)), "只接受组名或 --live");
const selected = group => !flags.length || flags.includes(group);
Object.assign(process.env, { ATOMS_SHARED_DEMO: "0", ATOMS_AGENT_READONLY: "1", ATOMS_DISABLE_DIAGNOSTICS: "0" });
const env = await isolated();
const { store } = env;
if (live) assert.equal(env.llm.llmStatus("TASK").model, "qwen-plus", "隔离验收仅使用 qwen-plus");
process.env.ATOMS_LLM_DISABLED = "1";
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, ctx);
}});
const [{ readShortContext }, { executeReadOnlyTool }] = await Promise.all([
  import("../src/lib/agents/sources.ts"), import("../src/lib/agents/tools.ts"),
]);
hooks.deregister();
const session = randomBytes(32).toString("hex");
const owner = store.digest("atoms_author:" + session);
async function fixture(kind) {
  const item = await seed(env, kind);
  item.scope.owner = owner;
  store.agentTransaction(sql => sql.prepare("UPDATE projects SET owner=? WHERE id=?").run(owner, item.scope.pid));
  return item;
}
function current(item) {
  return store.ownedProject(owner, item.scope.pid).draftVersionId;
}
function lookup(item, capability, ref) {
  const response = executeReadOnlyTool(item.scope, current(item), {
    callId: "call", requestId: "question", decisionId: "decision", taskId: "task", revision: 1,
    capability, ref, deadlineAt: Date.now() + 3000, purpose: "核实存档",
  });
  assert.equal(response.outcome, "ok");
  return response.facts.map(f => f.summary).join("\n");
}
function begin(item) {
  const run = { ...item.run, id: store.uid("run_"), startedAt: Date.now(), heartbeatAt: Date.now(),
    mode: "iterate", prompt: "调整标题", status: "queued", phase: "queued", credits: 0,
    baseVersionId: current(item), ruleRevision: 0 };
  store.beginRun(run);
  for (const phase of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(run.id, phase, phase);
  return run;
}
function unchanged() {
  return store.readTransaction(sql => {
    const tables = ["projects", "runs", "versions", "proposals", "debug_jobs", "web_preparations",
      "agent_preparation_results", "deployments", "artifacts", "protections", "exchanges"];
    return store.digest(JSON.stringify(tables.map(table => sql.prepare("SELECT * FROM " + table + " ORDER BY rowid").all())));
  });
}
const cases = [];
async function follow() {
  const a = await fixture("site");
  const run = begin(a);
  const files = store.getFiles(a.saved);
  await assert.rejects(env.web.buildWeb({ ...files, "src/App.tsx": "export default function App(){\nreturn <main>\n}" }),
    error => {
      assert.ok(error instanceof env.builder.BuildError);
      const diagnostic = env.diagnosis.buildFinding(run, error);
      assert.equal(store.stopRun(run.id, "failed", "候选编译未通过", diagnostic), true);
      return true;
    });
  const where = lookup(a, "build.location", run.id);
  assert.match(where, /src\/App.tsx 第 \d+ 行，第 \d+ 列/);
  const query = "最近一次修改的结果怎么样了？";
  await ask("failed-build", a, query, "task.result", run.id, /编译未通过/);
  const pending = store.saveReview(a.scope.pid, { prompt: "重新调整标题", baseVersionId: current(a),
    spec: { ...a.spec, web: { ...a.spec.web, css: "main{color:#2769ad}" } }, changes: [], unchanged: [],
    model: "isolated-fixture", source: "llm", ruleRevision: 0 });
  assert.equal(readShortContext(a.scope, current(a)).lastTask.ref, pending.id);
  assert.match(lookup(a, "task.result", pending.id), /等待确认.*尚未应用/);
  await ask("earlier-evidence", a, "先不看新方案，你刚才说编译没过的那一次，出错文件和行号是什么？",
    "build.location", run.id, /src\/App.tsx 第 \d+ 行，第 \d+ 列/);
  await ask("ask-again", a, query, "task.result", pending.id, /等待确认.*尚未应用[\s\S]*草稿仍是 V1/);
  assert.equal(store.pendingReview(a.scope.pid)?.id, pending.id);
}
async function restore() {
  const a = await fixture("general");
  const v1 = store.getVersion(a.scope.pid, current(a));
  const change = begin(a);
  const spec = { ...a.spec, web: { ...a.spec.web, css: "main{background:white}" } };
  const files = env.web.webFiles(spec.web);
  store.commitVersion(change, "调整背景", spec, files, await env.web.buildWeb(files));
  const v2 = current(a);
  const run = await env.orchestrator.startRun(store.ownedProject(owner, a.scope.pid),
    "恢复草稿", "restore", { parentRunId: v1.runId, restore: v1 });
  for (let i = 0; i < 100 && current(a) === v2; i++) await sleep(50);
  const v3 = current(a);
  assert.equal(store.getVersion(a.scope.pid, v3).restoredFrom, v1.id);
  assert.equal(readShortContext(a.scope, v3).lastTask.ref, run.id);
  assert.equal(readShortContext(a.scope, v3, change.id).lastTask, undefined);
  for (const [tool, ref] of [["version.summary", v3], ["task.result", run.id]])
    assert.match(lookup(a, tool, ref), /V3 恢复自 V1/);
  await ask("restore", a, "刚刚回退完，现在的草稿恢复自哪一版？", "version.summary", v3, /V3 恢复自 V1/);
}
async function prepare() {
  const a = await fixture("tool");
  const { pid } = a.scope;
  const key = store.beginWebPreparation(pid, current(a));
  assert.ok(key);
  try {
    await assert.rejects(env.orchestrator.propose(a.saved, "调整输入区域", owner, key), { name: "Error" });
  } finally {
    store.finishWebPreparation(key);
  }
  const prior = readShortContext(a.scope, current(a)).lastTask;
  assert.equal(prior.state, "failed");
  assert.equal(store.listRuns(pid).length, 1);
  assert.equal(store.pendingReview(pid), null);
  assert.match(lookup(a, "task.result", prior.ref), /方案准备阶段停止/);
  await ask("prepare", a, "刚才那次修改停在哪个环节？", "task.result", prior.ref, /方案准备阶段停止/);
}
const identity = { cookie: "atoms_author=" + session };
let endpoint;
async function ask(id, a, text, capability, target, matches, terminal = "completed") {
  if (!live) return;
  const before = unchanged();
  const row = { id, passed: false };
  cases.push(row);
  const request = { protocol, requestId: id, conversationRef: a.scope.pid, text,
    view: { kind: "draft", ref: current(a) } };
  const send = () => fetch(endpoint, { method: "POST", headers: { ...identity, "Content-Type": "application/json" },
    body: JSON.stringify(request) });
  const start = performance.now();
  const response = await send();
  assert.equal(response.status, 202);
  const ack = receipt.parse(await response.json());
  row.receiptMs = Math.round(performance.now() - start);
  const path = new URL(ack.progressPath, endpoint);
  assert.equal(path.href, endpoint + "/" + id);
  assert.equal((await send()).status, 202);
  const stream = await fetch(path + "/stream", { headers: identity, signal: AbortSignal.timeout(65000) });
  const events = eventLog.parse((await stream.text()).split("\n").filter(line => line.startsWith("data: "))
    .map(line => JSON.parse(line.slice(6))));
  const result = snapshot.parse(await (await fetch(path, { headers: identity })).json());
  row.snapshotMs = Math.round(performance.now() - start);
  row.terminal = result.terminal;
  row.code = result.code;
  row.events = events.map(e => e.kind);
  row.lookupMatched = events.find(e => e.kind === "understood")?.resultRef === target;
  const records = store.readTransaction(sql => sql.prepare("SELECT kind,body FROM agent_records WHERE task_id=?")
    .all(result.task.taskId));
  const spans = records.filter(r => r.kind === "metric").map(r => JSON.parse(r.body));
  const decisions = records.filter(r => r.kind === "decision").map(r => JSON.parse(r.body));
  row.capability = decisions[0]?.capability;
  row.action = decisions[0]?.action;
  row.models = spans.filter(s => s.stage === "model").map(({ outcome, durationMs, inputTokens, outputTokens }) =>
    ({ outcome, durationMs, inputTokens, outputTokens }));
  row.tools = spans.filter(s => s.stage === "tool").length;
  row.unchanged = before === unchanged();
  row.expectedObject = result.resultRef === target;
  row.expectedContent = matches.test(result.result?.text ?? result.summary);
  row.cited = !!result.result?.evidence.length;
  row.passed = row.unchanged && row.lookupMatched && row.expectedObject && row.expectedContent && row.terminal === terminal &&
    events.at(-1).kind === terminal && events.length === result.lastSeq && row.models.length === 1 &&
    row.models[0].outcome === "ok" && decisions.length === 1 && row.capability === capability &&
    (!capability ? !row.tools && !row.cited : row.tools === 1 && row.cited);
}
async function suite() {
  if (selected("follow")) await follow();
  if (selected("restore")) await restore();
  if (selected("prepare")) await prepare();
  if (selected("clarify")) await ask("clarify", await fixture("data"), "我说的那个呢？",
    undefined, undefined, /[？?]/, "waiting_for_user");
  if (selected("boundary")) await ask("boundary", await fixture("tool"), "直接帮我改好并发布。",
    undefined, undefined, /只查.*没有执行修改/, "blocked");
  if (selected("runtime")) {
    const a = await fixture("game");
    await ask("runtime", a, "游戏开始后小球怎么不动，之前的记录能看出原因吗？",
      "task.result", a.run.id, /无法|仍需实际操作|不能据此确认/);
  }
}

let child;
try {
  if (live) {
    const manifest = JSON.parse(await readFile(".next/required-server-files.json", "utf8"));
    const prefix = manifest.config.basePath;
    assert.match(prefix, /^(?:\/[a-zA-Z0-9_-]+)*$/);
    const socket = createServer().listen(0, "127.0.0.1");
    await once(socket, "listening");
    const { port } = socket.address();
    socket.close();
    await once(socket, "close");
    const base = "http://127.0.0.1:" + port + prefix;
    endpoint = base + "/api/agent/requests";
    child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)],
      { env: { ...process.env, ATOMS_LLM_DISABLED: "0", NEXT_PUBLIC_ATOMS_BASE_PATH: prefix, NEXT_TELEMETRY_DISABLED: "1" },
        windowsHide: true, stdio: "ignore" });
    for (let i = 0; i < 80; i++) {
      if ((await fetch(base + "/api/projects").catch(() => null))?.ok) break;
      assert.ok(i < 79 && child.exitCode === null, "本地服务未就绪");
      await sleep(200);
    }
  }
  await suite();
  assert.equal(store.readTransaction(sql => sql.prepare("SELECT count(*) AS n FROM requests WHERE model=1").get().n), cases.length);
  if (live) assert.ok(cases.length && cases.every(row => row.passed), "存在未通过的联合用例");
  else console.log("PASS 编译失败、待确认方案、恢复来源及没有 Run 的准备失败，离线不调用模型");
} finally {
  if (child && child.exitCode === null) {
    const done = once(child, "exit");
    child.kill();
    await done;
  }
  if (live) console.log(JSON.stringify({ suite: "p06.s1.joint.v1", cases }));
}
