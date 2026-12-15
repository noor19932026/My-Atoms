import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { isolated, seed } from "./test-p04-fixtures.mjs";
const live = process.argv.includes("--live");
if(!live) process.env.ATOMS_LLM_DISABLED="1";
const env=await isolated();
const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes("/src/lib/")&&name.startsWith(".")&&!name.endsWith(".ts")) name+=".ts";
  return next(name,ctx);
}});
const [team,model] = await Promise.all([import("../src/lib/agents/team.ts"),import("../src/lib/web/model.ts")]);
hooks.deregister();
const assignment = {prompt:"入口颜色改成蓝色，文字内容保留",kind:"site"};
const agreement = team.groundedTask(assignment,{scope:"project",items:[
  {quote:"改成蓝色",type:"goal",outcome:"入口显示蓝色"},
  {quote:"文字内容保留",type:"preserve",outcome:"不改文案"},
  {quote:"增加登录功能",type:"goal",outcome:"登录"},
]});
assert.deepEqual(agreement.goals,["改成蓝色"]);
assert.deepEqual(agreement.preserve,["文字内容保留"]);
assert.ok(!JSON.stringify(agreement).includes("入口显示蓝色"),"不采纳模型对用户原话的额外扩写");
for(const scope of ["decision","external"])
  assert.throws(()=>team.groundedTask(assignment,{scope,items:[]}),team.ScopeError);
const before = {title:"题目",kind:"site",tsx:"export default function App(){return <p>标题</p>}",css:"p{color:red}main{color:gray}",accent:"#ffffff"};
const literal = {file:"css",find:"color:red",replace:"color:blue"};
const line = {file:"css",startLine:1,endLine:1,lines:["p{color:blue}main{color:gray}"]};
const edit = (edits,byLine)=>model.applyLocatedEdits({summary:"改为蓝色",edits},before,byLine);
assert.equal(edit([literal],true).css,edit([line],false).css);
assert.throws(()=>edit([line,literal],true));
assert.throws(()=>edit([{...literal,...line}],false));
assert.throws(()=>edit([literal,literal],false));
for(const pair of [
  [["visible"],["count","0"]],
  [["persisted","内容"],["absent","内容"]],
  [["changed"],["stable"]],
]){
  assert.throws(()=>env.planner.validatePlan({goal:"验证记录",viewport:"desktop",
    steps:[{action:"observe",target:"@row",as:"prior"},{action:"wait",ms:500}],
    checks:pair.map(([check,expected],i)=>({id:"c"+i,target:"@row",title:"同一条",assert:check,
      required:true,role:"goal",after:2,...(expected&&{expected}),...(["changed","stable"].includes(check)&&{from:"prior"})}))}),
    /数量与显示|同时存在|保持不变/);
}
console.log("PASS 产品任务过滤未引用要求、外部目标拦截、两种补丁兼容、拒绝互斥断言");
if(live){
  for(const stage of ["PLAN","DEVELOPMENT","ACCEPTANCE","DIAGNOSIS"]) assert.equal(env.llm.llmModel(stage),"qwen-plus");
  const app=await seed(env,"site");
  const original=globalThis.fetch;
  const stages=[];
  globalThis.fetch=async(url,opts)=>{
    const body=JSON.parse(opts.body);
    assert.equal(body.model,"qwen-plus");
    assert.ok(stages.length<10);
    const payload=JSON.parse(body.messages[1].content);
    stages.push(payload.currentApp?.tsx && payload.request ? "developer" :
      payload.source && payload.preview ? "review" : payload.kind && payload.prompt ? "product" : "other");
    return original(url,opts);
  };
  try{
    const prep=env.store.beginWebPreparation(app.scope.pid,app.saved.draftVersionId);
    try{
      env.store.reserveRequest(app.scope.owner,true,prep);
      const answer=await env.orchestrator.propose(app.saved,"将参观指南标题改为游园须知，保留开放时间按钮",app.scope.owner,prep);
      const offer=answer.proposal;
      assert.ok(offer?.verification && offer.verification.outcome!=="failed");
      const candidate=env.store.proposalEntry(app.scope.pid,offer.id).candidate;
      assert.match(candidate.spec.web.tsx,/游园须知/);
      assert.match(candidate.spec.web.tsx,/开放时间/);
      assert.ok(stages.includes("product") && stages.includes("developer") && stages.includes("review"),stages);
      assert.equal(env.store.listVersions(app.scope.pid).length,1);
      console.log("PASS 真实产品经理、代码、测试协作",stages,offer.verification.outcome);
    }finally{env.store.finishWebPreparation(prep);}
  }finally{globalThis.fetch=original;console.log("QWEN CALLS",stages.length);}
}
