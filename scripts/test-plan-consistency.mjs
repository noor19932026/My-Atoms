// Pure policy checks. Use test-plan-consistency-live.mjs separately for model and application checks.
import assert from "node:assert/strict";
import { capabilityProblem, consistencyIssue, decisions, repeated, singleChoiceText, taskKind, unnecessaryQuestion } from "../src/lib/design/consistency.ts";

const categories = { id: "tags", question: "图书有哪些分类？", options: ["人文、科学", "科幻、推理"] };
const color = { id: "palette", question: "主色调选什么？", options: ["蓝色", "红色"] };
const details = { id: "layout", question: "展示方式？", options: ["列表", "卡片"] };
assert.match(singleChoiceText("阅读状态需要哪些具体选项？（请选1至4个，后续可增删）"), /自填/);
assert.match(singleChoiceText("分类有哪些（可多选）？"), /自填/);
assert.equal(singleChoiceText("需要单选还是多选字段？"), "需要单选还是多选字段？");
const first = { message: "登记图书，支持增删改查，刷新后保留记录", questions: [] };
const reply = { message: "1. 图书有哪些分类？\n小说、历史\n2. 主色调选什么？\n蓝色\n其余未答的问题请你帮我决定。\n不要排行榜",
  questions: [categories, color, details] };
const facts = decisions([first, reply]);
assert.deepEqual(facts.map(f => f.status), ["explicit", "explicit", "explicit", "rejected", "delegated", "delegated"]);
assert.equal(facts.find(f => f.id === "layout").status, "delegated");
const game = decisions([first, reply, { message: "换一个完全不同的游戏，球跳过圆环。其余你决定。", questions: [categories] }]);
assert.ok(!JSON.stringify(game).includes("图书"));
assert.ok(unnecessaryQuestion([{ id: "speed", question: "难度随得分如何提升？", options: [] }], game));
assert.equal(unnecessaryQuestion([{ id: "limit", question: "无法联网，可否只保留单机？", options: [] }], game), "");
assert.ok(!JSON.stringify(facts).includes("红色"));
assert.ok(repeated([{ ...categories, id: "new", question: "分类具体如何划分？" }], facts));
assert.ok(!repeated([{ ...categories, id: "position", question: "分类筛选控件放在什么位置？" }], facts));
assert.equal(decisions([{ message: "第2个", questions: [categories] }])[0].answer, "科幻、推理");
assert.ok(repeated([color], decisions([{ message: "你帮我决定", questions: [color] }])));
assert.ok(!repeated([color], decisions([{ message: "1. 图书有哪些分类？\n小说、历史", questions: [categories, color] }])));
const changed = decisions([first, reply, { message: "主色改成绿色", questions: [] }]);
assert.equal(changed.find(f => f.answer === "蓝色").status, "superseded");
assert.match(consistencyIssue("data", "蓝色界面，补充历史分类", facts, true), /分类/);
assert.match(consistencyIssue("data", "蓝色，小说、历史，排行榜", facts, true), /排除/);
assert.equal(consistencyIssue("data", "蓝色，小说、历史，不要排行榜", facts, true), "");
assert.equal(consistencyIssue("data", "绿色，小说、历史", changed, true), "");
console.log("PASS 新建与修改共享回答解析，逐题选择、自填、委托、否定、替换及跨轮问题过滤");

for (const task of ["读书会工具，新增、查询、编辑和删除记录，刷新后保留", "计算器库存登记系统", "图书管理，增删改查",
  "活动报名记录，录入后下次打开仍可查到"]) assert.equal(taskKind(task), "data", task);
for (const task of ["单位换算，不需要保存记录", "账单分摊工具，输入金额和人数"]) assert.equal(taskKind(task), "tool", task);
assert.equal(taskKind("做一个单机游戏，不需要登记表"), undefined);
assert.match(consistencyIssue("tool", "计算总数", facts, true), /data/);
assert.match(capabilityProblem("tool", "刷新后依然保留历史"), /页面/);
assert.match(capabilityProblem("game", "存入 localStorage"), /页面/);
assert.match(capabilityProblem("data", "localStorage 持久化"), /平台服务端/);
assert.match(consistencyIssue("data", "蓝色，小说、历史", facts, true, {
  features: ["分类单选"], assumptions: ["小说、历史"],
}), /默认假设/);
assert.match(capabilityProblem("site", "不需要存储，但要下载图片"), /下载/);
assert.match(capabilityProblem("data", "自动计算余额"), /自动/);
assert.match(capabilityProblem("data", "支持跨模块自动联动"), /联动/);
assert.equal(capabilityProblem("data", "手工记录，刷新后保留，不自动计算余额，无需下载"), undefined);
assert.equal(capabilityProblem("general", "打开期间保留，刷新后不保留，不需要本地存储"), undefined);
console.log("PASS 记录管理与一次计算分流，拒绝无法兑现的持久化、下载与跨模块自动联动");
