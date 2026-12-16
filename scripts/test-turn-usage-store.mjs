// Node 24. Disposable SQLite only, including concurrent workers and a fresh-process read.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const mode = process.argv[2];
process.env.ATOMS_LLM_DISABLED = "1";
if (mode) {
  assert.ok(["writer", "reopen"].includes(mode));
  assert.equal(dirname(process.env.ATOMS_DATA_DIR), tmpdir());
  assert.match(basename(process.env.ATOMS_DATA_DIR), /^atoms-turn-usage-[\w-]+$/);
} else process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-turn-usage-"));

const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.endsWith("/usage-store.ts") && name === "./store") name += ".ts";
  return next(name, ctx);
}});
const { linkUsage, recordAttempt, recordTokens, turnUsage, usageIndex } = await import("../src/lib/usage-store.ts");
hook.deregister();

const scope = "project:p_1", ref = "run:r_1";
const empty = { requests: 0, inputTokens: 0, outputTokens: 0, missingInput: 0, missingOutput: 0, stages: [] };
const known = { requests: 3, inputTokens: 12, outputTokens: 7, missingInput: 1, missingOutput: 1,
  stages: [{ stage: "TASK", requests: 2 }, { stage: "WEB_GENERATE", requests: 1 }] };
const workers = 3, rounds = 12;
const parallel = { requests: 1 + workers * rounds, inputTokens: 3 + workers * rounds,
  outputTokens: 5 + workers * rounds * 2, missingInput: 0, missingOutput: 0,
  stages: [{ stage: "PLAN", requests: 1 }, { stage: "WEB_EDIT", requests: workers * rounds }] };

if (mode === "writer") {
  const label = process.argv[3];
  const start = once(process, "message");
  process.send("ready");
  await start;
  linkUsage("parallel", scope, "shared");
  linkUsage("winner_" + label, scope, "contested");
  recordAttempt("winner_" + label, "first", "DEFAULT");
  recordTokens("winner_" + label, "first", Number(label), 0);
  recordAttempt("parallel", "shared", "PLAN");
  recordTokens("parallel", "shared", label === "1" ? 3 : null, label === "2" ? 5 : null);
  for (let n = 0; n < rounds; n++) {
    const id = label + "_" + n;
    recordAttempt("parallel", id, "WEB_EDIT");
    recordAttempt("parallel", id, "WEB_EDIT");
    recordTokens("parallel", id, 1, 2);
  }
  process.disconnect();
} else if (mode === "reopen") {
  assert.deepEqual(turnUsage("mixed"), known);
  assert.deepEqual(usageIndex(scope).get("shared"), parallel);
  assert.deepEqual(usageIndex("design:s_2").get(ref), empty);
  assert.equal(turnUsage("never"), undefined);
  recordAttempt("mixed", "a", "DEFAULT");
  assert.deepEqual(turnUsage("mixed"), known);
} else {
  assert.equal(turnUsage("never"), undefined);
  assert.equal(usageIndex(scope).size, 0);
  recordTokens("never", "unknown", 10, 1);
  assert.equal(turnUsage("never"), undefined);
  linkUsage("zero", "design:s_2", ref);
  linkUsage("zero", "design:s_2", ref);
  assert.deepEqual(turnUsage("zero"), empty);
  assert.deepEqual(usageIndex("design:s_2").get(ref), empty);
  linkUsage("mixed", scope, ref);
  linkUsage("mixed", scope, "proposal:p_1");
  linkUsage("mixed", "task:t_1", "answer:msg_1");
  linkUsage("never", scope, ref);
  assert.equal(turnUsage("never"), undefined);
  assert.deepEqual(turnUsage("mixed"), empty);
  console.log("PASS 未绑定与真实零调用分开，绑定可早于计量，重复或跨轮绑定不能覆盖");

  recordAttempt("mixed", "a", "TASK");
  recordAttempt("mixed", "a", "TASK");
  recordAttempt("mixed", "a", "REPAIR");
  assert.deepEqual(turnUsage("mixed"), { requests: 1, inputTokens: null, outputTokens: null,
    missingInput: 1, missingOutput: 1, stages: [{ stage: "TASK", requests: 1 }] });
  recordTokens("mixed", "a", 12, null);
  assert.equal(turnUsage("mixed").outputTokens, null);
  recordTokens("mixed", "a", 99, 7);
  recordTokens("mixed", "a", null, 777);
  recordAttempt("mixed", "b", "WEB_GENERATE");
  recordTokens("mixed", "b", null, 0);
  recordAttempt("mixed", "c", "TASK");
  recordTokens("mixed", "c", 0, null);
  assert.deepEqual(turnUsage("mixed"), known);
  assert.deepEqual(usageIndex(scope).get(ref), known);
  assert.deepEqual(usageIndex(scope).get("proposal:p_1"), known);
  assert.deepEqual(usageIndex("task:t_1").get("answer:msg_1"), known);
  assert.deepEqual(usageIndex("design:s_2").get(ref), empty);
  assert.equal(usageIndex("project:p_2").size, 0);
  console.log("PASS 同轮同调用去重，输入输出分别补报、合计和计缺，多对象关联不重复累计");

  recordAttempt("unbound", "a", "DEFAULT");
  recordTokens("unbound", "a", -1, 1.5);
  recordTokens("unbound", "a", Number.NaN, Number.MAX_SAFE_INTEGER + 1);
  assert.deepEqual(turnUsage("unbound"), { requests: 1, inputTokens: null, outputTokens: null,
    missingInput: 1, missingOutput: 1, stages: [{ stage: "DEFAULT", requests: 1 }] });
  recordTokens("unbound", "a", 0, 0);
  assert.equal(turnUsage("unbound").inputTokens, 0);
  assert.equal(turnUsage("unbound").outputTokens, 0);
  assert.deepEqual(turnUsage("mixed"), known);
  assert.throws(() => recordAttempt("turn", "call", "说明文字"), TypeError);
  assert.throws(() => linkUsage("turn", "project:example", "用户输入的消息"), TypeError);
  const db = new DatabaseSync(join(process.env.ATOMS_DATA_DIR, "platform.sqlite"), { readOnly: true });
  const fields = table => db.prepare("PRAGMA table_info(" + table + ")").all().map(row => row.name);
  assert.deepEqual(fields("turn_usage_calls"), ["turn", "call", "stage", "input_tokens", "output_tokens"]);
  assert.deepEqual(fields("turn_usage_links"), ["scope", "ref", "turn"]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM requests").get().n, 0);
  db.close();
  console.log("PASS 无效计数按缺失处理，真实零值独立保留，仅持久化关联标识、阶段及数量");

  const launch = (...args) => spawn(process.execPath, [process.argv[1], ...args], {
    env: { ...process.env, NODE_NO_WARNINGS: "1" }, windowsHide: true,
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const children = Array.from({ length: workers }, (_, i) => launch("writer", String(i + 1)));
  const exits = children.map(child => once(child, "exit"));
  try {
    await Promise.all(children.map(child => once(child, "message", { signal: AbortSignal.timeout(15000) })));
    for (const child of children) child.send("start");
    for (const [code] of await Promise.all(exits)) assert.equal(code, 0);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
  }
  const index = usageIndex(scope);
  assert.deepEqual(index.get("shared"), parallel);
  assert.deepEqual(turnUsage("parallel"), parallel);
  const winner = index.get("contested");
  assert.equal(winner.requests, 1);
  assert.ok(winner.inputTokens >= 1 && winner.inputTokens <= workers);
  for (let n = 1; n <= workers; n++) linkUsage("winner_" + n, scope, "contested");
  assert.deepEqual(usageIndex(scope).get("contested"), winner);
  console.log("PASS 三进程竞争同一引用，首次绑定保留，同一调用分侧上报及独立调用均无重计或漏计");

  const [code] = await once(launch("reopen"), "exit");
  assert.equal(code, 0);
  console.log("PASS 新进程打开同一临时库，历史用量、空绑定和幂等性保留");
}
