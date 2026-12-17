// Disposable production server on loopback. Only --live can contact the explicitly configured test model.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { local } from "./p06-local.mjs";
const key=randomBytes(36).toString("hex");
const fixed=randomBytes(20).toString("hex");

await local(async({base,author,live,meter,env})=>{
  const a=author();
  const {saved}=await a.fixture("tool");
  const call=async (path,body,cookie="",status=200)=>{
    const r=await fetch(base+"/api/"+path,{headers:{cookie,"content-type":"application/json"},
      ...(body && {method:"POST",body:JSON.stringify(body)})});
    assert.equal(r.status,status,path+" status "+r.status);
    return {cookie:r.headers.get("set-cookie")?.split(";")[0],data:r.status===204?{}:await r.json()};
  };
  await call("admin",null,"",401);
  await call("admin",{action:"login",key:"bad"},"",401);
  const admin=(await call("admin",{action:"login",key})).cookie;
  assert.ok(admin?.startsWith("atoms_admin="));
  const code=(await call("admin",{action:"issue",days:1,quota:1},admin)).data.code;
  const editor=(await call("invite",{code})).cookie;
  await call("invite",{code},"",403);
  await call("admin",null,editor,401);
  assert.equal((await call("invite",null,editor)).data.access,"editor");
  const visitor=(await call("visits",{page:"home"},"",204)).cookie;
  await call("visits",{page:"home"},visitor,204);
  const state=(await call("admin",null,admin)).data;
  assert.equal(state.visitors,1);
  assert.equal(state.views,2);
  assert.equal(state.invites[0].uses,1);
  env.store.publish(saved.id,saved.draftVersionId,null);
  const visit=async (dnt)=>await fetch(base+"/p/"+saved.slug,{headers:{cookie:visitor,dnt}});
  assert.equal((await visit("0")).status,200);
  assert.equal((await visit("1")).status,200);
  const after=(await call("admin",null,admin)).data;
  assert.equal(after.views,3);
  assert.equal(after.visitors,1);
  assert.equal(after.projects[0].publishedViews,1);
  console.log("PASS 真实隔离发布页访问去重，拒绝跟踪时不计访问");
  for(const text of [code,fixed,key,a.raw])assert.ok(!JSON.stringify(state).includes(text));
  const auth=editor+"; atoms_author="+a.raw;
  const path="projects/"+saved.id;
  const notes=(await call(path+"/memory",null,auth)).data;
  await call(path+"/memory",{...notes,items:{...notes.items,behavior:"切换单位时保留输入"}},auth);
  await call(path+"/memory",notes,auth,409);
  if(live) {
    const result=await call(path+"/runs",{requestId:"metrics_1",prompt:"水的沸点一般是多少？",baseVersionId:saved.draftVersionId},auth);
    const dashboard=(await call("admin",null,admin)).data;
    assert.equal(dashboard.models.reduce((sum,row)=>sum+row.calls,0),meter.length);
    assert.equal(dashboard.outcomes[0].label,"已返回结果");
    assert.equal(dashboard.models.reduce((sum,row)=>sum+row.input,0),result.data.exchange.usage.inputTokens);
    assert.ok(dashboard.models.every(r=>r.cost>0));
    const trace=(await call("admin?turn="+dashboard.attempts[0].turn,null,admin)).data.events;
    assert.ok(trace.some(e=>e[1]==="ROUTE"));
    assert.ok(!JSON.stringify(trace).includes("沸点"));
    console.log("PASS 真实模型用量与全站、分阶段、执行记录、估算对账");
  }
  await call("admin",{action:"disable",id:state.invites[0].id},admin);
  assert.equal((await call("invite",null,editor)).data.access,"viewer");
  await call(path+"/memory",null,auth,404);
  await call("invite",{code:fixed});
  await call("admin",{action:"logout"},admin);
  await call("admin",null,admin,401);
  console.log("PASS 登录隔离、登出失效、浏览次数与去重、邀请码限次和会话撤销、项目约定版本冲突");
  if(process.argv.includes("--browser")){
    const proc=spawn(process.platform==="win32"?".venv/Scripts/python.exe":".venv/bin/python",
      ["-X","utf8","scripts/test-operations.py"],{stdio:["pipe","inherit","inherit"]});
    proc.stdin.end(JSON.stringify({base,key,slug:saved.slug,raw:a.raw,fixed}));
    assert.equal((await once(proc,"exit"))[0],0);
  }
},{ATOMS_ADMIN_KEY:key,ATOMS_INVITE_REQUIRED:"1",ATOMS_INVITE_CODES:fixed,ATOMS_MODEL_PRICES:JSON.stringify({[process.env.DASHSCOPE_MODEL || "qwen-plus"]:{input:1,output:2}})});
