import assert from "node:assert/strict";
import { isolated, seed } from "./test-p04-fixtures.mjs";
import { ruleCopy } from "../src/lib/web/change-intent.ts";

process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const { normalizeSuggestion, validatePlan, validPlan, planBudget } = env.planner;
const plan = { goal: "显示总数", viewport: "desktop", steps: [{ action: "click", target: "计算" }],
  checks: [{ id: "total", title: "合计", after: "1", role: "goal", assert: "contains",
    target: "@page", expected: 9, required: true }] };
assert.throws(() => validatePlan(plan));
const frozen = validatePlan(normalizeSuggestion(plan));
assert.ok(validPlan(frozen));
assert.equal(frozen.checks[0].expected, "9");
assert.equal(frozen.checks[1].assert, "noError");
const reset = { ...plan, steps: [{ action: "fill", target: "@input:1", value: "5" },
  { action: "click", target: "重置" }], checks: [{ ...plan.checks[0], target: "@input:1",
  assert: "equals", expected: "", after: 2 }] };
assert.ok(validPlan(validatePlan(reset)));
assert.throws(() => validatePlan({ ...reset, checks: [{ ...reset.checks[0], target: "@page" }] }));
for (const action of ["setValue('')", "setValue('5')"]) {
  const { artifact, spec } = await seed(env, "tool", ["输入框", "清空输入", `
    export default function App() {
      const [value,setValue]=useState("");
      return <main><input value={value} onChange={e=>setValue(e.target.value)}/>
        <button onClick={()=>${action}}>重置</button></main>
    }`]);
  const report = await env.qa.runChecks({ spec, artifact, plan: validatePlan(reset) });
  assert.equal(report[0].status, action === "setValue('')" ? "passed" : "failed");
}
assert.throws(() => validatePlan(normalizeSuggestion({ ...plan, steps: Array(13).fill(plan.steps[0]) })), /steps/);
for (const invalid of [{ after: 0 }, { after: "2" }, { expected: "" }, { required: false }]) {
  assert.throws(() => validatePlan(normalizeSuggestion({ ...plan, checks: [{ ...plan.checks[0], ...invalid }] })));
}
process.env.ATOMS_DEBUG_MAX_STEPS = "5";
process.env.ATOMS_DEBUG_MAX_CHECKS = "3";
assert.deepEqual(planBudget(), { maxSteps: 5, maxChecks: 2 });
const prompt = "请把每张纸印4页改为每张纸印6页，同步更新说明，保留重置";
assert.equal(ruleCopy("把4页改为6页，不要更新说明"), undefined);
assert.equal(ruleCopy("把4页改为6页，同步更新说明"), "6页");
const { checkEditCandidate } = await import("../src/lib/qa/service.ts");
const explanation = ruleCopy(prompt);
assert.equal(explanation, "6页");
for (const [body, status] of [['<input placeholder="6页"/>', "failed"], ["<p>每张印16页</p>", "failed"],
  ["<p hidden>每张印6页</p>", "failed"], ["<header><p>每张纸印 <strong>6</strong> 页</p></header>", "passed"]]) {
  const { artifact, spec } = await seed(env, "tool", ["数量", prompt,
    "export default function App(){return <main>用纸量" + body + "</main>}"]);
  const checks = await checkEditCandidate(artifact, spec.web, { mobile: false, explanation });
  assert.equal(checks?.find(c => c.id === "explanation")?.status, status);
}
console.log("PASS 验收预算、严格重放、规则说明可见性");
