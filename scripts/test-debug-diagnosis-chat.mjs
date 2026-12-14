import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-diagnosis-chat-"));
const hook = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
      name += ".ts";
    return next(name, context);
  },
});
const [core, debug, { answerQuestion, answerDebugDiagnosis, questionContext }, { finding }] = await Promise.all([
  import("../src/lib/store.ts"), import("../src/lib/debug/store.ts"), import("../src/lib/chat/answer.ts"),
  import("../src/lib/diagnosis.ts"),
]);
hook.deregister();

function saveDraft(id, owner, previous) {
  const now = Date.now();
  const run = { id: core.uid("run_"), projectId: id, prompt: "计数工具", status: "queued", phase: "queued",
    mode: previous ? "iterate" : "create", baseVersionId: previous?.draftVersionId,
    credits: 0, startedAt: now, heartbeatAt: now };
  core.beginRun(run, previous ? undefined : { owner, project: {
    id, slug: id, name: id, prompt: "计数工具", status: "draft", spec: null, createdAt: now, updatedAt: now,
  }});
  for (const stage of ["planning", "scaffolding", "implementing", "verifying"]) core.progress(run.id, stage, stage);
  const web = { title: id, summary: "计数工具", accent: "#115599", kind: "tool", tsx: "const count = 0;", css: "main{color:blue}" };
  const files = { "src/App.tsx": web.tsx, "src/styles.css": web.css };
  core.commitVersion(run, "计数工具", { web, appName: id, tagline: web.summary, accent: web.accent, collections: [], pages: [] },
    files, { hash: core.digest(JSON.stringify(files)), web: true, js: "void 0", css: web.css, ms: 1 });
  return core.ownedProject(owner, id);
}

const prompt = "点击递增后计数没有变化，是什么原因？";
const recent = "本次调试的故障是什么原因？请只读分析已有证据，先不改。";
const id = "counter";
const owner = "author";
const project = saveDraft(id, owner);
const other = saveDraft("other", "another");
const basis = project.draftVersionId;
const report = {
  reproduction: "reproduced",
  evidence: [
    { id: "verified", source: "browser", summary: "点击后计数仍为零", code: "internal-code",
      location: { file: "src/App.tsx", line: 1, column: 2 } },
    { id: "user", source: "feedback", summary: "用户观察到按钮没有反应" },
  ],
  findings: [
    { status: "confirmed", summary: "按钮操作没有增加计数", evidenceIds: ["verified"] },
    { status: "suspected", summary: "状态更新可能未触发", evidenceIds: ["user"] },
    { status: "confirmed", summary: "不能仅据反馈确认的说法", evidenceIds: ["user"] },
  ],
  next: "在预览中再次操作递增",
};
function saveDiagnosis(p, author, diagnosis) {
  const cmd = { requestId: core.uid("test_"), prompt: "点击递增后计数没有变化",
    baseVersionId: p.draftVersionId, mode: "reproduce" };
  const { job, ticket } = debug.enqueue({ pid: p.id, owner: author }, cmd, cmd.prompt);
  debug.checkpoint(ticket, { ...job, diagnosis, status: "needs_review", finishedAt: Date.now(),
    attempts: [{ round: 1, cause: "candidate-cause", change: "candidate-change", result: "",
      checks: [], diff: ["candidate-private-diff"] }] });
}
saveDiagnosis(project, owner, report);
saveDiagnosis(other, "another", { ...report, findings: [], evidence: [
  { id: "external", source: "source", summary: "foreign-project-report" },
] });
const snapshot = () => JSON.stringify([core.listVersions(id), core.listRuns(id), core.pendingReview(id), core.getBalance(owner)]);
const initial = snapshot();
for (const q of [prompt, recent]) {
  const response = await answerQuestion(project, q, owner);
  assert.equal(response.status, 200);
  const { exchange } = await response.json();
  assert.equal(exchange.memoryEligible, false);
  assert.equal(exchange.baseVersionId, basis);
  assert.match(exchange.text, /已证实 · 按钮操作没有增加计数 \[证据 1\]/);
  assert.match(exchange.text, /隔离浏览器（src\/App.tsx:1:2）/);
  assert.match(exchange.text, /推测 · 状态更新可能未触发/);
  assert.match(exchange.text, /证据不足 · 不能仅据反馈确认的说法/);
  assert.doesNotMatch(exchange.text, /candidate-|internal-code|foreign-project-report/);
}
assert.equal(snapshot(), initial);
assert.equal(questionContext(project, prompt).context.previous.length, 0);
const database = new DatabaseSync(join(process.env.ATOMS_DATA_DIR, "platform.sqlite"), { readOnly: true });
assert.equal(database.prepare("SELECT count(*) AS n FROM requests WHERE model=1").get().n, 0);
database.close();
assert.equal(answerDebugDiagnosis(project, prompt, "another").status, 404);
assert.equal(answerDebugDiagnosis(project, "点击递增后计数没有变化，请修复", owner), null);
assert.equal(answerDebugDiagnosis(project, "请问一下如何设置主题色？", owner), null);
const newer = saveDraft(id, owner, project);
assert.equal(answerDebugDiagnosis(newer, recent, owner), null);
assert.throws(() => answerDebugDiagnosis(project, prompt, owner), core.StaleReview);
console.log("PASS 同版本只读诊断、证据分级、追问、禁止跨项目和旧版本引用、无模型调用或草稿写入");

core.recordDiagnostic(id, finding("runtime", "预览", "预览窗口报告了运行时异常。", basis));
for (const q of ["蛇一直处于正中间，没有移动，是什么原因导致的？", "蛇不移动是什么原因？", "按钮没有反应，什么原因？"])
  assert.equal(answerDebugDiagnosis(newer, q, owner), null, "旧版作者日志不可引用");
core.recordDiagnostic(id, finding("runtime", "预览", "预览窗口报告了运行时异常。", newer.draftVersionId));
for (const q of ["蛇一直处于正中间，没有移动，是什么原因导致的？", "蛇不移动是什么原因？", "按钮没有反应，什么原因？"]) {
  const res = await answerQuestion(newer, q, owner);
  assert.equal(res.status, 200);
  const { exchange } = await res.json();
  assert.match(exchange.text, /没有可靠的复现结果/);
  assert.match(exchange.text, /证据不足.*无法把这些观察/);
  assert.match(exchange.text, /\[证据 1\] 作者预览/);
  assert.doesNotMatch(exchange.text, /已证实|状态更新|candidate-/);
}
console.log("PASS 用户原始故障问法和当前作者预览线索，存量日志不充当已复现或故障根因");
