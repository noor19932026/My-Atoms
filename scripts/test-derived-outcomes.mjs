import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { isolated, seed } from "./test-p04-fixtures.mjs";

const live = process.argv.includes("--live");
process.env.ATOMS_LLM_DISABLED = live ? "0" : "1";
const env = await isolated();
const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
  return next(name, ctx);
} });
const { productAgent, groundedTask, baselineOf } = await import("../src/lib/agents/team.ts");
hook.deregister();
const { verifyOutcomes } = env.planner;
const sample = { prompt:"这个列表不对", kind:"site", baseline:"existing items" };
const decision = { scope:"project", items:[{type:"goal",quote:sample.prompt}],
  outcomes:[{result:"显示已有记录",basis:"existing items",interact:true}] };
const task = groundedTask(sample, decision);
assert.deepEqual(task.goals, [sample.prompt]);
assert.deepEqual(task.preserve, []);
assert.ok(!JSON.stringify(task).includes("existing items"));
assert.throws(() => groundedTask({...sample,baseline:"empty"}, decision));
const { bindOutcomes } = env.planner;
assert.equal(bindOutcomes({covers:[]},task).covers, undefined);
const { covers } = bindOutcomes({covers:["items"]},task);
const check = {id:"items",assert:"count",target:"@row",required:true,after:1,expected:"3"};
const plan = {steps:[{action:"click",target:"查看"}],checks:[check]};
verifyOutcomes(plan,task,covers);
for (const bad of [{required:false},{assert:"noError"},{id:"unrelated"},{after:0}])
  assert.throws(()=>verifyOutcomes({...plan,checks:[{...check,...bad}]},task,covers));
console.log("PASS 推导依据、原话隔离、保留项实测与操作前置条件");
let calls = 0;
const send = globalThis.fetch;
if (live) globalThis.fetch = (...args) => { calls++; return send(...args); };
try {
  for (const kind of ["site","tool","general","data","game"]) {
    const {spec,prompt} = await seed(env,kind);
    const baseline = baselineOf(spec);
    assert.ok(baseline.length);
    if (live) {
      const result = await productAgent({kind,prompt,baseline});
      assert.ok(result.goals.length && Array.isArray(result.outcomes));
      console.log(kind, result.outcomes.map(o=>o.result));
    }
  }
} finally { console.log("LLM requests", calls); }
