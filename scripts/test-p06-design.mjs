// S2 offline: input boundaries, permissions, leases and replay. The cards are storage fixtures only.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

Object.assign(process.env, {
  ATOMS_DATA_DIR: await mkdtemp(join(tmpdir(), "atoms-p06-design-")),
  ATOMS_LLM_DISABLED: "1", ATOMS_SHARED_DEMO: "0",
});
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
    name += existsSync(new URL(name + ".ts", ctx.parentURL)) ? ".ts" : "/index.ts";
  return next(name, ctx);
}});
const [design, core, { planningContext, discussionDecision }, { applyCommand }] = await Promise.all(
  ["design/store", "store", "design/agent", "design/service"].map(name => import("../src/lib/" + name + ".ts"))
);
hooks.deregister();

const owner = core.uid("author_");
const card = (title, ready = false, resetContext = false) => ({
  source: "llm", model: "storage-fixture", ready, resetContext,
  brief: { kind: "tool", title, goal: title + "的目标", audience: "访客",
    features: [title + "功能明细"], design: title + "界面明细", constraints: ["保留数字"],
    assumptions: ["默认中文"], outOfScope: ["不联网"], acceptanceCriteria: [title + "验收明细"],
    openQuestions: ready ? [] : ["需要什么颜色？"] },
  questions: ready ? [] : [{ id: "color", question: "需要什么颜色？", options: ["蓝色", "绿色"] }],
  reply: title + "回复", buildPrompt: ready ? title + "内部交接指令" : "",
});
const command = (session, action, prompt) => ({ owner, requestId: core.uid("req_"), action, prompt,
  ...(session && { sessionId: session.id, expectedRevision: session.revision }) });
const conflict = e => e instanceof design.DesignError && e.status === 409;
const intent = (turn, relation) => planningContext({ model: true, plan: false, prompt: turn.prompt, focus: turn.focus,
  readPlan: () => design.readDesignPlan(turn) }, discussionDecision.parse({ relation, kind: "tool" }));

const start = command(null, "create", "旧产品");
let saved = design.saveTurn(design.beginTurn(start).turn, card("旧产品"));
for (let i = 1; i <= 7; i++) {
  const message = "第" + i + "轮" + "较长的讨论".repeat(710);
  saved = design.saveTurn(design.beginTurn(command(saved, "messages", message)).turn, card("旧产品"));
}
const choice = design.beginTurn(command(saved, "messages", "蓝色")).turn;
assert.equal(choice.previous, undefined);
assert.equal(choice.history, undefined);
assert.equal(choice.focus.recent.length, 6);
assert.ok(choice.focus.recent.every(m => m.text.length <= 320));
assert.deepEqual(choice.focus.pending, ["需要什么颜色？"]);
assert.doesNotMatch(JSON.stringify(choice.focus), /[1-4]轮|功能明细|界面明细|验收明细|内部交接指令/);
assert.throws(() => planningContext({ focus: choice.focus, prompt: choice.prompt }), /缺少/);
assert.ok(!discussionDecision.safeParse({ relation: "continue", kind: "tool", confirm: true }).success);
const active = intent(choice, "continue");
assert.equal(active.brief.title, "旧产品");
assert.equal(active.history.length, 4);
assert.deepEqual(active.questions[0].options, ["蓝色", "绿色"]);
assert.equal(active.message, "蓝色");
saved = design.saveTurn(choice, card("旧产品", true));
console.log("PASS 首轮只读最近三轮短消息，不预载旧方案，精确选项也必须经过模型判断");

const replacement = command(saved, "messages", "换成另一个计算工具");
const turn = design.beginTurn(replacement).turn;
assert.equal(design.getSession(owner, saved.id).needsRevision, true);
const context = planningContext({ focus: turn.focus, prompt: turn.prompt, plan: false, model: true,
  readPlan: () => assert.fail("换题不能查旧方案") }, { relation: "replace", kind: "tool" });
assert.equal(context.replace, true);
assert.doesNotMatch(JSON.stringify(context), /旧产品|蓝色|明细|较长/);
const fresh = design.saveTurn(turn, card("新产品", true, true));
assert.ok(fresh.messages.some(m => m.text.includes("旧产品")));
assert.deepEqual((await applyCommand(replacement)).session, fresh);
const follow = design.beginTurn(command(fresh, "messages", "按刚才的继续，不要换题")).turn;
assert.doesNotMatch(JSON.stringify(follow.focus), /旧产品|蓝色|较长/);
assert.doesNotMatch(JSON.stringify(intent(follow, "continue")), /旧产品|蓝色|较长/);
assert.throws(() => design.readDesignPlan({ ...follow, owner: "other" }), conflict);
design.releaseTurn(follow);
assert.throws(() => design.readDesignPlan(follow), conflict);
assert.throws(() => design.beginTurn(command(fresh, "confirm")), conflict);
assert.throws(() => design.beginTurn(command(fresh, "plan")), conflict);
await assert.rejects(applyCommand(command(fresh, "messages", "继续")), { status: 503 });
assert.equal(design.getSession(owner, fresh.id).needsRevision, true);
assert.equal(core.listProjects(owner).length, 0);
console.log("PASS 换题隔离、历史仍可见、重放不重复理解，失败或待修订方案不可交接");

const key = "create_one", prompt = "直接开发一个计算工具";
const claim = design.beginCreation(owner, key, prompt).claim;
assert.throws(() => design.beginCreation(owner, key, prompt), e => conflict(e) && e.code === "in_progress");
assert.throws(() => design.beginCreation(owner, key, "换题"), conflict);
const discuss = design.beginCreation("other", key, prompt).claim;
design.finishCreation(discuss);
assert.deepEqual(design.beginCreation("other", key, prompt), { discussion: true });
const now = Date.now();
const project = { id: "p1", slug: "p1", name: "测试", prompt, spec: null, status: "draft", createdAt: now, updatedAt: now };
const run = { id: "r1", projectId: project.id, mode: "create", status: "queued", phase: "queued", prompt,
  credits: 0, startedAt: now, heartbeatAt: now };
const insert = bind => core.beginRun(run, { owner, project, bind });
const bind = sql => design.finishCreation(claim, { sql, pid: project.id, run: run.id });
assert.throws(() => insert(sql => { bind(sql); throw Error("撤销绑定"); }), /撤销绑定/);
assert.equal(core.listProjects(owner).length, 0);
assert.throws(() => design.beginCreation(owner, key, prompt), conflict);
insert(bind);
design.releaseCreation(claim, true);
assert.deepEqual(design.beginCreation(owner, key, prompt), {
  replay: { project: { id: project.id, slug: project.slug }, run: { id: run.id } },
});
assert.equal(core.listRuns(project.id).length, 1);
const interrupted = design.beginCreation(owner, "interrupted", prompt).claim;
design.releaseCreation(interrupted, true);
assert.throws(() => design.beginCreation(owner, "interrupted", prompt), e => conflict(e) && !e.code);
assert.equal(core.readTransaction(sql => sql.prepare("SELECT COUNT(*) n FROM requests WHERE model=1").get().n), 0);
console.log("PASS 首页请求键按作者隔离，重复提交、讨论交接和项目事务回滚无重复任务或模型预留");
