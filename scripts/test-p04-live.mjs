// Model calls require explicit live mode. Baselines are local fixtures and fixes use the real model.
import assert from "node:assert/strict";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isolated, seed, command, diagnosisOf } from "./test-p04-fixtures.mjs";

const options = new Map(process.argv.slice(2).map(arg => {
  const at = arg.indexOf("=");
  return at < 0 ? [arg, ""] : [arg.slice(0, at), arg.slice(at + 1)];
}));
const offline = options.has("--offline");
const enforceEvidence = !options.has("--baseline-only");
assert(offline !== options.has("--live"), "请明确选择 --offline 或 --live");
assert(!options.has("--baseline-only") || offline, "baseline-only 仅用于离线验证旧基线");
const max = Number(options.get("--limit"));
const model = options.get("--model");
if (!offline) assert(model && Number.isSafeInteger(max) && max > 0, "需要已授权的 --model 和 --limit");
if (offline) process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const { store, jobs, debug, qa, planner, orchestrator } = env;
let calls = 0;
const nativeFetch = globalThis.fetch;
if (!offline) assert(env.llm.llmStatus().enabled && env.llm.llmStatus().model === model, "模型配置与参数不一致");
globalThis.fetch = async (url, init) => {
  assert(!offline && calls < max && String(url).endsWith("/chat/completions"), "超出本轮授权");
  assert.equal(JSON.parse(init.body).model, model);
  calls++;
  return nativeFetch(url, init);
};

async function waitVersion(task) {
  for (let i = 0; i < 300 && !store.getRun(task.id).finishedAt; i++) await sleep(100);
  assert.equal(store.getRun(task.id).status, "ready");
}

function scopeCheck(sample, job) {
  const { scope, saved } = sample;
  assert.equal(job.baseVersionId, saved.draftVersionId);
  assert.equal(jobs.getJob({ ...scope, owner: store.uid("other_") }, job.id), null);
  assert.equal(jobs.getJob({ ...scope, pid: store.uid("other_") }, job.id), null);
  assert.equal(store.ownedProject(scope.owner, scope.pid).draftVersionId, saved.draftVersionId);
  assert.equal(store.pendingReview(scope.pid)?.id ?? null, job.proposalId ?? null);
}

async function verify(name, custom) {
  const sample = await seed(env, name, custom);
  const { scope, saved, run } = sample;
  if (custom) {
    const original = store.getVersion(scope.pid, saved.draftVersionId);
    assert.equal(original.files["src/App.tsx"], custom[2]);
    if (custom[3].css !== undefined) assert.equal(original.files["src/styles.css"], custom[3].css);
    if (custom[3].hash) assert.equal(sample.artifact.hash, custom[3].hash, "基准与提供的源码摘要不符");
    console.log("FIXTURE", "isolated baseline file digest", sample.artifact.hash);
  }
  const cmd = command(env, sample);
  const { ticket, job } = jobs.enqueue(scope, cmd, cmd.prompt);
  assert.ok(ticket);
  const beforeCalls = calls;
  await debug.runDebug(ticket, job, cmd.mode);
  assert(calls > beforeCalls, "未执行真实模型请求");
  const result = jobs.getJob(scope, job.id);
  console.log("RESULT", name, result.status, result.baseline?.map(x => x.status), result.attempts.map(a => a.checks.map(x => x.status)));
  scopeCheck(sample, result);
  const diagnosis = diagnosisOf(result);
  assert.equal(diagnosis.reproduction, "reproduced");
  assert.equal(result.status, "pending_confirmation");
  assert.equal(store.listVersions(scope.pid).length, 1);
  assert.equal(jobs.enqueue(scope, cmd, cmd.prompt).ticket, undefined);
  assert.ok(result.plan && planner.validPlan(result.plan));
  assert.ok(result.plan.checks.some(c => c.role === "goal" && result.baseline.some(o => o.id === c.id && o.status === "failed")));
  const last = result.attempts.at(-1);
  const checks = new Map(last.checks.map(c => [c.id, c.status]));
  assert.ok(result.plan.checks.filter(c => c.required).every(c => checks.get(c.id) === "passed"));
  assert.ok(last.evidence?.some(e => ["verification","browser"].includes(e.source)), "候选缺少复验证据");
  const { candidate } = store.proposalEntry(scope.pid, result.proposalId);
  const at = calls;
  const task = await orchestrator.startRun(saved, candidate.prompt, "iterate", { candidate, parentRunId: run.id });
  await waitVersion(task);
  const applied = jobs.getJob(scope, job.id);
  const project = store.ownedProject(scope.owner, scope.pid);
  assert.equal(applied.status, "applied");
  assert.equal(applied.versionId, project.draftVersionId);
  assert.equal(store.listVersions(scope.pid).length, 2);
  const current = store.getVersion(scope.pid, project.draftVersionId);
  assert.equal(current.runId, task.id);
  const artifact = store.getArtifact(scope.pid, current.artifactHash);
  assert.ok(artifact && artifact.hash !== sample.artifact.hash);
  const replay = await qa.runChecks({ plan: result.plan, spec: current.spec, artifact });
  assert.deepEqual(replay.map(x => x.id), result.plan.checks.map(x => x.id));
  assert.ok(replay.every((x, i) => !result.plan.checks[i].required || x.status === "passed"));
  assert.equal(calls, at, "确认与重放不应请求模型");
  assert.equal(project.publishedVersionId, undefined);
  console.log("PASS", name, "原版复现、诊断、候选、版本绑定及独立重载");
}

async function evidenceCases() {
  const plan = planner.validatePlan({ goal: "查看公告显示开放信息", viewport: "desktop",
    steps: [{ action: "click", target: "查看公告" }],
    checks: [{ id: "notice", title: "公告正文", assert: "contains", target: "@page",
      expected: "下周二闭馆", required: true, role: "goal", after: 1 }] });
  const clean = await seed(env, "clean");
  const evidenced = await seed(env, "evidence");
  let authorizedId;
  for (const [n, sample] of [["clean", clean], ["evidence", evidenced]]) {
    const base = store.getVersion(sample.scope.pid, sample.saved.draftVersionId);
    const task = await orchestrator.startRun(sample.saved, "生成隔离历史草稿", "restore",
      { restore: base, parentRunId: sample.run.id });
    await waitVersion(task);
    sample.saved = store.ownedProject(sample.scope.owner, sample.scope.pid);
    if (n === "evidence") {
      const diagnostic = env.diagnosis.previewFinding(0, sample.saved.draftVersionId);
      authorizedId = diagnostic.id;
      store.recordDiagnostic(sample.scope.pid, diagnostic);
      store.recordDiagnostic(sample.scope.pid, env.diagnosis.previewFinding(413, base.id));
    } else {
      store.recordDiagnostic(sample.scope.pid, env.diagnosis.previewFinding(401, base.id));
    }
  }
  // Same version string alone must not authorize evidence from a different project or author.
  store.recordDiagnostic(evidenced.scope.pid, env.diagnosis.previewFinding(404, clean.saved.draftVersionId));
  for (const [n, sample] of [["clean", clean], ["evidence", evidenced]]) {
    const cmd = command(env, sample);
    const { ticket, job } = jobs.enqueue(sample.scope, cmd, cmd.prompt);
    const count = calls;
    await debug.runDebug(ticket, job, cmd.mode, undefined, { plan: async () => plan, check: qa.runChecks, evidence: env.evidence?.projectEvidence,
      revise: async () => { throw Error("没有浏览器故障时不应进入候选修复"); } });
    const result = jobs.getJob(sample.scope, job.id);
    scopeCheck(sample, result);
    assert.equal(calls, count);
    assert.equal(result.attempts.length, 0);
    assert.ok(!result.proposalId);
    assert.equal(store.listVersions(sample.scope.pid).length, 2);
    assert.ok(result.baseline?.some(x => x.id === "notice" && x.status === "passed"));
    if (!enforceEvidence) continue;
    const doc = diagnosisOf(result);
    assert.notEqual(doc.reproduction, "reproduced");
    const preview = doc.evidence.filter(e => e.source === "preview");
    if (n === "evidence") {
      assert(preview.some(e => e.id === authorizedId && e.code === "preview.runtime"), "同项目同版本已有授权诊断被忽略");
      assert.ok(!doc.findings.some(f => f.status === "confirmed" &&
        f.evidenceIds.every(id => preview.some(e => e.id === id))), "上报线索不能单独证明根因");
      assert.ok(["needs_review","not_reproduced"].includes(result.status));
    } else {
      assert.equal(preview.length, 0, "不应读取旧版本及另一项目记录");
      assert.equal(result.status, "not_reproduced");
    }
    assert.ok(!preview.some(e => ["preview.http.401","preview.http.404","preview.http.413"].includes(e.code) || /HTTP (401|404|413)/.test(e.summary)));
    console.log("PASS", n, "浏览器未复现、证据范围及无候选");
  }
  if (enforceEvidence) {
    const { scope, saved } = evidenced;
    assert.deepEqual(env.evidence.projectEvidence(saved, clean.scope.owner, saved.draftVersionId), []);
    const restore = store.getVersion(scope.pid, saved.draftVersionId);
    await waitVersion(await orchestrator.startRun(saved, "切换证据所绑定的草稿", "restore",
      { restore, parentRunId: restore.runId }));
    const next = store.ownedProject(scope.owner, scope.pid);
    assert.notEqual(next.draftVersionId, saved.draftVersionId);
    assert.deepEqual(env.evidence.projectEvidence(saved, scope.owner, saved.draftVersionId), []);
    assert.ok(!env.evidence.projectEvidence(next, scope.owner, next.draftVersionId).some(e => e.id === authorizedId));
    console.log("PASS scope", "跨作者查询被拒绝，切换草稿后旧诊断不再作为当前证据");
  }
  const absent = planner.validatePlan({ goal: "操作后更新预览", viewport:"desktop",
    steps:[{action:"click",target:"不存在的刷新按钮"}],
    checks:[{id:"notice", title:"验证预览文字", assert:"contains", target:"@page",
      expected:"最新公告", required:true, role:"goal", after:1}] });
  const sample = await seed(env, "clean");
  const cmd = command(env, sample);
  const {ticket,job} = jobs.enqueue(sample.scope, cmd, cmd.prompt);
  let revises = 0;
  await debug.runDebug(ticket, job, cmd.mode, undefined, { plan:async()=>absent, check:qa.runChecks,
    revise:async()=>{ revises++; throw Error("证据不足") } });
  const result = jobs.getJob(sample.scope, job.id);
  scopeCheck(sample, result);
  assert.equal(revises, 0);
  assert.equal(result.status, "needs_review");
  assert.ok(!result.proposalId && result.attempts.length === 0);
  assert.equal(store.listVersions(sample.scope.pid).length, 1);
  if (enforceEvidence) assert.equal(diagnosisOf(result).reproduction, "unverified");
  console.log("PASS missing", "控件缺失且无证据时停在原稿");
}

async function offlineFieldEvidence() {
  const sample = await seed(env, "data");
  const version = sample.saved.draftVersionId;
  const item = env.diagnosis.previewFinding(400, version, "required");
  store.recordDiagnostic(sample.scope.pid, item);
  const prompt = "保存时提示必填，无法保存。只把备注改为选填。";
  const cmd = { ...command(env, sample, "reproduce"), prompt };
  const plan = planner.validatePlan({ goal:"留空的备注能保存", viewport:"desktop",
    steps:[{action:"click",target:"不存在的快捷保存"}],
    checks:[{id:"saved",title:"从实际记录读回",assert:"persisted",target:"@list",expected:"空值探针",
      required:true,role:"goal",after:1}] });
  const { ticket, job } = jobs.enqueue(sample.scope, cmd, cmd.prompt);
  await debug.runDebug(ticket, job, "reproduce", undefined, {
    plan: async () => plan, check:qa.runChecks, evidence:env.evidence.projectEvidence,
    alternate:env.replay.verifyOffline, revise:async()=>{ throw Error("只复现") },
  });
  const result = jobs.getJob(sample.scope, job.id);
  scopeCheck(sample, result);
  const doc = diagnosisOf(result);
  assert.equal(result.status, "needs_review");
  assert.equal(doc.reproduction, "unverified");
  assert.equal(result.baseline.find(o=>o.id==="saved").status, "needs_review");
  assert.ok(doc.evidence.some(e => e.id === item.id && e.code === "preview.required-hint"));
  assert.ok(doc.evidence.some(e => e.source === "verification" && e.code === "offline.field-required.baseline"));
  assert.equal(result.attempts.length, 0);
  assert.equal(store.listVersions(sample.scope.pid).length, 1);
  console.log("PASS alternate", "授权预览线索与独立字段约束证据均保留，页面保存待复核");
}

async function checkBaselines() {
  const click = target => ({action:"click", target});
  const fill = (target,value) => ({action:"fill",target,value});
  const wait = ms => ({action:"wait",ms});
  const cases = {
    game: [[click("开始滑行"), wait(750)], "direction", "@canvas", "right"],
    site: [[click("开放时间")], "contains", "@page", "周末开放"],
    tool: [[fill("长度","3"), click("换算")], "equals", "@output", "300"],
    data: [[click("新增第一条图书"), fill("书名","月桥"), click("保存"), wait(700)], "persisted", "@list", "月桥"],
    general: [[fill("草稿","松柏"), click("下一步")], "equals", "@output", "松柏"],
  };
  for (const name of Object.keys(cases)) {
    const sample = await seed(env, name);
    const [steps, assertion, target, expected] = cases[name];
    const plan = planner.validatePlan({ goal: sample.prompt, viewport: "desktop", steps,
      checks: [{id:"result", title:"复现故障", role:"goal", required:true, assert:assertion,
        target, expected, after:steps.length }] });
    const rows = await qa.runChecks({ plan, spec:sample.spec, artifact:sample.artifact });
    assert.deepEqual(rows.map(x => x.status), ["failed","passed"], JSON.stringify(rows));
    console.log("PASS", name, "基准实际行为失败，运行环境正常");
  }
}

async function liveUnresolved() {
  const sample = await seed(env, "clean", ["现场纸质回执",
    "点击打印没有出纸，请修复现场打印机。这个页面没有打印入口，实际纸张必须从打印机输出。",
    "export default function App(){return <main><h1>现场登记摘要</h1></main>}"]);
  const cmd = command(env, sample);
  const {ticket,job} = jobs.enqueue(sample.scope, cmd, cmd.prompt);
  const beforeCalls = calls;
  await debug.runDebug(ticket, job, cmd.mode);
  const result = jobs.getJob(sample.scope, job.id);
  scopeCheck(sample, result);
  assert(calls > beforeCalls, "未执行真实规划或诊断请求");
  assert.ok(["needs_review","not_reproduced"].includes(result.status), result.status);
  assert.notEqual(diagnosisOf(result).reproduction, "reproduced");
  assert.ok(!result.proposalId && result.attempts.length === 0);
  assert.equal(store.listVersions(sample.scope.pid).length, 1);
  console.log("PASS unresolved", "证据不足且未签发候选或版本");
}

async function liveAlternate() {
  const hook = (await import("node:module")).registerHooks({
    resolve(name, ctx, next) {
      if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(name))
        name += name.endsWith("/modules") ? "/index.ts" : ".ts";
      return next(name, ctx);
    },
  });
  const [revision, context, record] = await Promise.all([
    import("../src/lib/revise.ts"), import("../src/lib/context/project.ts"), import("../src/lib/debug/record-replay.ts"),
  ]).finally(() => hook.deregister());
  const sample = await seed(env, "data");
  const prompt = "在预览里无法保存。图书备注被标成必填，请只把备注改为选填。";
  const plan = planner.validatePlan({ goal: "保存并读回", viewport: "desktop",
    steps: [{ action: "click", target: "当前页面没有的快捷保存" }],
    checks: [{ id: "saved", title: "读回", assert: "persisted", target: "@row", expected: "隔离记录",
      after: 1, required: true, role: "goal" }] });
  const cmd = { ...command(env, sample), prompt };
  const { ticket, job } = jobs.enqueue(sample.scope, cmd, prompt);
  const at = calls;
  await debug.runDebug(ticket, job, cmd.mode, undefined, {
    plan: async () => plan, check: qa.runChecks, evidence: env.evidence.projectEvidence,
    alternate: env.replay.verifyOffline, recordReplay: record.replayRecordConstraint,
    revise: async (project, instruction, feedback, signal) => {
      const patched = await revision.reviseWithLlm(project.spec, instruction, context.projectContext(project, feedback));
      signal.throwIfAborted();
      return debug.constrainDebugRevision(project.spec, patched.spec, feedback);
    },
  });
  assert.ok(calls > at);
  const result = jobs.getJob(sample.scope, job.id);
  assert.equal(result.status, "needs_review");
  assert.equal(diagnosisOf(result).reproduction, "unverified");
  assert.ok(result.diagnosis.evidence.some(e => e.code === "record.required"));
  assert.ok(result.attempts.some(a => a.evidence?.some(e => e.code === "record.readback")));
  assert.ok(!result.proposalId);
  assert.equal(store.listVersions(sample.scope.pid).length, 1);
  console.log("PASS alternate", "受控浏览器缺失条件，真实模型改动与真实接口对照通过，页面仍待核对");
}

if (offline) {
  await checkBaselines();
  await evidenceCases();
  if (enforceEvidence) await offlineFieldEvidence();
} else {
  const names = (options.get("--cases") || "game,site,tool,data,general,unresolved").split(",");
  const fixture = options.get("--fixture");
  let custom;
  if (fixture) {
    const resolved = await realpath(fixture);
    const fromRepo = relative(await realpath("."), resolved);
    assert(fromRepo.startsWith("..") || isAbsolute(fromRepo), "私有夹具须位于仓库外");
    const input = await readFile(resolved, "utf8");
    assert(input.length <= 245760);
    const { title, prompt, tsx, css, accent, summary, hash } = JSON.parse(input);
    assert(typeof title === "string" && title.trim() && title.length <= 80);
    assert(typeof prompt === "string" && prompt.trim() && prompt.length <= 4000);
    assert(typeof tsx === "string" && tsx.trim() && tsx.length <= 131072);
    assert.equal(names.join(","), "game");
    assert(css === undefined || (typeof css === "string" && css.length <= 98304));
    assert(accent === undefined || /^#[a-fA-F0-9]{6}$/.test(accent));
    assert(summary === undefined || (typeof summary === "string" && summary.length <= 1000));
    assert(hash === undefined || /^[0-9a-f]{64}$/.test(hash));
    custom = [title, prompt, tsx, {css,accent,summary,hash}];
  }
  for (const name of names) {
    assert(["game","site","tool","data","general","unresolved","alternate"].includes(name), "未知验收类型");
    try {
      if (name === "unresolved") await liveUnresolved();
      else if (name === "alternate") await liveAlternate();
      else await verify(name, custom);
    }
    catch (error) { console.error("FAIL", name, error.message.slice(0, 200)); process.exitCode = 1; }
  }
}
console.log("TOTAL model calls", calls);
