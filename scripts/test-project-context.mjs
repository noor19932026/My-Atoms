// Node 24 离线验证项目记忆的来源、隔离和模型请求。不发送请求或模拟模型响应。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-project-memory-"));
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const [store, design, { projectContext, diagnosticContext }, { componentFacts }, { questionContext }, { webPrompt }, { decide, conversation }] =
  await Promise.all(["store", "design/store", "context/project", "context/components", "chat/answer", "web/model", "dialogue"]
    .map(name => import("../src/lib/" + name + ".ts")));
hook.deregister();

const owner = "owner";
const base = { appName: "计时", tagline: "循环", accent: "#123456", collections: [], pages: [] };
const web = {
  kind: "tool", title: base.appName, summary: base.tagline, css: "", accent: base.accent,
  tsx: 'function App(){const [minutes,setMinutes]=useState<number>(25);const [short]=React.useState(5);const [long]=useState(15);' +
    'return <section><h2>计时设置</h2><label htmlFor="work">专注时长（分钟）</label><input type="number" id="work" value={minutes}/>' +
    '<label>短休息<input type="number" value={short}/></label><input type="number" aria-label="长休息" value={long}/>' +
    '<input type="password" value="hidden-value" aria-label="私密"/><button>开始</button></section>}',
};
const spec = { ...base, web };
const first = "专注时长、短休息和长休息分别代表什么？";
const edit = "刚才那三个输入框，改成滑动条";
for (const kind of ["game", "site", "tool", "general"]) {
  const facts = componentFacts({ ...spec, web: { ...web, kind } }, first).filter(f => f.type === "number");
  assert.deepEqual(facts.map(f => [f.section, f.label, f.binding, f.initial]), [
    ["计时设置", "专注时长（分钟）", "minutes", "25"], ["计时设置", "短休息", "short", "5"],
    ["计时设置", "长休息", "long", "15"],
  ]);
}
console.log("PASS 四种 Web 类型静态解析关联标签、内嵌标签、读屏标签和 useState 初值");

function newProject(name, prompt) {
  return { id: name, slug: name, name, prompt, status: "draft", spec: null, createdAt: Date.now(), updatedAt: Date.now() };
}
function save(project, prompt, content, { restore, bind, principal = owner } = {}) {
  const now = Date.now();
  const run = { id: store.uid("run_"), projectId: project.id, prompt, status: "queued", phase: "queued",
    baseVersionId: project.draftVersionId, mode: restore ? "restore" : project.draftVersionId ? "iterate" : "create",
    credits: 0, startedAt: now, heartbeatAt: now };
  store.beginRun(run, project.draftVersionId ? undefined : { owner: principal, project, bind });
  const stages = restore ? ["verifying"] : ["planning", "scaffolding", "implementing", "verifying"];
  for (const stage of stages) store.progress(run.id, stage, stage);
  const files = content.web ? { "src/App.tsx": content.web.tsx, "src/styles.css": content.web.css } : { "src/main.tsx": "1" };
  store.commitVersion(run, prompt, content, files,
    { hash: store.digest(JSON.stringify(files)), web: !!content.web, js: "void 0", css: "", ms: 1 }, restore);
  return store.ownedProject(principal, project.id);
}

const draft = { brief: { kind: "tool", title: "计时", goal: "交替工作和休息", audience: "学生", features: ["自定义时长"],
  design: "安静", constraints: ["不要提示音"], assumptions: [], outOfScope: ["登录"], acceptanceCriteria: ["计时可暂停"],
  openQuestions: [] }, source: "llm", ready: false, reply: "确定时长", buildPrompt: "",
  questions: [{ id: "time", question: "专注多久？", options: ["25分钟", "50分钟"] }] };
const begin = (action, prompt, prior) => design.beginTurn({ owner, action, prompt, requestId: store.uid("request_"),
  sessionId: prior?.id, expectedRevision: prior?.revision }).turn;
const old = design.saveTurn(begin("create", "废弃目标", undefined), draft);
const switched = design.saveTurn(begin("messages", "计时器，不需要登录", old), { ...draft, resetContext: true });
const frozen = design.saveTurn(begin("messages", "1", switched), { ...draft, ready: true,
  buildPrompt: "private-instruction", questions: [] });
const handoff = begin("confirm", undefined, frozen);
const one = save(newProject("one", "项目公开摘要"), "开始", spec, {
  bind: (db, p, r) => design.bindProject(db, handoff, p, r),
});
const two = save(newProject("two", "另一项目"), "开始", spec, { principal: "other-owner" });
assert.equal(conversation(two, store.listRuns(two.id)).at(-1).text, "草稿已就绪。");
const note = (project, prompt, text, extra) => store.saveExchange(project.id, { id: store.uid("qa_"),
  kind: "answer", prompt, text, baseVersionId: project.draftVersionId, ts: Date.now(), ...extra });
note(two, first, "不相关的跨项目记录");
note(one, first, "三种时间设置。secret=do-not-send");
note(one, "上个问题", "当前草稿中没有找到能核实这项结论的代码。");
note(one, first, "部分未核实", { memoryEligible: false });
const memory = projectContext(one, edit);
assert.equal(memory.originalRequest, "计时器，不需要登录");
assert.equal(memory.plan.goal, "交替工作和休息");
assert.equal(memory.plan.decisions[0].answer, "25分钟");
assert.deepEqual(memory.lastQuestionControls, ["专注时长（分钟）", "短休息", "长休息"]);
assert.equal(memory.recent.length, 1);
assert.doesNotMatch(JSON.stringify(memory), /另一项目|跨项目|hidden-value|do-not-send|未核实|没有找到|private-instruction|废弃目标|50分钟/);
assert.throws(() => projectContext({ ...one, slug: two.slug }, first), store.StaleReview);
assert.equal(projectContext(two, first).plan, null);
console.log("PASS Plan 冻结、目标切换、选择映射、作者绑定、历史失败过滤与控件指代");

const v2 = save(one, "新增提示音", spec);
assert.throws(() => projectContext(one, edit), store.StaleReview);
const next = projectContext(v2, edit);
assert.equal(next.recent[0].version, 1);
assert.deepEqual(next.changes, [{ version: 2, request: "新增提示音" }]);
assert.ok(!next.constraints.includes("不要提示音"));
assert.deepEqual(questionContext(v2, edit).context.memory, next);
for (const prompt of [edit, "只改样式，按钮加粗"]) {
  const input = webPrompt({ kind: "tool", previous: web, prompt, memory: next });
  assert.deepEqual(JSON.parse(input.user).memory, next);
  assert.match(input.system, /只读项目资料/);
}
note(v2, "问第二版", "废弃版本的答复");
const v3 = save(v2, "恢复草稿", spec, { restore: one.draftVersionId });
assert.ok(diagnosticContext(v3, { versionId: v2.draftVersionId }).caution);
const pending = store.saveReview(one.id, { baseVersionId: v3.draftVersionId, prompt: "尚未采纳",
  spec, changes: [], unchanged: [] });
const before = JSON.stringify([store.listVersions(one.id), store.listRuns(one.id), store.listExchanges(one.id)]);
const active = projectContext(v3, edit);
assert.equal(active.version, 3);
assert.deepEqual(active.changes, []);
assert.ok(active.constraints.includes("不要提示音"));
assert.doesNotMatch(JSON.stringify(active), /尚未采纳|新增提示音|废弃版本/);
assert.equal(store.pendingReview(one.id).id, pending.id);
assert.equal(before, JSON.stringify([store.listVersions(one.id), store.listRuns(one.id), store.listExchanges(one.id)]));
console.log("PASS 跨版本答疑转开发、普通及样式编辑请求、约束更新、恢复分支、历史诊断和待确认隔离");

const data = save(newProject("data", "管理书籍"), "管理书籍", { ...base, collections: [
  { name: "books", label: "图书", fields: [{ name: "title", label: "书名", type: "text", required: true }] },
  { name: "people", label: "读者", fields: [{ name: "nick", label: "昵称", type: "text" }] },
] });
assert.equal(projectContext(data, "字段").components[0].binding, "books.title");
assert.match(decide(data, "图书有哪些字段？").exchange.text, /书名/);
assert.doesNotMatch(decide(data, "它有哪些必填字段？").exchange.text, /昵称/);
assert.match(decide(data, "请解释当前草稿 V1 的「图书」模块中的「书名」的作用、触发条件和关联逻辑。").exchange.text, /文本字段，保存时必须填写/);
assert.match(decide(data, "最初的需求是什么？").exchange.text, /管理书籍/);
for (let i = 0; i < 9; i++) note(data, "新问题" + i, "答复");
const retrieved = projectContext(data, "图书");
assert.equal(retrieved.recent.length, 4);
assert.ok(retrieved.recent.some(r => r.question.includes("图书")));
assert.equal(retrieved.recent.at(-1).question, "新问题8");
const sql = new DatabaseSync(join(process.env.ATOMS_DATA_DIR, "platform.sqlite"));
sql.prepare("UPDATE design_sessions SET owner=? WHERE pid=?").run("other-owner", one.id);
assert.equal(projectContext(v3, edit).plan, null);
sql.close();
console.log("PASS 数据项目字段指代、早期相关问答召回、最近轮次保留和错误绑定拒绝");
