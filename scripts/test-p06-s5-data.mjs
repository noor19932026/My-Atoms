// Live local-only S5 acceptance for one data or general project at a time.
import assert from "node:assert/strict";
import { once } from "node:events";
import { ChildProcess, spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { local } from "./p06-local.mjs";
import { browserEnvironment, pythonExecutable } from "../src/lib/qa/python.ts";

const scenarios = {
  data: [
    "直接创建持久化的数据管理应用「书目登记」，仅图书一个模块。依次包含书名（必填文本）、作者（可选文本）、馆藏号（可选文本）。支持新增、搜索、编辑、删除，刷新后保留记录。",
    "给图书新增一个书架字段，类型为可选文本。保留原有字段和已有记录。",
  ],
  general: [
    "直接开发通用前端应用（general）「纸间短笺」，一个两步创作和排演工作区。固定主标题为纸间短笺。第一步有空白的多行文本框「短笺」和预演按钮。输入“松柏”点「预演」，第二步的独立输出区域只显示“松柏”。点「返回编辑」保留输入，修改后可再次预演。内容来自用户输入，仅本页有效。简洁中文界面。",
    "在第一步新增一个「清空」按钮，点击后清空多行文本框。保留预演和返回编辑时的原文。",
  ],
};
// Observe the normal QA subprocess of this disposable server without changing its
// inputs or results. A rejected general candidate can be replayed in memory, offline.
function traceGeneral() {
  const original = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function(options) {
    const result = original.call(this, options);
    if (!options.args.some(a => /[\\/]qa[\\/]debug\.py$/.test(a))) return result;
    const write = this.stdin.write;
    let plan, output = "";
    this.stdin.write = function(chunk, ...rest) {
      try {
        const data = JSON.parse(String(chunk));
        if (!data.inspect && !data.probe && !data.pid && data.html && !data.html.includes("__ATOMS__"))
          plan = { html: data.html, policy: data.policy, checks: data.checks, steps: data.steps };
      } catch { /* Only complete web QA envelopes qualify. */ }
      return write.call(this, chunk, ...rest);
    };
    this.stdout.on("data", chunk => { if (plan) output += chunk; });
    this.stdout.on("end", () => {
      if (!plan) return;
      try { process.send({ proof: { ...plan, results: JSON.parse(output).checks } }); } catch { /* no evidence */ }
    });
    return result;
  };
}
let lastProbe;
function collectGeneral() {
  const original = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function(options) {
    if (!options.args.includes("./scripts/p06-local.mjs")) return original.call(this, options);
    options.args.splice(1, 0, "--import", import.meta.url);
    const result = original.call(this, options);
    this.on("message", ({ proof }) => {
      if (!proof?.results) return;
      lastProbe = proof;
      const short = value => /^[\p{L}\d@:_= .-]{1,28}$/u.test(value ?? "") ? value : undefined;
      console.log(JSON.stringify({ qa: proof.steps.map(s => [s.action, short(s.target), short(s.value)]),
        checks: proof.checks.map((c, i) => [c.after, c.assert, short(c.target), short(c.expected),
          proof.results[i]?.status, short(proof.results[i]?.actual)]) }));
    });
    return result;
  };
}
if (process.env.P06_LOCAL_METER === "1") traceGeneral();
else await runTest();

async function runTest() {
  const kind = process.argv.at(-1);
  assert.ok(process.argv.includes("--live") && Object.hasOwn(scenarios, kind),
    "用法 node --env-file=.env scripts/test-p06-s5-data.mjs --live data 或 --live general");
  const [create, modify] = scenarios[kind];
  if (kind === "general" && process.argv.includes("--review")) collectGeneral();
  await local(async ({ env, author, base, meter, sleep }) => {
    const { api, raw, owner } = author();
    const { store } = env;
    for (const stage of ["TASK","PLAN","DEVELOPMENT","ACCEPTANCE"])
      assert.equal(env.llm.llmStatus(stage).model, "qwen-plus", "模型配置与本次验收不符");
    const origin = new URL(base);
    assert.equal(origin.hostname, "127.0.0.1");
    const start = performance.now();
    const mark = (stage, extra = {}) => console.log(JSON.stringify({
      kind, stage, elapsedMs: Math.round(performance.now() - start), requests: meter.length, ...extra,
    }));
    const waitFor = async id => {
      for (let i = 0; i < 1200; i++) {
        const run = store.getRun(id);
        if (run?.finishedAt) {
          if (run.status === "failed" && lastProbe) {
            const check = spawn(pythonExecutable(), ["-X", "utf8", "scripts/test-p06-s5-data.py", "general", "rejected"],
              { windowsHide: true, env: { ...browserEnvironment(), ATOMS_BASE_URL: base, S5_URL: base + "/isolated" },
                stdio: ["pipe", "inherit", "ignore"], timeout: 40000 });
            check.stdin.end(JSON.stringify({ html: lastProbe.html, policy: lastProbe.policy }));
            mark("rejected-candidate-replay", { controlsPassed: (await once(check, "exit"))[0] === 0 });
          }
          assert.equal(run.status, "ready", run.error?.slice(0, 120) ?? "生成未完成");
          assert.equal(run.source, "llm");
          return;
        }
        if (i && i % 40 === 0) mark("running", { status: run?.status });
        await sleep(500);
      }
      throw Error("等待生成或确认超时");
    };
    mark("create");
    const { project, run } = await api("projects", { prompt: create, requestId: store.uid("create_") });
    assert.ok(project && run, "直接创建未进入开发");
    const pid = project.id;
    const path = "projects/" + pid;
    const state = () => store.ownedProject(owner, pid);
    const exercise = async (stage, url) => {
      const file = "scripts/test-p06-s5-data.py";
      for (let attempt = 0; ; attempt++) {
        const initial = (await stat(file)).mtimeMs;
        const child = spawn(pythonExecutable(), ["-X", "utf8", file, kind, stage], {
          windowsHide: true, stdio: "inherit", timeout: 100000,
          env: { ...browserEnvironment(), ATOMS_BASE_URL: base, S5_PID: pid, S5_URL: url,
            ...(stage !== "published" && { S5_AUTHOR: raw }) },
        });
        const [code] = await once(child, "exit");
        if (code === 0) { mark(stage); return; }
        // Optional probe-only repair window for the same live artifacts. Never resend a model request.
        if (attempt || !process.argv.includes("--review")) throw Error("浏览器未通过 " + stage);
        mark("probe-interrupted", { step: stage });
        for (let i = 0; (await stat(file)).mtimeMs === initial; i++) {
          if (i >= 150) throw Error("未调整浏览器探针，已停止");
          await sleep(1000);
        }
      }
    };
    await waitFor(run.id);
    const first = state();
    const version = first.draftVersionId;
    const actual = first.spec.web?.kind ?? "data";
    mark("v1", { actual, source: store.getRun(run.id).source });
    assert.equal(actual, kind);
    if (kind === "data") {
      const groups = first.spec.collections;
      assert.equal(groups.length, 1);
      assert.equal(groups[0].label, "图书");
      assert.deepEqual(groups[0].fields.map(f => f.label), ["书名", "作者", "馆藏号"]);
    }
    const preview = id => base + "/api/preview/" + pid + "?v=" + id;
    await exercise("initial", preview(version));
    const previous = meter.length;
    const body = { prompt: modify, requestId: store.uid("turn_"), view: { kind: "draft", ref: version },
      baseVersionId: version, debug: true };
    mark("submit-change");
    const result = await api(path + "/runs", body);
    assert.ok(result.proposal, "新增需求未返回待确认提案");
    const proposal = result.proposal;
    assert.equal(proposal.source, "llm");
    assert.ok(meter.length > previous);
    assert.equal(state().draftVersionId, version);
    assert.equal(store.listVersions(pid).length, 1);
    assert.ok(!store.getDeployment(state()));
    assert.ok(["trial", "checked"].includes(proposal.evidence?.state));
    mark("candidate", { state: proposal.evidence.state, changeRequests: meter.length - previous });
    const candidate = store.proposalEntry(pid, proposal.id).candidate;
    if (kind === "data") {
      const group = candidate.spec.collections[0];
      assert.equal(group.name, first.spec.collections[0].name);
      assert.deepEqual(group.fields.slice(0, 3), first.spec.collections[0].fields);
      assert.ok(group.fields.some(f => f.label === "书架" && !f.required && f.type === "text"));
    }
    const calls = meter.length;
    const confirm = () => api(path + "/proposals/" + proposal.id, { action: "confirm" });
    const accepted = await confirm();
    assert.equal((await confirm()).run.id, accepted.run.id);
    await waitFor(accepted.run.id);
    const current = state();
    assert.notEqual(current.draftVersionId, version);
    assert.equal(store.listVersions(pid).length, 2);
    assert.equal(store.pendingReview(pid), null);
    assert.ok(!store.getDeployment(current));
    await exercise("modified", preview(current.draftVersionId));
    const live = await api(path + "/publish", { versionId: current.draftVersionId, expectedDeploymentId: null });
    assert.equal(live.versionId, current.draftVersionId);
    const publicUrl = new URL(live.url, origin);
    assert.equal(publicUrl.origin, origin.origin);
    assert.equal(store.getDeployment(state()).versionId, current.draftVersionId);
    await exercise("published", publicUrl.href);
    assert.equal(meter.length, calls);
    mark("PASS", { authorVersions: 2, publicVersion: 2, repeats: 1, requestsAfterConfirmation: 0 });
  });
}
