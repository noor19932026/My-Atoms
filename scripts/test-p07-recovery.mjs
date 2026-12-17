// Failure only. Verify timeout/bad JSON retry policy without accepting any synthetic answer.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { registerHooks } from "node:module";
import { isolated, seed } from "./test-p04-fixtures.mjs";

for (const key of Object.keys(process.env)) if (key.startsWith("LLM_")) delete process.env[key];
process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const example = await seed(env, "tool");
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
  return next(name, ctx);
} });
const [{ answerQuestion }, { projectTurn }] = await Promise.all([
  import("../src/lib/chat/answer.ts"), import("../src/lib/usage.ts"),
]);
hooks.deregister();

const inputs = [];
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  inputs.push(JSON.parse(JSON.parse(Buffer.concat(chunks)).messages[1].content));
  if (inputs.length === 1) return;
  if (inputs.length === 2) return res.end("invalid envelope");
  res.writeHead(401).end();
}).listen(0, "127.0.0.1");
await once(server, "listening");
try {
  Object.assign(process.env, { ATOMS_LLM_DISABLED: "0", LLM_MODEL: "offline-failure",
    LLM_API_KEY: "local-non-secret", LLM_QUESTION_TIMEOUT_MS: "600",
    LLM_BASE_URL: "http://127.0.0.1:" + server.address().port });
  const ask = () => projectTurn(example.saved.id, () => answerQuestion(example.saved,
    "请核对当前的换算逻辑", example.scope.owner, { route: "question", subject: "behavior" }));
  const failed = await ask();
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).usage.requests, 2);
  assert.match(inputs[1].recovery, /超时/);
  assert.equal(inputs[1].styles, "");
  assert.notDeepEqual(inputs[0], inputs[1]);
  const stop = await ask();
  assert.equal((await stop.json()).usage.requests, 1);
  assert.equal(inputs.length, 3);
  assert.equal(env.store.listExchanges(example.saved.id).length, 0);
  assert.equal(env.store.listVersions(example.saved.id).length, 1);
  const rows = env.store.readTransaction(db => db.prepare("SELECT outcome FROM turn_trace").all());
  for (const reason of ["timeout","compact_answer","invalid_envelope","http_error"])
    assert.ok(rows.some(row => row.outcome === reason));
  console.log("PASS 超时后调整资料，格式错误后停止，参数权限错误不重复，失败不写答复或草稿");
} finally {
  server.close();
  server.closeAllConnections();
}
