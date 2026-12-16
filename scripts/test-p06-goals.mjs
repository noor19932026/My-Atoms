import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { isolated, seed } from "./test-p04-fixtures.mjs";
const live = process.argv.includes("--live");
if (!live) process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const hooks = registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
  return next(name,ctx);
}});
const [{ iterationIntent }, { freezeGoals }, { workspaceHeader }, visual, { analyzeVisual }] = await Promise.all(
  ["agent-intent", "agents/goals", "agents/workspace", "agents/visual", "visual"].map(name=>import("../src/lib/"+name+".ts")));
hooks.deregister();
const source = { operation: "scale", width: 2, height: 2, quote: "宽高翻倍", fit: false };
const task = { goals: [source.quote], preserve: ["按钮不动"], presentation: true };
const selected = { selected: { kind: "element", label: "画布", target: "@ref:e12345678", size: { width: 216, height: 216 } },
  selection: { viewport: "desktop" } };
const intent = freezeGoals("宽高翻倍，按钮不动", task, selected, source, false);
assert.deepEqual(intent.layout, { viewport: "desktop", selected: "画布", baseline: "216x216", target: "@ref:e12345678",
  size: "432x432", fit: false, preserveSize: false });
assert.ok(intent.grounded);
assert.deepEqual(intent.preserve, task.preserve);
assert.throws(()=>freezeGoals("这次不改", task, selected, source, false));
assert.throws(()=>freezeGoals(source.quote, task, selected, { ...source, fit: true, fitQuote: "不允许滚动" }, false));
assert.throws(()=>freezeGoals(source.quote, task, selected, { ...source, width: 99 }, false));
assert.equal(freezeGoals(source.quote, task, selected, { ...source, operation: "keep" }, false).layout.size, "216x216");
assert.ok(!freezeGoals(source.quote, task, selected, source, false).grounded);
console.log("PASS 精确引文、版本选区与双轴换算、异常范围和禁止修改反例");
if(live){
  assert.equal(env.llm.llmStatus("TASK").model, "qwen-plus");
  const site=await seed(env,"site",["查看画布","调整画布",
    'export default function App(){return <canvas width="400" height="400"/>}',{css:"canvas{display:block;width:216px;height:216px}"}]);
  const page=await env.qa.capturePreview({...site,viewport:"desktop"});
  const element=page.elements.find(e=>e.tag==="canvas");
  assert.equal(element.width,216);
  const query={captureId:env.store.uid("shot_"),versionId:site.saved.draftVersionId,viewport:"desktop",ref:element.ref,prompt:"调整画布"};
  const report=await analyzeVisual(page,query);
  const ref=visual.issueVisualContext(site.scope,page,query,report,Date.now()+300000);
  const {owner,pid}=site.scope;
  const header=workspaceHeader(pid,owner);
  const cases=[
    "界面太小，设置成现在的两倍大小","这块宽和高都翻一番","放大至两倍，按钮都别改",
    "先不要把这里改成432×432px","设置成现在的两倍大小，页面无滚动条","设置成现在的两倍大小，整页不要出现滚动条",
  ];
  const original=globalThis.fetch;
  let count=0;
  globalThis.fetch=async(url,args)=>{
    const body=JSON.parse(args.body);
    assert.equal(body.model,"qwen-plus");
    assert.doesNotMatch(body.messages[1].content,/export default|data:image|建议 ·|<canvas/);
    count++;
    const reply = await original(url,args);
    if (process.argv.includes("--inspect")) {
      const obj = JSON.parse((await reply.clone().json()).choices[0].message.content);
      console.log(Object.keys(obj), obj.route, obj.measurement?.operation, obj.measurement?.width, obj.measurement?.height,
        obj.measurement?.fit, obj.task && Object.keys(obj.task), obj.measurement && Object.keys(obj.measurement));
    }
    return reply;
  };
  const failed=[];
  try{
    for(const [i,prompt] of cases.entries()){
      const id="B0"+(i+1);
      if(process.argv.some(s=>/^B0\d$/.test(s))&&!process.argv.includes(id)) continue;
      const result=await iterationIntent(owner,site.saved,prompt,undefined,
        {header,visual:visual.resolveVisualInput(site.scope,prompt,ref)}).catch(e=>{console.log(e.message);return null;});
      const goal=result?.task?.layout;
      const ok=result && (i===3 ? ["question","clarify","withdraw"].includes(result.route) :
        goal?.size==="432x432" && goal.fit===(i>=4) && (i!==2||result.task.preserve.some(t=>t.includes("按钮"))));
      console.log(ok ? "PASS" : "FAIL",id,result?.route,goal?.size,goal?.fit);
      if(!ok)failed.push(id);
    }
  }finally{globalThis.fetch=original;console.log("qwen-plus requests:",count);}
  assert.deepEqual(failed,[]);
}
