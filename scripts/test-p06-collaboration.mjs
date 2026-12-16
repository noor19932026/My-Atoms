import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { local } from "./p06-local.mjs";
import { isolated, seed } from "./test-p04-fixtures.mjs";

const live = process.argv.includes("--live");
if (!live) {
process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const hooks = registerHooks({resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, ctx);
}});
const [{ understand, revisedInstruction }, activity, workspace, partial, rebuild] = await Promise.all(
  ["collaboration", "activity", "workspace", "partial", "rebuild"].map(n => import("../src/lib/agents/" + n + ".ts")));
hooks.deregister();
const sample = await seed(env, "tool");
const { pid, owner } = sample.scope;
const head = workspace.workspaceHeader(pid,owner);
const base = head.base;
const prep = env.store.beginWebPreparation(pid,base);
activity.beginActivity(head,"origin",base,"调整工具标题",1,prep);
const parent = { requestId:"origin", revision:1 };
  await assert.rejects(understand(head, {parent}, {prompt:"再加一点"}, "supplement"));
  assert.equal(activity.readActivity(head).status,"running");
  await assert.rejects(understand(head, {parent:{...parent,revision:2}}, {prompt:"不要改了"}, "stale"));
  assert.equal(activity.readActivity(head).status,"running");
  console.log("PASS 关联消息判断失败时原任务继续，旧修订无权取消");
activity.cancelActivity(head,"origin",1);
const report = { passed:["已核实颜色"],failed:["计数未通过"],unverified:[],keep:["调色"],exclude:["计数"] };
const error = partial.attachPartial(new Error("closed"), { partial: report });
const saved = rebuild.saveProgress(head,"failed",error);
assert.deepEqual(saved.keep,[]);
assert.deepEqual(rebuild.progressFor(head,"failed"),saved);
assert.throws(()=>rebuild.rebuildRequest(head,saved.ref,"调色"));
assert.equal(rebuild.progressFor({...head,owner:"other"},"failed"),undefined);
console.log("PASS 报告可恢复，不可拆分或跨作者时拒绝重建");
}
if(live) await local(async ({author, sleep, meter})=>{
  const {api,fixture}=author();
  const site=await fixture("tool");
  const b=site.saved.draftVersionId;
  const prefix="projects/"+site.scope.pid;
  const requestId="edit1";
  const body={requestId,baseVersionId:b,prompt:"请把换算按钮改为橙色，其他功能不动。"};
  const post=data=>api(prefix+"/runs",data);
  const activity=async()=>(await api(prefix+"/activity")).activity;
  const first=post(body).then(r=>({ok:true,r}),e=>({ok:false,e}));
  let running;
  for(let i=0;i<300;i++){
    running=await activity();
    if(running?.status==="running")break;
    await sleep(100);
  }
  assert.equal(running?.status,"running");
  assert.equal(running.revision,1);
  const parent={requestId,revision:1};
  const query=await post({requestId:"query",baseVersionId:b,parent,prompt:"你现在正处理哪一项修改？只说进度，不要改变任务。"});
  assert.ok(query.exchange && query.exchange.kind==="answer");
  assert.equal((await activity()).requestId,requestId);
  const corrected=await post({requestId:"correct",baseVersionId:b,parent,
    prompt:"纠正刚才的要求，不要橙色，只把换算按钮改成深蓝色，保留原有功能。"});
  assert.ok(corrected.proposal);
  const original=await first;
  assert.equal(original.ok,false);
  assert.match(original.e.message,/409/);
  const latest=await activity();
  assert.equal(latest.requestId,"correct");
  assert.equal(latest.revision,2);
  assert.equal(latest.status,"completed");
  assert.ok(latest.prompt.includes("深蓝色"));
  const replay=await post(body).catch(e=>e);
  assert.match(replay.message,/409/);
  const count=meter.length;
  await api(prefix+"/activity",parent,409);
  assert.equal(meter.length,count);
  console.log("PASS 真实在途插问、更正、撤销原结果，只有最新候选可确认，迟到重放没有模型开销");
});
