// Offline contract checks. No provider calls, live database access or generated app execution.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-answer-evidence-"));
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const [store, { questionContext, isAppQuestion }, { assessAnswer, clean }] = await Promise.all([
  import("../src/lib/store.ts"), import("../src/lib/chat/answer.ts"), import("../src/lib/chat/evidence.ts"),
]);
hooks.deregister();

const first = "专注时长、短休息和长休息分别代表什么？";
const second = "计时设置 中的专注时长、短休息和长休息分别代表什么？";
const fields = [["专注时长", "workMinutes", "25"], ["短休息", "shortBreakMinutes", "5"], ["长休息", "longBreakMinutes", "15"]];
const hooksSource = fields.map(([, name, value]) =>
  `const [${name}, set${name[0].toUpperCase() + name.slice(1)}] = useState<number>(${value});`);
const inputs = fields.map(([label, name]) =>
  `<label htmlFor="${name}">${label}（分钟）</label><input type="number" id="${name}" value={${name}} />`);
const component = `function Form() {
  ${hooksSource.join("\n  ")}
  function next(completedCycles) {
    return completedCycles % 4 === 3
      ? 'longBreak'
      : 'shortBreak';
  }
  return <section><h3>计时设置</h3>${inputs.join("\n")}</section>;
}`;
const web = { kind: "tool", title: "timer", summary: "计时", accent: "#123456", tsx: component, css: "label { color: red; }" };
const spec = { appName: web.title, tagline: web.summary, accent: web.accent, collections: [], pages: [], web };
const files = { "src/App.tsx": component, "src/styles.css": web.css };
const now = Date.now();
const project = { id: "p", slug: "timer", name: "timer", prompt: "制作计时工具", status: "draft", spec: null, createdAt: now, updatedAt: now };
const run = { id: store.uid("run_"), projectId: project.id, prompt: project.prompt, status: "queued", phase: "queued",
  mode: "create", credits: 0, startedAt: now, heartbeatAt: now };
store.beginRun(run, { owner: "owner", project });
for (const stage of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(run.id, stage, stage);
store.commitVersion(run, "case", spec, files, { hash: store.digest(JSON.stringify(files)), web: true, js: "", css: "", ms: 0 });
const saved = store.ownedProject("owner", project.id);
const context = prompt => questionContext(saved, prompt).context;
const merged = hooksSource.map(s => s.replace("<number>", "")).join(" ... ");
assert.equal(component.includes(merged), false, "旧版连续原文检查无法匹配");
assert.ok(inputs.join("\n").length > 240);
for (const prompt of [first, second]) {
  assert.equal(isAppQuestion(prompt), true);
  const ctx = context(prompt);
  const claims = fields.map(([label, binding, initial]) => ({
    kind: "page", text: label + "初始值为" + initial + "分钟。",
    evidence: [{ source: "control", label, binding, initial, section: "计时设置" }],
  }));
  const result = assessAnswer({ claims }, ctx);
  assert.equal(result.stats.control, 3);
  assert.equal(result.memoryEligible, true);
  for (const item of claims) assert.ok(result.text.includes(item.text));
  const answer = "专注时长指工作时间，短休息与长休息指不同长度的休息。初始设置分别为25、5、15分钟。";
  const large = assessAnswer({ answer: "页面包含三个计时输入框。", evidence: inputs.join("\n") }, ctx);
  assert.equal(large.stats.exact, 1);
  assert.equal(large.memoryEligible, true);
  for (const evidence of [merged, merged.replaceAll(" ... ", "\n"), fields.map(([label]) => label), hooksSource, inputs.join("\n")]) {
    const old = assessAnswer({ answer, evidence }, ctx);
    if (evidence === inputs.join("\n")) assert.match(old.text, /专注时长.*25/);
    else assert.equal(old.text, answer);
  }
}
console.log("PASS 两种番茄钟问法，多字段、跨段证据、结构化控件、长引用及旧格式");

const defaults = context(second);
const refs = fields.map(([label]) => ({ source: "control", label }));
for (const [answer, evidence] of [
  ["专注时长、短休息和长休息的默认值分别为5、25、15分钟。", refs],
  ["短休息默认二十五分钟。", [refs[1]]],
  ["短休息默认25分钟。", [refs[0]]],
  ["短休息默认5分钟。", [{ ...refs[1], binding: "workMinutes" }]],
  ["短休息默认5分钟。", [{ ...refs[1], section: "另一处设置" }]],
  ["短休息默认5分钟。", [...Array(12).fill(refs[1]), "源文件不存在"]],
]) {
  const checked = assessAnswer({ answer, evidence }, defaults);
  assert.equal(checked.stats.accepted, 0, answer);
  assert.doesNotMatch(checked.text, /h3|另一处设置/);
  assert.equal(checked.memoryEligible, false);
}
const chinese = "专注时长初始为二十五分钟。";
assert.equal(assessAnswer({ answer: chinese, evidence: [refs[0]] }, context("专注时长初始为多少分钟？")).text, chinese);
const duration = "专注时长用于设置每次专注的持续时间，默认25分钟。";
const single = assessAnswer({ claims: [{ kind: "page", text: duration, evidence: [refs[0]] }] }, defaults);
assert.ok(single.text.includes(duration));
assert.equal(single.stats.fieldFacts, 2, "一次询问多个控件时，补足未被解释的已知字段");
console.log("PASS 中文数值、字段顺序、控件归属和证据条数校验");

for (const code of ["draft.length", "cart.total * rate", "pages[index]", "rows.filter(r => r.active)", "Math.round(amount)", "order?.customer?.name"]) {
  const data = { ...context(first), component: "function App(){ return <output>{" + code + "}</output> }" };
  const check = quote => assessAnswer({ claims:[{ kind:"behavior", text:"根据当前数据计算并输出结果。", evidence:[{source:"component",quote}] }] },data,"behavior");
  assert.equal(check(code).stats.accepted,1,code);
  assert.equal(check("other.value").stats.accepted,0);
  for (const component of ["// "+code, "const label="+JSON.stringify(code), "function App(){return <div>sample.value</div>}"])
    assert.equal(assessAnswer({claims:[{kind:"behavior",text:"会计算。",evidence:[code]}]}, {...data,component},"behavior").stats.accepted,0);
}
console.log("PASS 计算表达式、属性、下标、函数与可选链可引用，拒绝注释、静态文案和不存在的引用");

const behavior = "那它每四轮会自动进入长休息吗？";
const branch = 'return completedCycles%4===3?"longBreak":"shortBreak";';
const trigger = "每四轮进入长休息。";
const verified = assessAnswer({ claims: [{ kind: "behavior", text: trigger, evidence: [branch] }] }, context(behavior));
assert.equal(verified.text, trigger);
assert.equal(verified.stats.normalized, 1);
const misclassified = assessAnswer({ claims: [{ kind: "page", text: "是的。", evidence: [refs[2]] }] }, context(behavior));
assert.equal(misclassified.memoryEligible, false);
for (const evidence of [["长休息"], ["workMinutes"], ["completedCycles % 8 === 7"], ["label { color:red; }"], []]) {
  const unknown = assessAnswer({ answer: trigger, evidence }, context(behavior));
  assert.equal(unknown.memoryEligible, false);
  assert.ok(!unknown.text.includes(trigger));
}
const live = assessAnswer({ answer: "你当前还剩25分钟", evidence: [hooksSource[0]] }, context("现在还剩多少分钟？"));
assert.equal(live.memoryEligible, false);
assert.doesNotMatch(live.text, /25/);
const generic = assessAnswer({ claims: [{ kind: "concept", text: "专注时长是一次连续工作的时间。", evidence: [] }] }, context(first));
assert.match(generic.text, /一般含义.*连续工作/);
console.log("PASS 概念、静态初始值、条件行为和实时状态分开验证，标签与样式不能证明自动切换");

const partial = assessAnswer({ claims: [
  { kind: "page", text: "短休息的初始设置为5分钟。", evidence: [{ label: "短休息", initial: "5" }] },
  { kind: "behavior", text: "能自动同步到云端。", evidence: ["shortBreakMinutes"] },
  { kind: "page", text: "长休息默认999分钟。", evidence: [{ label: "长休息", initial: "999" }] },
] }, context(second));
assert.match(partial.text, /短休息的初始设置/);
assert.equal(partial.text.match(/短休息/g)?.length, 1);
assert.doesNotMatch(partial.text, /999|云端/);
assert.equal(partial.memoryEligible, false);
assert.equal(partial.stats.accepted, 1);
assert.doesNotMatch(JSON.stringify(partial.stats), /999|云端|短休息|Minutes/);
const unsupported = assessAnswer({ answer: "绑定了未知事件", evidence: ["unknownFunction"] }, context(first));
assert.doesNotMatch(unsupported.text, /未知事件/);
for (const [label,, initial] of fields) {
  assert.ok(unsupported.text.includes(label) && unsupported.text.includes(initial));
}
assert.doesNotMatch(clean("token=private-value\ntest@example.org\nhttps://example.org/secret"), /private-value|example.org/);
assert.throws(() => assessAnswer({ claims: [] }, context(first)));
console.log("PASS 逐项保留已核实内容，索引补全，未知与冲突结论不进入记忆，诊断不含原文");

const oldFallback = "当前草稿中没有找到能核实这项结论的代码。请在预览中复测，或补充具体操作步骤。";
for (const [text, eligible] of [["有依据的答复", true], [partial.text, false], [oldFallback, undefined]]) {
  const { guard } = questionContext(saved, first);
  store.saveAppAnswer(saved.id, { id: store.uid("qa_"), prompt: first, text, kind: "answer",
    memoryEligible: eligible, ts: Date.now(), baseVersionId: saved.draftVersionId }, guard);
}
const follow = context(second);
assert.deepEqual(follow.previous.map(x => x.answer), ["有依据的答复"]);
assert.deepEqual(follow.memory.recent.map(x => x.answer), ["有依据的答复"]);
assert.equal(store.listExchanges(saved.id).length, 3);
assert.equal(store.listVersions(saved.id).length, 1);
console.log("PASS 旧版兜底和未核实答复留在会话，previous 与 memory.recent 均排除");

const decorated = context(second);
decorated.memory.components = decorated.memory.components.map(c => c.section ? { ...c, section: "⏱️ 计时设置" } : c);
const definitions = ["每次专注的持续时间", "工作后短暂放松的时间", "较长的休整时间"];
const formatted = fields.map(([label, binding, value], i) => {
  const info = { label: label + " (min)", binding: "value={" + binding + "}", initial: value + " 分钟", section: "计时设置" };
  return { kind: "page", text: label + "代表" + definitions[i] + "，初始设置为" + value + "分钟。",
    evidence: [i === 0 ? { source: "memory.components", ...info } : { source: "control", control: info }] };
});
const verifiedFields = assessAnswer({ claims: formatted }, decorated);
assert.equal(verifiedFields.stats.control, 3);
assert.equal(verifiedFields.memoryEligible, true);
for (const conflict of [{ initial: "99分钟" }, { initial: "25秒" }, { label: "专注时长（秒）" },
  { section: "其他设置" }, { binding: "{wrongMinutes}" }]) {
  const one = { ...formatted[0], evidence: [{ ...formatted[0].evidence[0], ...conflict }] };
  assert.equal(assessAnswer({ claims: [one] }, decorated).stats.accepted, 0);
}
console.log("PASS 图标、单位、绑定和嵌套控件引用的格式兼容，仍拒绝数值、单位及定位冲突");

const missed = { claims: formatted.map(c => ({ ...c, text: "无法匹配的错误说明999分钟", evidence: ["不存在的引用"] })) };
const saveMeaning = (baseVersionId, memoryEligible) => store.saveExchange(saved.id, { id: store.uid("qa_"),
  kind: "answer", prompt: first, text: verifiedFields.text, ts: Date.now(), baseVersionId, memoryEligible });
saveMeaning("other-version", true);
saveMeaning(saved.draftVersionId, undefined);
saveMeaning(saved.draftVersionId, false);
assert.equal(assessAnswer(missed, context(second)).stats.reused, false);
saveMeaning(saved.draftVersionId, true);
const sameVersion = context(second);
const recovered = assessAnswer(missed, sameVersion);
assert.equal(recovered.stats.reused, true);
assert.equal(recovered.memoryEligible, false);
assert.equal(recovered.stats.accepted, 0);
assert.match(recovered.text, /引用当前版本中已核实/);
assert.ok(recovered.text.includes(verifiedFields.text));
assert.doesNotMatch(recovered.text, /999|错误说明/);
for (const question of ["其他设置中的" + first, "专注时长和短休息分别代表什么？", first + "会自动切换吗？",
  "专注时长、短休息和长休息分别是多少？", "专注时长、短休息和长休息对新手分别代表什么？", behavior]) {
  assert.equal(assessAnswer(missed, { ...sameVersion, question }).stats.reused, false, question);
}
assert.equal(assessAnswer({ claims: [formatted[0], missed.claims[1]] }, sameVersion).stats.reused, false);
console.log("PASS 全部结论失配时仅引用同版、同字段的已核实解释，不复用旧版、其他问题或部分回答");

const past = context("最初计划中决定了什么？");
past.memory.plan = { goal: "定义计时目标", features: ["保留计时设置"], acceptanceCriteria: ["手动点击后暂停"],
  decisions: [{ answer: "选择深色外观", status: "explicit" }, { answer: "不需要消息推送", status: "rejected" }] };
for (const quote of ["定义计时目标", "保留计时设置", "手动点击后暂停", "选择深色外观", "不需要消息推送"]) {
  const payload = { claims: [{ kind: "history", text: quote, evidence: [{ source: "history", quote }] }] };
  assert.ok(assessAnswer(payload, past).text.includes(quote));
  assert.equal(assessAnswer(payload, { ...past, question: behavior }).memoryEligible, false);
}
for (const quote of ["未选的方案", "workMinutes", "此前的模型推测"]) {
  const check = assessAnswer({ claims: [{ kind: "history", text: quote, evidence: [{ source: "history", quote }] }] }, past);
  assert.equal(check.memoryEligible, false);
  assert.ok(!check.text.includes(quote));
}
const misleading = assessAnswer({ claims: [{ kind: "history", text: "当前已支持深色外观。",
  evidence: [{ source: "history", quote: "选择深色外观" }] }] }, past);
assert.equal(misleading.memoryEligible, false);
const reversed = assessAnswer({ claims: [{ kind: "history", text: "用户选择了消息推送。",
  evidence: [{ source: "history", quote: "消息推送" }] }] }, past);
assert.equal(reversed.memoryEligible, false);
console.log("PASS Plan 目标、功能、验收标准和决定可用于历史问答，不能证明当前行为");
