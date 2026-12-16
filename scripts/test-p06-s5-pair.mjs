// S5. Two synthetic authors, a real production build on loopback, no prebuilt application.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { browserEnvironment, pythonExecutable } from "../src/lib/qa/python.ts";
import { llmStatus } from "../src/lib/llm.ts";

// Loaded *after* p06-local by the disposable child. Capture only usage and shape, never any response text.
if (process.env.P06_PAIR_OBSERVE === "1") {
  assert.ok(process.send && process.env.P06_LOCAL_METER === "1");
  const dispatch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input.href);
    const result = await dispatch(input, options);
    if (url.hostname !== "127.0.0.1") {
      const data = await result.clone().json().catch(() => null);
      let items;
      try {
        const parsed = JSON.parse(data?.choices?.[0]?.message?.content);
        if (Array.isArray(parsed?.items)) items = parsed.items.length;
      } catch { /* Non-JSON completions can have valid token counts. */ }
      const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
      process.send({ usage: true, status: result.status, items,
        input: count(data?.usage?.prompt_tokens), output: count(data?.usage?.completion_tokens) });
    }
    return result;
  };
} else {

const live = process.argv.includes("--live");
const resume = process.argv.find(v => v.startsWith("--resume="))?.slice(9);
const retry = process.argv.includes("--retry-failed");
assert.ok(!retry || (resume && live));
assert.ok(live || resume, "首次运行需显式 --live，离线复核请指定 --resume=临时目录名");
if (resume) assert.match(resume, /^atoms-p04-[\w-]+$/);
const root = await realpath(tmpdir());
const dir = resume ? join(root, resume) : await mkdtemp(join(root, "atoms-p04-"));
assert.equal(await realpath(dir), dir);
const file = join(dir, "s5-state.json");
const state = resume ? JSON.parse(await readFile(file, "utf8")) :
  { suite: "p06.s5.pair", tool: {}, site: {}, requests: 0, build: (await readFile(".next/BUILD_ID", "utf8")).trim() };
assert.equal(state.suite, "p06.s5.pair");
const prefix = JSON.parse(await readFile(".next/required-server-files.json", "utf8")).config.basePath;
assert.ok(["", "/atoms-mini"].includes(prefix));
const save = () => writeFileSync(file, JSON.stringify(state, null, 2));
const log = (name, data = {}) => {
  const line = JSON.stringify({ name, ...data, requests: state.requests, at: new Date().toISOString() });
  appendFileSync(join(dir, "s5-log.jsonl"), line + "\n");
  console.log(line);
};
Object.assign(process.env, { ATOMS_LLM_DISABLED: live ? "0" : "1", ATOMS_DATA_DIR: dir,
  ATOMS_SHARED_DEMO: "0", ATOMS_AGENT_READONLY: "1", ATOMS_CONCURRENCY: "2", ATOMS_BROWSER_CONCURRENCY: "1",
  ATOMS_PROJECT_SERVICES: "off", NEXT_PUBLIC_ATOMS_BASE_PATH: prefix, NEXT_TELEMETRY_DISABLED: "1" });
if (live) for (const stage of ["TASK", "INTENT", "PLAN", "WEB_GENERATE", "WEB_EDIT", "DEVELOPMENT", "ACCEPTANCE", "REPAIR"])
  assert.equal(llmStatus(stage).model, "qwen-plus", "本组只允许已配置的 qwen-plus");
const names = ["tool", "site"];
const prompts = {
  tool: "讨论并整理可确认方案，做中文单页克转千克换算工具，供厨房称重。页面主标题为「厨房换算」，只有一个标注「克数」的数字输入框、名为「换算」和「清空」的按钮。点击换算后显示输入除以1000的千克结果，如2500克得到2.5千克。结果四舍五入到一位小数，空白或负数提示错误，清空重置，手机可用。不保存数据。其他细节你决定，不要追加功能。",
  site: "请直接整理可确认方案，做响应式中文小型摄影作品集网站，给访客浏览，首页大标题「云岚小展」。两个原创简约图形作品，山景类《青峰》和海景类《潮汐》。用「全部」「山景」「海景」三个按钮切换筛选，默认全部。每件都有「查看详情」按钮，展开对应介绍，「关闭」后保留筛选。单页，手机可用。文案、图形与配色你定，不加其他功能。",
};
const edits = {
  tool: "只把「换算」按钮的可见文字改为「开始换算」，保留其余文案、计算逻辑和清空功能。",
  site: "只把页面主标题「云岚小展」改为「云岚双景」，保留作品名称、筛选、查看详情和关闭功能。",
};
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
socket.close();
await once(socket, "close");
const base = "http://127.0.0.1:" + port + prefix;
const apiRoot = base + "/api/";
const server = spawn(process.execPath, ["--import", "./scripts/p06-local.mjs", "--import", import.meta.url, "node_modules/next/dist/bin/next",
  "start", "-H", "127.0.0.1", "-p", String(port)], {
  env: { ...process.env, P06_LOCAL_METER: "1", P06_PAIR_OBSERVE: "1" }, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
});
server.on("message", data => {
  if (data.usage) log("usage", { status: data.status, items: data.items, input: data.input, output: data.output });
  if (!data.meter) return;
  state.requests++;
  save();
  log("qwen-plus", { chars: data.chars });
});
// Synthetic test sessions only. No real accounts or reusable user credentials are used.
const author = name => createHash("sha256").update(dir + "\0" + name).digest("hex");
async function request(name, path, body, status = 200) {
  assert.ok(!body || live);
  const res = await fetch(apiRoot + path, { headers: {
    cookie: "atoms_author=" + author(name), "content-type": "application/json",
  }, ...(body && { method: "POST", body: JSON.stringify(body) }), redirect: "error" });
  const data = await res.json();
  if (![status].flat().includes(res.status))
    throw Error(name + " " + path.split("/").at(-1) + " HTTP " + res.status + " " + String(data.error ?? "").slice(0, 120));
  return data;
}
async function both(operation) {
  const results = await Promise.allSettled(names.map(operation));
  const failures = results.filter(r => r.status === "rejected");
  for (const row of failures) log("failure", { message: String(row.reason.message).slice(0, 180) });
  if (failures.length) throw Error("出现未通过项，保留临时数据供复核");
}
async function discuss(name) {
  const record = state[name];
  if (record.plan) return;
  let { session } = await request(name, "design-sessions", { prompt: prompts[name], requestId: "idea-" + name });
  if (session.status === "clarifying") {
    ({ session } = await request(name, "design-sessions/" + session.id + "/messages", { expectedRevision: session.revision,
      message: "我确认上述主流程，其余未明确细节由你采用合理默认值，直接整理可审核方案。", requestId: "choice-" + name }));
  }
  assert.equal(session.source, "llm");
  assert.equal(session.brief.kind, name);
  assert.equal(session.status, "pending_confirmation");
  assert.ok(!session.needsRevision && !session.questions.length && !session.brief.openQuestions.length);
  record.plan = session.id;
  record.revision = session.revision;
  save();
  log("plan", { kind: name, revision: record.revision });
}
async function start(name) {
  const r = state[name];
  if (r.run && retry) {
    const before = (await request(name, "runs/" + r.run)).run;
    if (before.status === "failed" && !r.v1) {
      const { run } = await request(name, "projects/" + r.pid + "/runs", {
        requestId: "retry-" + r.run, prompt: "请严格按刚刚已确认的原方案重试同一项目的首次生成。没有任何新要求。",
      });
      if (run.prompt !== before.prompt) {
        await request(name, "runs/" + run.id + "/cancel", {});
        throw Error(name + " 本轮未沿用上次批准的目标，已取消本轮生成。");
      }
      (r.failed ??= []).push({ id: r.run, started: before.startedAt, finished: before.finishedAt });
      r.run = run.id;
      save();
      log("retry", { kind: name, attempt: r.failed.length + 1 });
    }
  }
  if (r.run) return;
  const { project, run } = await request(name, "design-sessions/" + r.plan + "/confirm",
    { expectedRevision: r.revision, requestId: "confirm-" + name });
  Object.assign(r, { pid: project.id, slug: project.slug, run: run.id });
  save();
  log("admitted", { kind: name });
}
async function waitRun(name, id) {
  for (let i = 0; i < 600; i++) {
    const { run } = await request(name, "runs/" + id);
    if (run.finishedAt) {
      if (run.status !== "ready") throw Error(name + " " + run.status + " " + String(run.error ?? "").slice(0, 110));
      assert.equal(run.source, "llm");
      return run;
    }
    await sleep(1000);
  }
  throw Error(name + " 超时");
}
async function initial(name) {
  const r = state[name];
  const run = await waitRun(name, r.run);
  const data = await request(name, "projects/" + r.pid);
  const version = data.versions.find(v => v.runId === r.run);
  assert.ok(version && data.project.spec.web.kind === name);
  Object.assign(r, { v1: version.id, started: run.startedAt, finished: run.finishedAt });
  save();
  log("first", { kind: name, elapsedMs: r.finished - r.started });
}
async function check(name, mode) {
  const proc = spawn(pythonExecutable(), ["-X", "utf8", "scripts/test-p06-s5-pair.py"], {
    env: { ...browserEnvironment(), S5_BASE: base, S5_ACTOR: author(name), S5_ITEM: JSON.stringify(state[name]),
      S5_KIND: name, S5_MODE: mode }, windowsHide: true, stdio: ["ignore", "inherit", "inherit"],
  });
  assert.equal((await once(proc, "exit"))[0], 0, name + " 操作未通过 " + mode);
}
async function deliver(name) {
  const r = state[name];
  const path = "projects/" + r.pid;
  if (!r.v2) {
    if (!r.editRun) await check(name, "first");
    if (!r.proposal) {
      const result = await request(name, path + "/runs", { requestId: "edit-" + name, prompt: edits[name], baseVersionId: r.v1 });
      if (!result.proposal) throw Error(name + " 未生成候选 " + Object.keys(result).join(","));
      assert.equal(result.proposal.source, "llm");
      assert.equal(result.proposal.baseVersionId, r.v1);
      assert.notEqual(result.proposal.evidence.state, "blocked");
      r.proposal = result.proposal.id;
      save();
      log("proposal", { kind: name, status: result.proposal.evidence.state });
    }
    if (!r.editRun) {
      await check(name, "candidate");
      const confirm = () => request(name, path + "/proposals/" + r.proposal, { action: "confirm" });
      const response = await confirm();
      r.editRun = response.run.id;
      save();
      assert.equal((await confirm()).run.id, r.editRun);
    }
    await waitRun(name, r.editRun);
    const edited = await request(name, path);
    assert.equal(edited.versions.length, 2);
    assert.equal(edited.versions[0].runId, r.editRun);
    assert.ok(!edited.project.publishedVersionId);
    r.v2 = edited.project.draftVersionId;
    save();
  }
  await check(name, "edited");
  if (!r.published) {
    const published = await request(name, path + "/publish", { versionId: r.v2, expectedDeploymentId: null });
    assert.equal(published.versionId, r.v2);
    assert.equal(published.url, prefix + "/p/" + r.slug);
    r.published = published.url.slice(prefix.length);
    save();
  }
  await check(name, "public");
  log("delivered", { kind: name, versions: 2 });
}
try {
  save();
  log("isolated", { directory: basename(dir), build: (await readFile(".next/BUILD_ID", "utf8")).trim() });
  for (let i = 0; i < 100; i++) {
    if ((await fetch(apiRoot + "projects").catch(() => null))?.ok) break;
    assert.ok(i < 99 && server.exitCode === null, "服务未就绪");
    await sleep(150);
  }
  if (!live) {
    for (const n of names) {
      if (state[n].published) await check(n, "public");
      else await check(n, state[n].v2 ? "edited" : "first");
    }
  } else {
    await both(discuss);
    await both(start);
    if (!state.third) {
      const third = await request("third", "projects", { requestId: randomUUID(),
        prompt: "请直接开发单页元转角工具。输入人民币金额乘十后显示角数，点击重置清空。" }, [409, 429, 503]);
      assert.equal((await request("third", "projects")).projects.length, 0);
      await both(async n => assert.equal((await request(n, "runs/" + state[n].run)).run.finishedAt, undefined));
      assert.match(third.error, /繁忙|重试/);
      state.third = "busy";
      save();
      log("third-busy");
    }
    for (const [n, foreign] of [["tool", state.site], ["site", state.tool]]) {
      await request(n, "projects/" + foreign.pid, null, 404);
      await request(n, "runs/" + foreign.run, null, 404);
      await request(n, "design-sessions/" + foreign.plan, null, 404);
      assert.deepEqual((await request(n, "projects")).projects.map(p => p.id), [state[n].pid]);
    }
    await both(initial);
    const overlap = Math.min(state.tool.finished, state.site.finished) - Math.max(state.tool.started, state.site.started);
    assert.ok(overlap > 0);
    log("overlap", { ms: overlap });
    if (process.argv.includes("--capacity")) {
      for (const name of names) await check(name, "first");
    } else await both(deliver);
  }
} finally {
  if (server.exitCode === null) {
    const end = once(server, "exit");
    server.kill();
    await end;
  }
  log("closed");
}
}
