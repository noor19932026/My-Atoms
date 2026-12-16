// Independent end-to-end accounting against one disposable qwen-plus server.
// The observer reads only numeric usage from the provider response. No request
// contents, credentials, response bodies or per-author records are written out.
import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserEnvironment, pythonExecutable } from "../src/lib/qa/python.ts";
import { local } from "./p06-local.mjs";

const amount = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
function aggregate(rows) {
  const numbers = field => rows.map(row => amount(row[field])).filter(n => n !== null);
  const sum = values => values.length ? values.reduce((a, b) => a + b, 0) : null;
  const input = numbers("input"), output = numbers("output");
  return { requests: rows.length, inputTokens: sum(input), outputTokens: sum(output),
    missingInput: rows.length - input.length, missingOutput: rows.length - output.length };
}

function preload() {
  assert.equal(typeof process.send, "function");
  assert.match(process.env.ATOMS_DATA_DIR, /[\\/]atoms-p04-[\w-]+$/);
  const original = globalThis.fetch;
  globalThis.fetch = async (target, options) => {
    const endpoint = new URL(typeof target === "string" ? target : target.url ?? target.href);
    if (endpoint.hostname === "127.0.0.1") return original(target, options);
    assert.ok(endpoint.protocol === "https:" && endpoint.pathname.endsWith("/chat/completions") &&
      process.env.ATOMS_LLM_DISABLED === "0" && JSON.parse(options.body).model === "qwen-plus");
    let usage, status = null;
    try {
      const response = await original(target, options);
      status = response.status;
      usage = (await response.clone().json().catch(() => null))?.usage;
      return response;
    } finally {
      process.send({ turnAudit: { status, input: amount(usage?.prompt_tokens),
        output: amount(usage?.completion_tokens) } });
    }
  };
}

// Install the extra observer only in p06-local's child, not in the application
// or the parent making HTTP requests. The original request counter stays intact.
function observeServer(calls) {
  const original = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function(options) {
    if (!options.args.includes("./scripts/p06-local.mjs") ||
        !options.args.includes("node_modules/next/dist/bin/next")) return original.call(this, options);
    ChildProcess.prototype.spawn = original;
    options.args.splice(1, 0, "--import", import.meta.url);
    const started = original.call(this, options);
    this.on("message", message => {
      if (message?.turnAudit) calls.push(message.turnAudit);
    });
    return started;
  };
}

const summary = usage => ({
  requests: usage.requests, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
  missingInput: usage.missingInput, missingOutput: usage.missingOutput,
});

async function run() {
  assert.deepEqual(aggregate([{ input: 12, output: 0 }, { input: 0 }, { output: 8 }]),
    { requests: 3, inputTokens: 12, outputTokens: 8, missingInput: 1, missingOutput: 1 });
  assert.deepEqual(aggregate([{}, { output: -1 }]),
    { requests: 2, inputTokens: null, outputTokens: null, missingInput: 2, missingOutput: 2 });
  console.log("PASS 计量对照算法区分缺失、已知零值和部分汇总");
  if (!process.argv.includes("--live")) return;
  const screenshot = process.argv.includes("--screenshot") ?
    join(await mkdtemp(join(tmpdir(), "atoms-usage-")), "workspace.png") : undefined;
  const calls = [];
  observeServer(calls);
  await local(async ({ author, env, base, meter, sleep }) => {
    assert.equal(new URL(base).hostname, "127.0.0.1");
    for (const role of ["TASK", "PLAN", "DEVELOPMENT", "ACCEPTANCE"])
      assert.ok(env.llm.llmStatus(role).model === "qwen-plus");
    const { api, raw } = author(), other = author();
    const errors = [];
    const check = (label, value) => { if (!value) errors.push(label); };
    const same = (label, actual, expected) => {
      try { assert.deepEqual(actual, expected); }
      catch { errors.push(label); }
    };
    let offset = 0;
    async function settle() {
      for (let i = 0; i < 50 && calls.length !== meter.length; i++) await sleep(20);
      assert.equal(calls.length, meter.length, "实际请求与终结响应数不一致");
    }
    async function finish(group) {
      await settle();
      const totals = aggregate(calls.slice(offset));
      assert.ok(totals.requests > 0, group + " 缺少真实模型请求");
      offset = calls.length;
      console.log(JSON.stringify({ group, measured: totals }));
      return totals;
    }
    async function noCalls(label) {
      await settle();
      assert.equal(calls.length, offset, label + " 额外发出了模型请求");
    }
    function usageAt(label, value, expected, canonical) {
      check(label + " 用量缺失", value);
      if (!value) return;
      same(label + " 物理请求和 Token 数", summary(value), expected);
      const stages = value.stages;
      check(label + " 阶段计数", Array.isArray(stages) && stages.length && stages.every(row =>
        typeof row.stage === "string" && row.stage.length && Number.isSafeInteger(row.requests) && row.requests > 0) &&
        new Set(stages.map(row => row.stage)).size === stages.length &&
        stages.reduce((count, row) => count + row.requests, 0) === expected.requests);
      if (canonical) same(label + " 关联阶段", stages, canonical.stages);
      return value;
    }
    async function ready(runId) {
      for (let i = 0; i < 900; i++) {
        const { run } = await api("runs/" + runId);
        if (run.finishedAt) {
          assert.equal(run.status, "ready", "开发或确认未成功");
          assert.equal(run.source, "llm");
          return run;
        }
        await sleep(500);
      }
      throw Error("运行超时，未自动重发");
    }

    const creation = { requestId: "begin", prompt: "直接创建持久化的数据管理应用「书目登记」，仅图书一个模块。" +
      "依次包含书名（必填文本）、作者（可选文本）、馆藏号（可选文本）。支持新增、搜索、编辑、删除，刷新后保留记录。" };
    const { project, run } = await api("projects", creation);
    assert.ok(project && run, "没有创建应用");
    const path = "projects/" + project.id;
    const first = await ready(run.id);
    const created = await finish("create");
    assert.ok(created.requests >= 2);
    const firstUsage = usageAt("首次生成任务", first.usage, created);
    const original = await api(path);
    const view = { kind: "draft", ref: original.project.draftVersionId };
    assert.equal(original.versions.length, 1);
    assert.equal((await api("projects", creation)).run.id, run.id);
    await other.api(path, undefined, 404);
    await other.api("runs/" + run.id, undefined, 404);
    await noCalls("重复创建、刷新与越权读取");

    const question = { requestId: "lookup", prompt: "上一次任务完成了吗？只查询上次的任务记录，不要修改。", view };
    const response = await api(path + "/runs", question);
    assert.equal(response.exchange?.kind, "answer", "只读追问没有得到答复");
    const asked = await finish("answer");
    const answerUsage = usageAt("问答返回", response.exchange.usage, asked);
    const replay = await api(path + "/runs", question);
    assert.equal(replay.exchange.id, response.exchange.id);
    usageAt("问答重放", replay.exchange.usage, asked, answerUsage);
    await api(path + "/runs", { ...question, prompt: "不同的消息" }, 409);
    await other.api(path + "/runs", question, 404);
    await noCalls("问答重放、冲突与越权");

    const change = { prompt: "给图书新增一个书架字段，类型为可选文本。保留原有字段和已有记录。",
      requestId: "change", view, baseVersionId: view.ref, debug: true };
    const { proposal } = await api(path + "/runs", change);
    assert.ok(proposal?.id && proposal.source === "llm", "未取得真实候选");
    const proposed = await finish("change");
    assert.ok(proposed.requests >= 2);
    const editUsage = usageAt("修改返回", proposal.usage, proposed);
    const duplicate = await api(path + "/runs", change);
    assert.equal(duplicate.proposal.id, proposal.id);
    usageAt("提案重放", duplicate.proposal.usage, proposed, editUsage);
    const url = path + "/proposals/" + proposal.id;
    await other.api(url, { action: "confirm" }, 404);
    await noCalls("重放提案、跨用户确认");

    async function inspect(confirmedId) {
      const data = await api(path);
      const lines = data.history.filter(line => line.role === "ai");
      const labels = confirmedId ? "确认后" : "确认前";
      check(labels + "作者消息带有 AI 用量", data.history.every(line => line.role === "ai" || !line.usage));
      usageAt(labels + "首版运行", data.runs.find(r => r.id === run.id)?.usage, created, firstUsage);
      usageAt(labels + "首版消息", lines.find(line => line.runId === run.id)?.usage, created, firstUsage);
      usageAt(labels + "答复消息", lines.find(line => line.text === response.exchange.text)?.usage, asked, answerUsage);
      if (confirmedId) {
        assert.equal(data.versions.length, 2);
        assert.equal(data.proposal, null);
        usageAt("确认任务", data.runs.find(r => r.id === confirmedId)?.usage, proposed, editUsage);
        usageAt("确认消息", lines.find(line => line.runId === confirmedId)?.usage, proposed, editUsage);
      } else {
        assert.equal(data.versions.length, 1);
        assert.equal(data.proposal?.id, proposal.id);
        usageAt("待确认方案", data.proposal.usage, proposed, editUsage);
      }
      const current = base + "/api/preview/" + project.id + "?v=" + data.project.draftVersionId;
      const preview = await fetch(current, { headers: { cookie: "atoms_author=" + raw } });
      assert.equal(preview.status, 200);
      await preview.arrayBuffer();
      assert.equal((await fetch(current, { headers: { cookie: "atoms_author=" + other.raw } })).status, 404);
      const totals = [firstUsage, answerUsage, editUsage];
      if (totals.every(Boolean) && !process.argv.includes("--api-only")) {
        const script = "scripts/test-turn-usage.py";
        for (let i = 0; ; i++) {
          const stamp = (await stat(script)).mtimeMs;
          const child = spawn(pythonExecutable(), ["-X", "utf8", script, confirmedId ? "confirmed" : "pending"], {
            env: { ...browserEnvironment(), ATOMS_BASE_URL: base, TURN_SLUG: project.slug, TURN_AUTHOR: raw,
              ...(confirmedId && screenshot && { TURN_SCREENSHOT: screenshot }) },
            stdio: ["pipe", "inherit", "ignore"], timeout: 60000, windowsHide: true,
          });
          child.stdin.end(JSON.stringify(totals));
          const [code] = await once(child, "exit");
          if (code === 0) break;
          if (i || !process.argv.includes("--review")) { errors.push(labels + "工作台明细"); break; }
          for (let j = 0; j < 90 && (await stat(script)).mtimeMs === stamp; j++) await sleep(1000);
          if ((await stat(script)).mtimeMs === stamp) { errors.push(labels + "工作台明细"); break; }
        }
      }
      await noCalls(labels + "预览、详情与页面刷新");
      console.log(JSON.stringify({ phase: labels, stages: totals.map(u => u?.stages), issues: errors }));
    }
    await inspect();
    const accepted = await api(url, { action: "confirm" });
    assert.equal((await api(url, { action: "confirm" })).run.id, accepted.run.id);
    const confirmed = await ready(accepted.run.id);
    usageAt("单独读取已确认运行", confirmed.usage, proposed, editUsage);
    await noCalls("确认与重复确认");
    await inspect(confirmed.id);
    console.log(JSON.stringify({ total: aggregate(calls), successfulResponses: calls.filter(r => r.status === 200).length }));
    assert.deepEqual(errors, []);
    console.log("PASS 每轮请求与用量匹配，重发、确认、预览、刷新及越权操作未新增模型请求");
  });
}
if (process.env.P06_LOCAL_METER === "1") preload();
else await run();
