import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import { isolated, seed } from "./test-p04-fixtures.mjs";
const env=await isolated();
const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name+=".ts";
  return next(name,ctx);
}});
const [qa,suites]=await Promise.all([import("../src/lib/qa/service.ts"),import("../src/lib/store.ts")]);
hooks.deregister();
const sample=await seed(env,"tool",["计数","点击加一",`export default function App(){
  const [n,set]=useState(0); return <main><button onClick={()=>set(n+1)}>加一</button><output>{n}</output></main>
}`,{css:"main{padding:12px}"}]);
const plan=env.planner.validatePlan({goal:"加一",viewport:"desktop",steps:[{action:"click",target:"加一"}],
  checks:[{id:"read",role:"goal",required:true,title:"读数",assert:"equals",target:"@output",expected:"1",after:1}]});
const {pid,owner}=sample.scope;
env.store.agentTransaction(db=>suites.saveSuite(db,pid,sample.saved.draftVersionId,sample.artifact,plan));
qa.afterCommit(pid,sample.run.id);
const {report:first}=qa.acceptance(owner,pid);
assert.ok(first);
qa.afterCommit(pid,sample.run.id);
let report;
for (let i=0;i<130;i++) {
  report=qa.acceptance(owner,pid)?.report;
  if (report?.finishedAt) break;
  await wait(500);
}
assert.equal(report.id,first.id);
assert.equal(report.status,"passed",JSON.stringify(report));
assert.equal(report.checks.filter(c=>c.id.startsWith("replay_") && c.status==="passed").length,2);
assert.equal(env.store.listVersions(pid).length,1);
assert.equal(qa.acceptance("other",pid),null);
console.log("PASS 同版只启动一次，Chromium 桌面点击、手机触控与读数复测通过，跨作者不可读");
