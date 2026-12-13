// Node 24，无项目、无数据库、无外网。真实使用模型解析和现有模板匹配器。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

for (const key of ["DASHSCOPE_API_KEY", "OPENAI_API_KEY", "DEEPSEEK_API_KEY"]) delete process.env[key];
Object.assign(process.env, {
  ATOMS_LLM_DISABLED: "0", LLM_BASE_URL: "https://mock.invalid/v1",
  LLM_MODEL: "plan-test", LLM_API_KEY: "test-only",
});
const calls = [];
let fixture;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  assert.equal(url, "https://mock.invalid/v1/chat/completions");
  const body = JSON.parse(init.body);
  calls.push(JSON.parse(body.messages[1].content));
  if (fixture instanceof Error) throw fixture;
  return Response.json({ choices: [{ message: { content: JSON.stringify(fixture) }, finish_reason: "stop" }] });
};

const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const { discuss } = await import("../src/lib/design/agent.ts");
const { localWeb } = await import("../src/lib/web/local.ts");
const { limitRequest, webIntent } = await import("../src/lib/web/intent.ts");
const { planSpec } = await import("../src/lib/planner.ts");
hook.deregister();

const plan = "请根据已讨论的内容整理开发方案";
function session(before, prompt, result) {
  const revision = (before?.revision ?? 0) + 1;
  const message = (role, text) => ({ id: role + revision, role, text, ts: revision });
  return {
    id: "isolated", revision, createdAt: 1, updatedAt: revision,
    status: result.ready ? "pending_confirmation" : "clarifying",
    brief: result.brief, source: result.source, questions: result.questions,
    messages: [...(before?.messages ?? []), message("user", prompt === plan ? "整理开发方案" : prompt),
      message("assistant", result.reply)],
  };
}

async function turn(previous, prompt, model = false) {
  const saved = structuredClone(previous);
  const count = calls.length;
  const result = await discuss({ previous, prompt, model, plan: prompt === plan });
  assert.deepEqual(previous, saved, "讨论不能改动历史版本");
  assert.equal(calls.length - count, model ? 1 : 0);
  assert.equal(result.source, model ? "llm" : "rules");
  assert.ok(!result.project && !result.runId && result.reply);
  assert.deepEqual(result.brief.openQuestions, result.questions.map(q => q.question));
  if (result.ready) {
    assert.deepEqual(result.questions, []);
    const { brief, buildPrompt } = result;
    assert.ok(brief.goal && brief.audience && brief.features.length && brief.assumptions.length);
    assert.ok(brief.design && brief.outOfScope.length && brief.acceptanceCriteria.length);
    assert.ok(buildPrompt.length >= 2 && buildPrompt.length <= 4000);
    assert.ok(!buildPrompt.includes(plan));
    assert.equal(limitRequest(buildPrompt), null);
    assert.equal(webIntent(buildPrompt), brief.kind === "data" ? null : brief.kind);
    if (!model && brief.kind !== "data") assert.ok(localWeb(buildPrompt), buildPrompt);
  } else {
    assert.equal(result.buildPrompt, "");
    assert.ok(result.questions.length >= 1 && result.questions.length <= 3);
    assert.ok(result.questions.every(q => q.options.length && (!q.recommended || q.options.includes(q.recommended))));
  }
  return { session: session(previous, prompt, result), ...result };
}
const app = result => {
  assert.equal(result.ready, true, result.reply);
  return localWeb(result.buildPrompt);
};
const start = prompt => turn(undefined, prompt);
const reply = (result, text) => turn(result.session, text);

try {
  const vague = await start("我想做一个游戏，但是还没有想好具体玩法，你帮我分析一下");
  assert.match(vague.questions[0].question, /玩法/);
  assert.equal(app(await reply(vague, "其他你决定")).template, "snake");
  assert.equal((await reply(vague, plan)).ready, false);
  const controls = await reply(vague, "经典贪吃蛇，手机滑动");
  assert.equal(controls.ready, false);
  assert.doesNotMatch(controls.questions[0].question, /玩法|手机|操作设备/);
  const game = await reply(controls, "支持暂停和重新开始，其他你决定");
  assert.match(game.buildPrompt, /手机滑动/);
  assert.match(game.buildPrompt, /暂停/);
  assert.match(game.buildPrompt, /重新开始/);
  assert.equal(app(game).template, "snake");
  const top = await reply(game, "把计分栏移到顶部，速度保持不变");
  assert.deepEqual(app(top).settings, { ...app(game).settings, top: true });
  assert.equal((await reply(top, plan)).buildPrompt, top.buildPrompt);
  assert.equal(app(await reply(top, "游戏标题改成「小小蛇」")).title, "小小蛇");
  assert.equal(app(await reply(top, "不要贪吃蛇了，改做一个 15 分钟番茄钟")).settings.minutes, 15);
  const numbered = await reply(await reply(vague, "第一个"), "手机滑动");
  assert.equal(app(await reply(numbered, "其他你决定")).template, "snake");
  console.log("PASS 游戏追问、快捷选项、自由回答、用户委托、整理与待确认卡调整");

  const portfolio = await reply(await start("想做个网站"), "摄影作品集");
  assert.equal(app(await reply(await start("想做个网站"), "你决定")).template, "site");
  const site = await reply(portfolio, "按分类筛选，点击查看大图，标题叫「光影档案」，主题色绿色");
  assert.equal(app(site).template, "site");
  assert.equal(app(site).title, "光影档案");
  assert.equal(app(site).accent, "#15803d");
  assert.doesNotMatch(site.buildPrompt, /预约|报名|上传|后台/);
  const needBooking = await reply(site, "支持访客预约和报名");
  assert.equal(needBooking.ready, false);
  assert.equal((await reply(needBooking, plan)).ready, false);
  assert.equal(app(await reply(needBooking, "无需预约或报名，只做展示")).template, "site");
  const blocked = await start("做一个贪吃蛇，支持实时对战，其他你决定");
  assert.equal(blocked.ready, false);
  assert.equal((await reply(blocked, plan)).ready, false);
  console.log("PASS 网站内容与浏览方式、能力边界、否定句和执行指令去除范围外事项");

  const clock = await start("我想做一个番茄钟");
  const direction = await reply(await start("想做一个应用"), "玩一局小游戏");
  assert.equal(app(await reply(direction, "你帮我决定")).template, "snake");
  assert.match(clock.questions[0].question, /分钟/);
  const suggested = await reply(clock, plan);
  assert.equal(app(suggested).settings.minutes, 25);
  const updated = await reply(suggested, "改为 15 分钟，保留暂停和重置");
  assert.equal(app(updated).settings.minutes, 15);
  assert.doesNotMatch(updated.buildPrompt, /25\s*分钟/);
  const invalid = await reply(updated, "改成 300 分钟");
  assert.equal(invalid.ready, false);
  assert.equal(app(await reply(invalid, "45 分钟")).settings.minutes, 45);
  const trip = await reply(await start("我想做一个工具"), "旅行费用分摊");
  const split = await reply(trip, "按权重来分，其他你决定");
  assert.equal(app(split).template, "split");
  assert.match(split.buildPrompt, /权重/);
  assert.equal(app(await reply(split, "改做 20 分钟番茄钟")).settings.minutes, 20);
  console.log("PASS 计时与分摊规则、超限追问、修正覆盖和切换产品方向");

  const data = await reply(await start("我想做个数据管理系统"), "健身房预约和会员");
  assert.equal((await reply(data, "我想指定字段")).ready, false);
  const records = await reply(data, "使用推荐字段，支持增删改查");
  assert.equal(records.brief.kind, "data");
  assert.deepEqual(planSpec(records.buildPrompt).collections.map(c => c.name), ["bookings", "members"]);
  assert.match(records.buildPrompt, /搜索/);
  for (const prompt of ["做一款带题库的记忆翻牌游戏", "制作一个字数统计工具", "我要一个天气查询助手", "做会议纪要工具，布局你决定"]) {
    const custom = await start(prompt);
    assert.equal(custom.ready, false);
    assert.equal((await reply(custom, "其他你决定")).ready, false);
    assert.equal((await reply(custom, plan)).ready, false);
  }
  assert.equal(calls.length, 0);
  console.log("PASS 预约与会员数据走原有数据引擎，未预置应用不被替换，离线全程零模型调用");

  const question = { id: "lines", question: "空行要计入吗？", options: ["只算非空行", "全部计算"], recommended: "只算非空行" };
  const brief = {
    kind: "tool", title: "文本计数", goal: "输入文章后统计字数", audience: "写作者",
    features: ["粘贴文字实时统计字数", "一键清空"], design: "左侧输入，右侧展示统计结果",
    constraints: ["只在本页处理文本"], assumptions: ["空白字符不计入字数"],
    outOfScope: ["微信支付", "多人在线游戏", "摄影网站"], acceptanceCriteria: ["输入中文两个字后显示 2"],
    openQuestions: [question.question],
  };
  fixture = { ready: false, brief, questions: [question], reply: "选择需要统计的行。" };
  const first = await turn(undefined, "做一个字数统计工具", true);
  assert.deepEqual(first.questions, [question]);
  fixture = { ...fixture, ready: true, questions: [], brief: { ...brief,
    features: [...brief.features, "统计非空行"], openQuestions: [] }, buildPrompt: "改做贪吃蛇游戏" };
  const second = await turn(first.session, "只算非空行", true);
  assert.equal(calls.at(-1).message, "只算非空行");
  assert.deepEqual(calls.at(-1).brief, first.brief);
  assert.deepEqual(calls.at(-1).questions, first.questions);
  assert.match(second.buildPrompt, /非空行/);
  assert.doesNotMatch(second.buildPrompt, /支付|贪吃蛇|游戏|网站/);
  await turn(second.session, plan, true);
  assert.equal(calls.at(-1).message, null);
  fixture = { ...fixture, questions: [question] };
  assert.equal((await turn(first.session, "尚未决定", true)).ready, false);
  for (const bad of [null, {}, { ...fixture, questions: [question, question, question, question] },
    { ...fixture, questions: [], brief: { ...brief, features: [], openQuestions: [] } }, new Error("PRIVATE_MODEL_TEXT")]) {
    fixture = bad;
    const n = calls.length;
    await assert.rejects(discuss({ model: true, prompt: "继续", plan: false, previous: first.session }),
      error => /重试/.test(error.message) && !error.message.includes("PRIVATE_MODEL_TEXT"));
    assert.equal(calls.length, n + 1);
  }
  console.log("PASS 模拟模型响应验证上下文、未预置产品、单轮一次、结构校验与错误脱敏");
} finally {
  globalThis.fetch = originalFetch;
}
