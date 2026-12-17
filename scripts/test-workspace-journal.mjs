import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { local } from "./p06-local.mjs";

await local(async ({ author, live, meter, env, base }) => {
  const a=author(), b=author();
  const item=await a.fixture("tool");
  const path="projects/"+item.scope.pid;
  const body={requestId:"journal_1",prompt:"摄氏度和华氏度之间一般怎么换算？"};
  const before=(await a.api(path)).history;
  const status=live ? 200:503;
  const pending=a.api(path+"/runs",body,status);
  pending.catch(()=>{});
  let events=[];
  if (live) {
    for (let i=0;i<60;i++) {
      const packet=await (await fetch(base+"/api/"+path+"/progress?once=1&ref=message:journal_1",{
        headers:{cookie:"atoms_author="+a.raw},
      })).json();
      if (packet?.steps.length) { events=packet.steps; assert.ok(!packet.done); break; }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(events.some(e=>e.text.includes("已发送")));
  }
  const result=await pending;
  assert.deepEqual(await a.api(path+"/runs",body,status),result);
  const data=await a.api(path);
  assert.equal(data.history.length,before.length+2);
  assert.equal(data.history.at(-2).text,body.prompt);
  assert.equal(data.history.at(-1).text,live?result.exchange.text:result.error);
  const page=await a.api(path+"/progress?once=1&ref=message:"+(live?"journal_1":data.history.at(-1).journal.id));
  assert.ok(page.done);
  if (live) assert.ok(page.steps.some(e=>e.text.includes("Token")));
  assert.ok(!JSON.stringify(page).includes(body.prompt));
  await b.api(path+"/progress?once=1&ref=message:journal_1",undefined,404);
  const bad={...body,requestId:"journal_stale",prompt:"改标题",baseVersionId:"stale"};
  await a.api(path+"/runs",bad,409);
  const last=(await a.api(path)).history;
  assert.equal(last.at(-1).journal.state,"failed");
  assert.equal(last.at(-2).text,bad.prompt);
  assert.equal(env.store.listVersions(item.scope.pid).length,1);
  assert.equal(meter.length,live?1:0);
  if (process.argv.includes("--browser")) {
    const second=await a.fixture("site");
    const cmd={requestId:"revise",mode:"repair",prompt:"核对按钮",baseVersionId:second.saved.draftVersionId};
    const {job}=env.jobs.enqueue(second.scope,cmd,cmd.prompt);
    const probe=spawn(process.platform==="win32"?".venv/Scripts/python.exe":".venv/bin/python",
      ["-X","utf8","scripts/test-workspace-journal.py"], {stdio:["pipe","inherit","inherit"]});
    probe.stdin.end(JSON.stringify({base,raw:a.raw,slug:item.saved.slug,activeSlug:second.saved.slug,live}));
    assert.equal((await once(probe,"exit"))[0],0);
    assert.equal(env.jobs.getJob(second.scope,job.id).status,"cancelled");
    assert.equal(env.store.listVersions(second.scope.pid).length,1);
  }
  const baseline=(await a.api(path)).history.length;
  for(let n=0;n<24;n++) {
    const cmd={requestId:"history_"+n,mode:"reproduce",prompt:"第"+n+"次历史失败",baseVersionId:item.saved.draftVersionId};
    const {job,ticket}=env.jobs.enqueue(item.scope,cmd,cmd.prompt);
    env.jobs.checkpoint(ticket,{...job,status:"failed",message:"失败原因 "+n,finishedAt:Date.now()});
  }
  const all=(await a.api(path)).history;
  assert.equal(all.length,baseline+48);
  for(let n=0;n<24;n++) {
    assert.equal(all.filter(line=>line.text==="第"+n+"次历史失败").length,1);
    assert.equal(all.filter(line=>line.text==="失败原因 "+n).length,1);
  }
  console.log("PASS 连续 24 次调试失败，保留所有输入和最终原因");
  console.log("PASS 会话失败、重读、重发、草稿隔离、进度按作者鉴权",events.length);
});
