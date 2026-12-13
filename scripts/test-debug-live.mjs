// 必须显式 --live --model=当前已配置模型 --limit=本轮授权次数。测试库只含下面的隔离故障输入。
// 真实调用平台服务、编译器和 Chromium，不替换模型结果。不会操作任何线上项目。
import { registerHooks } from "node:module";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";

const param = name => process.argv.find(s => s.startsWith("--" + name + "="))?.split("=")[1];
const max = Number(param("limit"));
if (!process.argv.includes("--live") || !param("model") || !Number.isSafeInteger(max) || max < 1)
  throw Error("真实模型验收须先获得授权并明确模型和本轮调用上限。");
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-debug-real-"));
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, ctx);
} });
const [store, { llmStatus }, { enqueue, getJob }, { runDebug }, { startRun }, { runChecks },
  { buildWeb, webFiles }, { buildProject }, { generateApp }, { classifyIssue }] =
  await Promise.all(["store", "llm", "debug/store", "debug/service", "orchestrator", "qa/debug",
    "web/build", "builder", "codegen", "debug/intent"].map(f => import("../src/lib/" + f + ".ts")));
hooks.deregister();
const status = llmStatus();
assert.ok(status.enabled && status.model === param("model"), "模型与授权不匹配");
let calls = 0;
const fetchProvider = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (calls >= max || !String(url).endsWith("/chat/completions") || JSON.parse(options.body).model !== status.model)
    throw Error("超出本轮授权");
  calls++;
  console.log("CALL", calls, status.model);
  return fetchProvider(url, options);
};

const cases = {
  game: ["控制小球在场地内直线滑行", "点击开始滑行后小球静止不动，应当在画布上持续向右移动。请修复并保留停止按钮。",
    `export default function App(){
      const canvas=useRef<HTMLCanvasElement>(null);
      const [running,setRunning]=useState(false);
      useEffect(()=>{
        const ctx=canvas.current!.getContext("2d")!;
        let x=24;
        function draw(){ctx.fillStyle="#eee";ctx.fillRect(0,0,440,240);ctx.fillStyle="#162348";ctx.fillRect(x,94,26,26)}
        draw();
        if(!running)return;
        const timer=setInterval(()=>{x=(x+6)%400},90);
        return ()=>clearInterval(timer);
      },[running]);
      return <main><canvas width={440} height={240} ref={canvas}/><button onClick={()=>setRunning(true)}>开始滑行</button><button onClick={()=>setRunning(false)}>停止</button></main>
    }`],
  site: ["参观信息网站", "点击开放时间没反应，应出现周末开放，保留关闭按钮功能。请修复。",
    `export default function App(){
      const [open,setOpen]=useState(false);
      return <main><h1>参观指南</h1><button onClick={()=>setOpen(false)}>开放时间</button>
      {open&&<article><p>周末开放</p><button onClick={()=>setOpen(false)}>关闭</button></article>}</main>
    }`],
  tool: ["把米换算成厘米", "长度换算结果错误，长度输入3后点击换算，结果应为300；输入2后点击换算结果应为200。请修复米转厘米的公式。",
    `export default function App(){
      const [m,setM]=useState("");const [out,setOut]=useState(0);
      function calculate(){setOut(Number(m)*10)}
      return <main><label>长度<input aria-label="长度" value={m} onChange={e=>setM(e.target.value)}/></label>
      <button onClick={calculate}>换算</button><output>{out}</output></main>
    }`],
  general: ["双步编辑工作台", "下一步后预览内容没有更新。草稿填入松柏，点击下一步，应在结果区显示松柏。修复传值并保留返回。",
    `export default function App(){
      const [draft,setDraft]=useState("");const [preview,setPreview]=useState("");const [view,setView]=useState(false);
      function next(){setPreview("");setView(true)}
      return view?<main><output>{preview}</output><button onClick={()=>setView(false)}>返回</button></main>:
      <main><input aria-label="草稿" value={draft} onChange={e=>setDraft(e.target.value)}/><button onClick={next}>下一步</button></main>
    }`],
  data: ["书目登记，书名必填，备注和作者选填",
    "图书模块的备注误设为必填，无法保存。点击新增第一条图书，书名填入月桥，备注和作者都留空，点保存后列表和数据库应有月桥。只把备注改为选填，其他字段和标识不变。"],
  unresolved: ["只有一个纯文字页面", "请修复外部打印机没有出纸的故障，当前页面上没有打印入口。实际纸张必须从打印机出来。",
    "export default function App(){return <main><h1>说明卡片</h1></main>}"],
};

async function verify(name) {
  const [title, prompt, tsx] = cases[name];
  assert.equal(classifyIssue(prompt).kind, "issue");
  const start = Date.now();
  const scope = { pid: store.uid("p_"), owner: store.uid("author_") };
  const project = { id: scope.pid, slug: store.uid("s_"), name: title, prompt: title, createdAt: start,
    updatedAt: start, status: "draft", spec: null };
  const run = { id: store.uid("run_"), projectId: project.id, prompt: title, mode: "create",
    status: "queued", phase: "queued", startedAt: start, heartbeatAt: start, credits: 0 };
  const spec = { appName: title, tagline: title, accent: "#526bbb", pages: [], collections: [] };
  if (tsx) spec.web = { title, tsx, kind: name === "unresolved" ? "general" : name, summary: title,
    css: "main{padding:16px} canvas,output{display:block} output{min-height:24px}", accent: spec.accent };
  else {
    spec.collections = [{name:"books", label:"图书", fields:[
      {name:"title",label:"书名",type:"text",required:true}, {name:"author",label:"作者",type:"text"},
      {name:"note",label:"备注",type:"text",required:true}]}];
    spec.pages = [{id:"dashboard",title:"总览",kind:"dashboard",icon:"◫"},
      {id:"books",title:"图书",kind:"list",collection:"books",icon:"▤"}];
  }
  const files = tsx ? webFiles(spec.web) : generateApp(spec);
  const artifact = await (tsx ? buildWeb(files) : buildProject(files));
  store.beginRun(run,{owner:scope.owner,project});
  for (const s of ["planning","scaffolding","implementing","verifying"]) store.progress(run.id,s,s);
  store.commitVersion(run,"测试基准",spec,files,artifact);
  const saved = store.ownedProject(scope.owner,scope.pid);
  const cmd = { prompt, mode:"repair", baseVersionId:saved.draftVersionId, requestId:store.uid("r_") };
  const {ticket,job} = enqueue(scope,cmd,prompt);
  await runDebug(ticket,job,cmd.mode);
  const result = getJob(scope,job.id);
  const after = calls;
  console.log(name,result.status,result.message,Date.now()-start+"ms",
    result.baseline?.map(c=>c.status),result.attempts.map(a=>a.result));
  assert.equal(store.listVersions(scope.pid).length,1);
  assert.equal(enqueue(scope,cmd,prompt).ticket,undefined);
  if (name === "unresolved") {
    assert.ok(["needs_review","failed"].includes(result.status));
    assert.equal(store.pendingReview(scope.pid),null);
    console.log("PASS unresolved 未签发成功提案，未创建版本");
    return;
  }
  if (result.status !== "pending_confirmation") {
    console.log("DETAIL",name,JSON.stringify([result.plan,result.baseline,result.attempts]).slice(0,2200));
    throw Error("没有可确认提案");
  }
  assert.ok(result.baseline.some(o=>o.status==="failed"));
  assert.ok(result.attempts.at(-1).checks.every(o=>o.status==="passed"));
  const candidate = store.proposalEntry(scope.pid,result.proposalId).candidate;
  const task = await startRun(saved,candidate.prompt,"iterate",{candidate,parentRunId:run.id});
  for (let i=0;i<300 && !store.getRun(task.id).finishedAt;i++) await sleep(100);
  assert.equal(store.getRun(task.id).status,"ready");
  assert.equal(getJob(scope,job.id).status,"applied");
  const reloaded = store.ownedProject(scope.owner,scope.pid);
  assert.equal(store.listVersions(scope.pid).length,2);
  const current = store.getVersion(scope.pid,reloaded.draftVersionId);
  assert.equal(current.runId,task.id);
  const reviewed = await runChecks({plan:result.plan,spec:current.spec,artifact:store.getArtifact(scope.pid,current.artifactHash)});
  assert.ok(reviewed.length && reviewed.every(c=>c.status==="passed"));
  assert.equal(calls,after);
  assert.equal(reloaded.publishedVersionId,undefined);
  console.log("PASS",name,"故障复现、候选复验、确认和新版本独立重载",reviewed.length);
}

const names = param("cases")?.split(",") ?? Object.keys(cases);
for (const name of names) {
  if (!Object.hasOwn(cases,name) || calls >= max) throw Error("未知场景或预算不足");
  try { await verify(name); }
  catch (error) { console.error("FAIL", name, error.name, String(error.message).slice(0,180)); process.exitCode=1; }
}
console.log("TOTAL",calls);
