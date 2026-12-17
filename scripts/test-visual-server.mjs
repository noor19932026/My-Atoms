// 以隔离库、随机本机端口运行真实工作台。只有明确 --live 才启用视觉调用。
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pythonExecutable } from "../src/lib/qa/python.ts";
import { isolated, seed } from "./test-p04-fixtures.mjs";

const live = process.argv.includes("--live");
if (!live) process.env.ATOMS_LLM_DISABLED="1";
process.env.ATOMS_SHARED_DEMO="1";
process.env.ATOMS_PROJECT_SERVICES="on-demand";
const env=await isolated();
if (live) assert.ok(env.llm.visionStatus().enabled,"请先配置视觉模型");
const pick = process.argv.includes("--pick");
const app=await seed(env,"site",pick ? ["参观指南","查看详情",
  `export default function App(){
    const [open,setOpen]=useState(false);
    const [detail,setDetail]=useState(false);
    return detail ? <main><h1>参观详情</h1><button className="back" onClick={()=>setDetail(false)}>返回首页</button></main> :
      <main><input aria-label="留言"/><button className="details" onClick={()=>setDetail(true)}>进入详情</button>
        <button className="show" onClick={()=>setOpen(true)}>开放时间</button>
        {open && <section role="dialog"><p>周末开放</p>
          <button className="close" onClick={()=>setOpen(false)}><span>关闭时间表</span></button>
        </section>}
      </main>
  }`,{css:"main{padding:24px}button{padding:14px}section{padding:20px;background:#eee}\n.close{background:#285250;color:white}"}] : ["工作坊公告","公告页",
  "export default function App(){return <main><h1>松间手作</h1><p>周末开放</p><button>参观指南</button></main>}",
  {css:"main{padding:64px;background:#fff}h1{font-size:32px;color:#eee}button{color:#fff;background:#285250;border:0;padding:18px}"}]);
await writeFile(path.join(process.env.ATOMS_DATA_DIR,"sample.txt"),[app.scope.pid,app.saved.slug,app.saved.draftVersionId].join("\n"));
const socket=createServer().listen(0,"127.0.0.1");
await once(socket,"listening");
const {port}=socket.address();
socket.close();
await once(socket,"close");
const base="http://127.0.0.1:"+port+(process.env.NEXT_PUBLIC_ATOMS_BASE_PATH||"");
const server=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p",String(port)],
  {env:{...process.env,NEXT_TELEMETRY_DISABLED:"1"},windowsHide:true,stdio:["ignore","ignore","inherit"]});
try {
  for(let i=0;i<60;i++){
    assert.equal(server.exitCode,null);
    if ((await fetch(base+"/api/projects").catch(()=>null))?.ok) break;
    await sleep(250);
  }
  const safe = { ...process.env, ATOMS_BASE_URL:base };
  for(const k of Object.keys(safe)) if (k.endsWith("_API_KEY")||k.startsWith("ATOMS_SSH_")) delete safe[k];
  const run=spawn(pythonExecutable(),["-X","utf8",pick ? "scripts/test-live-picker.py" : "scripts/test-visual-integration.py",...(live?["--live"]:[]),...(process.argv.includes("--edit")?["--edit"]:[])],
    {env:safe,windowsHide:true,stdio:"inherit"});
  assert.equal((await once(run,"exit"))[0],0);
} finally {
  console.log("实际模型请求",env.store.readTransaction(db=>db.prepare("SELECT stage,count(*) AS n FROM turn_usage_calls GROUP BY stage").all()));
  if (server.exitCode===null) { const ended=once(server,"exit");server.kill();await ended; }
}
