// S1-05. Exercise a local production build against only a failure-injection loopback port.
// No valid model decision is generated. No real user database, API key or external service is needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { isolated, seed } from "./test-p04-fixtures.mjs";
import { protocol, receipt, snapshot, event } from "../src/lib/agents/contracts.ts";

const manifest = JSON.parse(await readFile(".next/required-server-files.json", "utf8"));
const prefix = manifest.config.basePath ?? "";
assert.match(prefix, /^(?:\/[a-zA-Z0-9_-]+)*$/);
if (process.env.NEXT_PUBLIC_ATOMS_BASE_PATH !== undefined)
  assert.equal(process.env.NEXT_PUBLIC_ATOMS_BASE_PATH, prefix, "当前路径与本地构建不符");
Object.assign(process.env, { ATOMS_LLM_DISABLED: "1", ATOMS_SHARED_DEMO: "0", NEXT_PUBLIC_ATOMS_BASE_PATH: prefix });
const env = await isolated();
async function project(kind, token = randomBytes(32).toString("hex")) {
  const { saved, run } = await seed(env, kind);
  env.store.agentTransaction(sql => sql.prepare("UPDATE projects SET owner=? WHERE id=?")
    .run(env.store.digest("atoms_author:" + token), saved.id));
  return { token, task: run.id, pid: saved.id, version: saved.draftVersionId };
}
const a = await project("site"), b = await project("tool"), other = await project("general", a.token);
const original = () => env.store.readTransaction(sql => [
  ...["runs", "debug_jobs", "proposals", "versions", "deployments", "web_preparations", "exchanges"].map(table =>
    sql.prepare("SELECT count(*) AS n FROM " + table).get().n),
  ...sql.prepare("SELECT body FROM projects ORDER BY id").all().map(row => env.store.digest(row.body)),
]);
const before = original();

const host = "127.0.0.1";
async function listen(server) {
  server.listen(0, host);
  await once(server, "listening");
  return server.address().port;
}
const calls = [];
let fault = "hold";
const local = createServer((req, res) => {
  req.resume();
  if (req.method !== "POST" || req.url !== "/chat/completions") {
    res.writeHead(404).end();
    return;
  }
  calls.push(res);
  if (fault === "unavailable") res.writeHead(503).end();
  if (fault === "invalid") res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
});
const localPort = await listen(local);
const children = new Set();
async function until(probe, timeout = 8000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await sleep(100);
  } while (Date.now() < deadline);
  throw Error("未在期限内观察到目标状态");
}
async function start({ enabled = true, missing = false, timeout = 45000 } = {}) {
  const socket = createServer();
  const port = await listen(socket);
  await new Promise(resolve => socket.close(resolve));
  const sys = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(PATH|SystemRoot|TEMP|TMP|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|COMSPEC|PATHEXT)$/i.test(k)));
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", host, "-p", String(port)], {
    windowsHide: true, stdio: "ignore",
    env: { ...sys, ATOMS_DATA_DIR: process.env.ATOMS_DATA_DIR, ATOMS_SHARED_DEMO: "0", NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_ATOMS_BASE_PATH: prefix, ATOMS_AGENT_READONLY: enabled ? "1" : "0",
      ATOMS_LLM_DISABLED: "0", LLM_INTENT_PROVIDER: "P06LOCAL", LLM_INTENT_MODEL: "local-fault-test",
      P06LOCAL_BASE_URL: "http://" + host + ":" + localPort, P06LOCAL_API_KEY: missing ? "" : "local-fault-only",
      LLM_TASK_TIMEOUT_MS: String(timeout), ATOMS_REQUESTS_PER_MINUTE: "100" },
  });
  children.add(child);
  const base = "http://" + host + ":" + port + prefix;
  await until(async () => {
    assert.equal(child.exitCode, null, "隔离服务启动失败");
    return (await fetch(base + "/api/projects").catch(() => null))?.ok;
  }, 20000);
  return { child, path: base + "/api/agent/requests" };
}
async function stop(child) {
  if (child.exitCode === null && !child.signalCode) {
    const end = once(child, "exit");
    child.kill("SIGKILL");
    await end;
  }
  children.delete(child);
}
const input = (requestId, user = a) => ({
  protocol, requestId, conversationRef: user.pid, text: "上次为什么中断？",
  view: { kind: "draft", ref: user.version }, relatedTask: user.task,
});
const cancel = id => ({ protocol, requestId: "stop_" + id, expectedRevision: 1 });
async function http(server, suffix, expected, body, user = a, extra = {}) {
  const response = await fetch(server.path + suffix, {
    method: body ? "POST" : "GET", body: body && JSON.stringify(body),
    headers: { cookie: "atoms_author=" + user.token, "content-type": "application/json", ...extra },
    signal: AbortSignal.timeout(5000), redirect: "error",
  });
  assert.equal(response.status, expected, "HTTP " + (suffix || "submit"));
  assert.match(response.headers.get("cache-control"), /no-store/);
  return response;
}
async function submit(server, id) {
  const ack = receipt.parse(await (await http(server, "", 202, input(id))).json());
  assert.equal(ack.requestId, id);
  assert.equal(ack.progressPath, prefix + "/api/agent/requests/" + id);
  return ack;
}
async function state(server, id) {
  const view = snapshot.parse(await (await http(server, "/" + id, 200)).json());
  assert.equal(view.requestId, id);
  return view;
}
async function final(server, id, terminal, code) {
  const view = await until(async () => {
    const current = await state(server, id);
    return current.terminal && current;
  }, 22000);
  assert.equal(view.terminal, terminal);
  assert.equal(view.code, code);
  assert.equal(view.lastSeq, 2);
  assert.equal(view.result, undefined);
  return view;
}
async function resume(server, id, expected) {
  const response = await http(server, "/" + id + "/stream?after=0", 200, undefined, a, { "Last-Event-ID": "1" });
  const lines = (await response.text()).split("\n").filter(s => s.startsWith("data: "));
  assert.equal(lines.length, 1);
  const item = event.parse(JSON.parse(lines[0].slice(6)));
  assert.equal(item.seq, 2);
  assert.equal(item.kind, expected);
}
async function pending(server, id) {
  const count = calls.length;
  const ack = await submit(server, id);
  assert.equal(ack.lastSeq, 1);
  const res = await until(() => calls[count]);
  assert.equal((await state(server, id)).task.state, "understanding");
  return res;
}
try {
  const on = await start();
  const off = await start({ enabled: false });
  const abandoned = await pending(on, "late");
  await Promise.all([
    http(on, "", 404, input("deny", b)),
    http(on, "", 404, { ...input("wrong"), relatedTask: other.task }),
    http(on, "", 404, input("origin"), a, { origin: "https://example.invalid" }),
    http(on, "/late", 404, undefined, b),
    http(on, "/late/stream", 404, undefined, b),
    http(on, "/late/cancel", 404, cancel("late"), b),
    http(off, "", 404, input("disabled")),
    http(on, "/late/cancel", 409, { ...cancel("late"), expectedRevision: 2 }),
  ]);
  const repeat = await Promise.all([submit(on, "late"), submit(on, "late")]);
  assert.ok(repeat.every(r => r.lastSeq === 1 && r.receivedAt === repeat[0].receivedAt));
  assert.equal((await state(off, "late")).terminal, null);
  assert.equal(calls.length, 1);
  console.log("PASS 受理先于模型返回，同键并发重放，跨作者、跨项目、异源和过期取消均被拒绝");

  // A different server revokes the lease, then the first server receives a late invalid response.
  const cancelled = await http(off, "/late/cancel", 200, cancel("late"));
  assert.equal((await cancelled.json()).terminal, "cancelled");
  abandoned.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  await sleep(350);
  await final(on, "late", "cancelled");
  await resume(off, "late", "cancelled");
  await http(off, "/late/cancel", 200, cancel("late"));
  console.log("PASS 关闭开关后拒绝新请求，另一进程可查可停，迟到的无效响应不能覆盖取消结果");

  await pending(on, "stop");
  await http(on, "/stop/cancel", 200, cancel("stop"));
  await final(off, "stop", "cancelled");
  await pending(on, "interrupted");
  await stop(on.child);
  const count = calls.length;
  const restarted = await start({ timeout: 900 });
  await submit(restarted, "interrupted");
  await resume(restarted, "stop", "cancelled");
  assert.equal(calls.length, count);
  const recovery = final(restarted, "interrupted", "failed", "interrupted");
  const missing = await start({ missing: true });
  await submit(missing, "missing");
  await final(missing, "missing", "blocked", "model_unavailable");
  await stop(missing.child);
  assert.equal(calls.length, count);
  for (const [mode, reason] of [["invalid", "invalid_decision"], ["unavailable", "model_unavailable"], ["hold", "timeout"]]) {
    fault = mode;
    const n = calls.length;
    await submit(restarted, mode);
    await final(restarted, mode, "blocked", reason);
    assert.equal(calls.length, n + 1);
  }
  console.log("PASS 未配置模型、空响应、服务 503 与外部超时均明确受阻，无二次调用");

  local.close();
  local.closeAllConnections();
  await submit(restarted, "offline");
  await final(restarted, "offline", "blocked", "model_unavailable");
  await recovery;
  await resume(restarted, "interrupted", "failed");
  assert.equal((await submit(restarted, "interrupted")).lastSeq, 2);
  await final(off, "interrupted", "failed", "interrupted");
  const audit = env.store.readTransaction(sql => ({
    requests: sql.prepare("SELECT count(*) n FROM agent_requests").get().n,
    reservations: sql.prepare("SELECT count(*) n FROM requests WHERE model=1").get().n,
    decisions: sql.prepare("SELECT count(*) n FROM agent_records WHERE kind='decision'").get().n,
  }));
  assert.deepEqual(audit, { requests: 8, reservations: 7, decisions: 0 });
  assert.deepEqual(original(), before);
  assert.equal(calls.length, 6);
  console.log("PASS 端口不可达、执行进程重启、真实租约到期和 SSE 恢复，无重复外部请求和开发副作用");
  console.log(JSON.stringify({ basePath: prefix || "/", localFaultHits: calls.length, externalModelRequests: 0, ...audit }));
} finally {
  local.close();
  local.closeAllConnections();
  await Promise.all([...children].map(stop));
}
