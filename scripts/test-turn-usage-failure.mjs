// Failure-only transport tests. No external host, model response text or successful application.
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";

for (const key of Object.keys(process.env)) if (key.startsWith("LLM_")) delete process.env[key];
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "turn-meter-"));
const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
  return next(name, ctx);
} });
const [{ chatText }, { projectTurn, projectUsage }, { readTransaction }] = await Promise.all([
  import("../src/lib/llm.ts"), import("../src/lib/usage.ts"), import("../src/lib/store.ts"),
]);
hook.deregister();

let hits = 0;
const server = createServer(async (req, res) => {
  hits++;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { messages } = JSON.parse(Buffer.concat(chunks));
  const mode = messages[1].content;
  if (mode === "incomplete") return res.writeHead(429).end(JSON.stringify({ usage: { prompt_tokens: 4 } }));
  if (mode === "busy") return res.writeHead(503).end();
  await sleep(30);
  // Incomplete envelopes are errors, but a provider may still report real, billable counts.
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ choices: [], usage: { prompt_tokens: 8, completion_tokens: 0 } }));
}).listen(0, "127.0.0.1");
await once(server, "listening");
try {
  Object.assign(process.env, { LLM_BASE_URL: "http://127.0.0.1:" + server.address().port,
    LLM_MODEL: "offline-failure", LLM_API_KEY: "local-non-secret", ATOMS_LLM_DISABLED: "0" });
  const fail = (stage, user, signal) => assert.rejects(chatText({ stage, user, system: "do-not-store", signal }));
  let background;
  const [a, b] = await Promise.all([
    projectTurn("p1", async () => {
      await fail("TASK", "busy");
      await fail("TASK", "empty");
      await fail("PLAN", "incomplete");
      return Response.json({ error: "unavailable" }, { status: 503 });
    }),
    projectTurn("p2", async () => {
      background = sleep(10).then(() => fail("REPAIR", "busy"));
      return Response.json({ debugJob: { id: "d2" } });
    }),
  ]);
  await background;
  assert.equal(hits, 4);
  assert.equal(a.status, 503);
  assert.deepEqual((await a.json()).usage, { requests: 3, inputTokens: 12, outputTokens: 0,
    missingInput: 1, missingOutput: 2, stages: [{ stage: "TASK", requests: 2 }, { stage: "PLAN", requests: 1 }] });
  assert.equal((await b.json()).usage, undefined);
  const job = { id: "d2", finishedAt: 42 };
  assert.equal(projectUsage("p1").job(job).usage, undefined);
  assert.deepEqual(projectUsage("p2").job(job).usage, { requests: 1, inputTokens: null, outputTokens: null,
    missingInput: 1, missingOutput: 1, stages: [{ stage: "REPAIR", requests: 1 }] });
  console.log("PASS 失败与无效响应独立计数，异步后台仍归原轮次，缺失与零分开");

  const rejected = await projectTurn("p2", async () => {
    await fail("TASK", "ignored", AbortSignal.abort());
    process.env.ATOMS_LLM_DISABLED = "1";
    await fail("TASK", "ignored");
    return Response.json({ error: "offline" }, { status: 503 });
  });
  assert.equal((await rejected.json()).usage, undefined);
  assert.equal(hits, 4);
  const calls = readTransaction(sql => sql.prepare("SELECT * FROM turn_usage_calls").all());
  assert.equal(calls.length, 4);
  assert.doesNotMatch(JSON.stringify(calls), /do-not-store|local-non-secret|busy|empty|offline-failure/);
  const report = scope => JSON.parse(execFileSync(process.execPath, ["scripts/turn-trace.mjs", scope],
    { encoding: "utf8" }));
  const trace = report("project:p1");
  assert.equal(trace.events.filter(e => e.outcome === "sent").length, 3);
  assert.deepEqual(trace.events.filter(e => e.call && e.outcome !== "sent").map(e => e.outcome),
    ["http_error", "empty_response", "http_error"]);
  assert.equal(trace.events.at(-1).http, 503);
  assert.equal(trace.events.find(e => e.http === 429).input_tokens, 4);
  assert.equal(report("project:p2").events.filter(e => e.outcome === "sent").length, 1);
  assert.doesNotMatch(JSON.stringify(trace), /do-not-store|local-non-secret|busy|empty"|incomplete/);
  console.log("PASS 失败轮次可按项目回查，传输状态、耗时和上下文大小不含原文");
  console.log("PASS 配置拒绝及发送前取消没有请求，明细不写入指令、模型正文或凭据");
} finally {
  server.close();
  server.closeAllConnections();
}
