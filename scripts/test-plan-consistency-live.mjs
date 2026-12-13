// Node 24, after npm run build. Starts its own loopback server and uses real qwen-plus credits only with --live.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { llmModel } from "../src/lib/llm.ts";

if (!process.argv.includes("--live")) {
  console.log("Add --live to run real qwen-plus checks. Optional --data or --game selects one scenario.");
  process.exit(0);
}
assert.equal(llmModel(), "qwen-plus", "只使用已配置的 qwen-plus");
process.env.ATOMS_BASE_URL = "http://127.0.0.1:3112";
const { BASE, client } = await import("./client.mjs");
const author = client();
const dir = await mkdtemp(join(tmpdir(), "atoms-plan-live-"));
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "3112"],
  { env: { ...process.env, ATOMS_DATA_DIR: dir, NEXT_TELEMETRY_DISABLED: "1" }, windowsHide: true, stdio: "inherit" });
const exited = once(server, "exit");
async function api(path, body) {
  assert.equal(server.exitCode, null);
  const response = await author(BASE + "/api/" + path, body ? {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  } : {});
  const data = await response.json();
  assert.ok(response.ok, data.error || "HTTP " + response.status);
  return data;
}
async function send(prompt, prev) {
  const id = crypto.randomUUID();
  const path = "design-sessions" + (prev ? "/" + prev.id + (prompt ? "/messages" : "/plan") : "");
  const data = await api(path, prev ? { expectedRevision: prev.revision, requestId: id, message: prompt } : { requestId: id, prompt });
  const s = data.session;
  assert.equal(s.model, "qwen-plus");
  assert.equal(s.source, "llm");
  assert.ok(!("history" in s || "buildPrompt" in s || "resetContext" in s));
  console.log("Plan", s.revision, s.brief.kind, s.status, s.brief.title, s.questions.map(q => q.question));
  return s;
}
async function records() {
  const first = await send("我想给读书会做一个管理工具，用来登记图书。需要新增、搜索、编辑和删除记录，刷新后还在。书名和作者必填，分类是单选，先问我需要哪些分类。");
  assert.equal(first.brief.kind, "data");
  assert.ok(first.questions.some(q => /分类|类别/.test(q.question)));
  const message = first.questions.map((q, i) => (i + 1) + ". " + q.question + "\n" +
    (/分类|类别/.test(q.question) ? "小说、历史、科普" : "你决定")).join("\n");
  const next = await send(message + "\n不需要下载和自动联动，其他你决定。请整理方案。", first);
  assert.equal(next.status, "pending_confirmation");
  assert.equal(next.brief.kind, "data");
  assert.equal(next.questions.length, 0);
  for (const tag of ["小说", "历史", "科普"]) assert.ok(JSON.stringify(next.brief.features).includes(tag), tag);
  const path = "design-sessions/" + next.id + "/confirm";
  const payload = { expectedRevision: next.revision, requestId: crypto.randomUUID() };
  const { project, run } = await api(path, payload);
  assert.equal((await api(path, payload)).run.id, run.id);
  const projectPath = "projects/" + project.id;
  const end = Date.now() + 100000;
  let state;
  do {
    state = await api(projectPath);
    if (state.runs[0].finishedAt) break;
    await sleep(750);
  } while (Date.now() < end);
  assert.equal(state.runs[0].status, "ready");
  assert.equal(state.runs[0].source, "llm");
  assert.equal(state.runs[0].model, "qwen-plus");
  assert.equal(state.versions.length, 1);
  assert.ok(!state.project.spec.web);
  const fields = state.project.spec.collections.flatMap(c => c.fields);
  assert.ok(fields.some(f => ["小说", "历史", "科普"].every(tag => f.options?.includes(tag))));
  console.log("PASS 读书会分类回答保留，确认重放同一任务，真实模型交付一个数据应用版本");
  const query = await api(projectPath + "/runs", {
    discuss: true, prompt: "给图书增加阅读状态字段，先问我用哪些状态选项。保留现有分类和字段。",
  });
  assert.equal(query.exchange?.kind, "clarify");
  assert.ok(query.exchange.questions.every(q => !/哪些分类|哪些类别/.test(q.question)));
  const result = await api(projectPath + "/runs", {
    replyTo: query.exchange.id, prompt: "阅读状态用未读、在读、已读，不要评分字段，其他你决定。保留分类。",
  });
  assert.ok(result.proposal?.changes?.length);
  assert.equal(result.proposal.source, "llm");
  assert.match(JSON.stringify(result.proposal.changes), /阅读状态/);
  assert.doesNotMatch(JSON.stringify(result.proposal.changes), /评分/);
  assert.equal((await api(projectPath)).versions.length, 1);
  console.log("PASS 已有项目通过讨论形成新增字段提案，未重复追问分类，确认前草稿未变");
}
async function switchGame() {
  const first = await send("开发一个叫竹影寻踪的单机游戏，点开卡片找出相同竹叶，每次翻两张。其他你决定。");
  const next = await send("换一个完全不同的单机游戏，叫星环跃动，玩家点击画面让小球跳过圆环障碍，每过一关得一分，碰到障碍结束，可重开。其余你决定。", first);
  const final = await send(undefined, next);
  for (const s of [next, final]) {
    assert.equal(s.brief.kind, "game");
    assert.equal(s.status, "pending_confirmation");
    assert.match(JSON.stringify(s.brief), /圆环|星环/);
    assert.doesNotMatch(JSON.stringify(s.brief), /竹影|竹叶|翻牌|卡片|配对/);
  }
  console.log("PASS 同类游戏更换目标，重新整理后旧玩法和名称未回流");
}
try {
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    assert.equal(server.exitCode, null);
    if ((await fetch(BASE + "/api/projects").catch(() => null))?.ok) break;
  }
  assert.equal((await api("projects")).projects.length, 0);
  if (!process.argv.includes("--game")) await records();
  if (!process.argv.includes("--data")) await switchGame();
} finally {
  if (server.exitCode === null) server.kill();
  await exited;
}
