// Offline policy and SQLite checks. No model output is simulated or used as product evidence.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-app-questions-"));
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const [store, { answerQuestion, questionContext }, { decide, conversation }, { capabilityReply }] = await Promise.all([
  import("../src/lib/store.ts"), import("../src/lib/chat/answer.ts"), import("../src/lib/dialogue.ts"),
  import("../src/lib/chat/capabilities.ts"),
]);
hook.deregister();

function create(id) {
  const now = Date.now();
  const project = { id, slug: id, name: id, prompt: "计时", status: "draft", spec: null, createdAt: now, updatedAt: now };
  const run = { id: store.uid("run_"), projectId: id, prompt: "实现阶段切换", status: "queued", phase: "queued",
    mode: "create", credits: 0, startedAt: now, heartbeatAt: now };
  store.beginRun(run, { owner: id, project });
  for (const stage of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(run.id, stage, stage);
  const web = { title: id, summary: "计时工具", accent: "#115599", kind: "tool",
    tsx: "const rest = count % 4 === 0; // " + id + "\nconst secret = 'hidden-value';", css: "main{color:blue}" };
  const spec = { web, appName: id, tagline: web.summary, accent: web.accent, collections: [], pages: [] };
  const files = { "src/App.tsx": web.tsx, "src/styles.css": web.css };
  store.commitVersion(run, "首版", spec, files,
    { hash: store.digest(JSON.stringify(files)), web: true, js: "void 0", css: web.css, ms: 1 });
  return store.ownedProject(id, id);
}
const project = create("clock");
const other = create("foreign-project");
const base = project.draftVersionId;
const first = "专注时长、短休息和长休息分别代表什么？";
const follow = "那它每四轮会自动进入长休息吗？";
const edit = "帮我改成每三轮长休息";
const classify = input => decide(project, input, capabilityReply(input, project.spec.web.kind));
const pending = store.saveReview(project.id, { spec: project.spec, prompt: "unapplied-change",
  baseVersionId: base, changes: [], unchanged: [] });
const before = () => JSON.stringify([store.listRuns(project.id), store.listVersions(project.id),
  store.pendingReview(project.id), store.getBalance(project.id), store.ownedProject(project.id, project.id)]);
const original = before();
assert.ok(pending.id);
assert.equal((await answerQuestion(project, first, other.id)).status, 404);
for (const q of [first, follow, "帮我解释一下这个计时器的工作流程", "当前版本支持暂停吗？", "如果改成三轮会怎样？", "修改时长会影响什么？"]) {
  assert.equal(classify(q).question, true, q);
  const response = await answerQuestion(project, q, project.id);
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /模型/);
}
for (const change of [edit, "把时长改成15分钟可以吗？", "支持暂停和重置", "不要修改颜色，帮我改成每三轮长休息"]) {
  assert.deepEqual(classify(change), { prompt: change });
}
assert.equal(store.listExchanges(project.id).length, 0);
console.log("PASS 两轮番茄钟咨询只读，模型关闭返回 503，明确修改仍进入原提案分流");

const note = { id: store.uid("qa_"), kind: "answer", prompt: first, text: "history-marker",
  ts: Date.now(), baseVersionId: base };
store.saveExchange(other.id, { ...note, text: "other-answer" });
store.saveExchange(project.id, { ...note, id: store.uid("qa_"), baseVersionId: "older", text: "old-answer" });
const { guard } = questionContext(project, first);
store.saveAppAnswer(project.id, note, guard);
assert.throws(() => store.saveAppAnswer(project.id, note, guard), store.StaleReview);
const { context } = questionContext(project, follow);
assert.deepEqual(context.previous, [{ question: first, answer: note.text }]);
assert.equal(context.hasPendingProposal, true);
assert.match(context.component, /count % 4/);
assert.doesNotMatch(JSON.stringify(context), /other-answer|foreign-project|old-answer|hidden-value|unapplied-change/);
assert.throws(() => questionContext({ ...project, draftVersionId: other.draftVersionId }, follow), store.StaleReview);
for (let i = 0; i < 6; i++) store.saveExchange(project.id, { ...note, id: store.uid("qa_"), text: String(i) });
assert.deepEqual(questionContext(project, follow).context.previous.map(p => p.answer), ["2", "3", "4", "5"]);
assert.match(classify("当前版本是什么？").exchange.text, /草稿 V1/);
assert.match(classify("刷新后还会保存吗？").exchange.text, /刷新/);
assert.equal(classify("是否可以加入音乐效果。背景音乐和碰撞声音内容").exchange.kind, "answer");
assert.equal(conversation(project, store.listRuns(project.id)).at(-1).exchangeKind, "answer");
assert.equal(before(), original);
const late = questionContext(project, follow);
assert.ok(classify("取消").exchange);
assert.throws(() => store.saveAppAnswer(project.id, note, late.guard), store.StaleReview);
assert.equal(store.pendingReview(project.id), null);
assert.match(classify("为什么报错？").exchange.text, /诊断|错误证据/);
const data = { ...project, spec: { ...project.spec, web: undefined, collections: [
  { name: "books", label: "图书", fields: [{ name: "title", label: "书名", type: "text" }] },
] } };
assert.match(decide(data, "有哪些字段？").exchange.text, /书名/);
console.log("PASS 当前源码、同版本最近四轮、脱敏、跨项目隔离和迟到拦截，提案、任务、版本、积分均不变");
