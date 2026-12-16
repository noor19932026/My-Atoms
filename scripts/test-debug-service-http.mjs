// 由 test-debug-service.mjs --http 调用。只访问本进程在回环地址拉起的隔离测试实例。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";

export async function checkApi({ secret, pid, command, scope, debug, runDebug, plan, runChecks }) {
  assert.equal(process.env.ATOMS_LLM_DISABLED, "1");
  assert.match(process.env.ATOMS_DATA_DIR, /atoms-debug-service-/);
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"],
    { windowsHide: true, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
  const origin = "http://127.0.0.1:" + port;
  const url = origin + (process.env.NEXT_PUBLIC_ATOMS_BASE_PATH || "") + "/api/projects/" + pid;
  async function request(path, status, body, user = secret, from = origin) {
    const res = await fetch(url + path, { method: body ? "POST" : "GET", headers: { origin: from,
      cookie: "atoms_author=" + user, "content-type": "application/json" }, body: body && JSON.stringify(body) });
    assert.equal(res.status, status, path + " received " + res.status);
    return res.json();
  }
  try {
    for (let i=0; i<100 && child.exitCode === null; i++) {
      if (await fetch(url).catch(() => null)) break;
      await wait(100);
    }
    assert.equal((await request("/debug", 200)).debugJob, null);
    await request("/debug", 404, undefined, "f".repeat(64));
    await request("/debug", 404, command(), secret, "https://foreign.invalid");
    await request("/debug", 400, { ...command(), plan });
    await request("/debug", 400, { ...command(), mode: "apply" });
    await request("/debug", 409, { ...command(), baseVersionId: "other" });
    await request("/debug", 503, command());
    await request("/runs", 503, { prompt: command().prompt });
    const auto = { ...command(), debug: true, discuss: false };
    delete auto.mode;
    await request("/runs", 503, auto);
    await request("/runs", 409, { ...auto, baseVersionId: "wrong" });
    await request("/runs", 503, { ...auto, discuss: true });
    // New natural-language messages cannot get a synthetic clarification when the model is off.
    await request("/runs", 503, { ...auto, prompt: "还是没用" });
    const cmd = command();
    const record = debug.enqueue(scope, cmd, cmd.prompt);
    const path = "/debug/" + record.job.id;
    assert.equal((await request("/debug", 200, cmd)).debugJob.id, record.job.id);
    await request("/debug", 409, { ...cmd, prompt: "另一条反馈" });
    await request(path, 404, undefined, "f".repeat(64));
    await request(path + "/cancel", 404, {}, "f".repeat(64));
    assert.equal((await request(path, 200)).debugJob.status, "queued");
    assert.equal((await request(path + "/cancel", 200, {})).debugJob.status, "cancelled");
    assert.equal((await request(path + "/cancel", 200, {})).debugJob.status, "cancelled");
    await request("/debug", 409, { ...command(), issueId: record.job.issueId });
    const check = { ...command(), mode: "reproduce" };
    const prior = debug.enqueue(scope, check, check.prompt);
    await runDebug(prior.ticket, prior.job, check.mode, undefined,
      { plan: async () => plan, check: runChecks, revise: assert.fail });
    const resume = { ...check, requestId: "resume", issueId: prior.job.issueId };
    const next = (await request("/debug", 200, resume)).debugJob;
    assert.equal(next.issueId, prior.job.issueId);
    let result = next;
    for (let i=0; i<150 && !result.finishedAt; i++) {
      await wait(160);
      result = (await request("/debug/" + next.id, 200)).debugJob;
    }
    assert.equal(result.status, "needs_review", JSON.stringify(result));
    assert.equal(result.baseline[0].status, "failed");
    assert.equal(result.attempts.length, 0);
    assert.equal((await request("/debug", 200, resume)).debugJob.id, next.id);
    console.log("PASS HTTP 项目鉴权、写入来源、参数、版本、重放、讨论分流、断网复现、取消与重开隔离");
  } finally {
    if (child.exitCode === null) { child.kill(); await once(child,"exit"); }
  }
}
