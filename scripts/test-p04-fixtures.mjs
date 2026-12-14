// Controlled executable fixtures for P0-4. No user source or provider responses are included.
import { registerHooks } from "node:module";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

export const cases = {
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
  clean: ["离线公告阅读", "点击查看公告没有反应。应显示下周二闭馆，请修复。",
    `export default function App(){
      const [open,show]=useState(false);
      return <main><button onClick={()=>show(true)}>查看公告</button>{open&&<p>下周二闭馆</p>}</main>
    }`],
};
cases.evidence = cases.clean;

export async function isolated() {
  process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-p04-"));
  const hooks = registerHooks({ resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(name))
      name += name.endsWith("/modules") ? "/index.ts" : ".ts";
    return next(name, ctx);
  } });
  const names = ["store", "llm", "debug/store", "debug/service", "orchestrator", "qa/debug",
    "web/build", "builder", "codegen", "debug/plan", "diagnosis",
    ...(process.argv.includes("--baseline-only") ? [] : ["debug/evidence","debug/replay"])];
  try {
    const [store, llm, jobs, debug, orchestrator, qa, web, builder, codegen, planner, diagnosis, evidence, replay] =
      await Promise.all(names.map(f => import("../src/lib/" + f + ".ts")));
    return { store, llm, jobs, debug, orchestrator, qa, web, builder, codegen, planner, diagnosis, evidence, replay };
  } finally { hooks.deregister(); }
}

export async function seed(env, name, custom) {
  const {store, web: {webFiles, buildWeb}, builder: {buildProject}, codegen: {generateApp}} = env;
  const [title, prompt, tsx, original] = custom ?? cases[name];
  const start = Date.now();
  const scope = { pid: store.uid("p_"), owner: store.uid("author_") };
  const project = { id: scope.pid, slug: store.uid("s_"), name: title, prompt: title, createdAt: start,
    updatedAt: start, status: "draft", spec: null };
  const run = { id: store.uid("run_"), projectId: project.id, prompt: title, mode: "create",
    status: "queued", phase: "queued", startedAt: start, heartbeatAt: start, credits: 0 };
  const spec = { appName: title, tagline: original?.summary ?? title, accent: original?.accent ?? "#526bbb",
    pages: [], collections: [] };
  if (tsx) spec.web = { title, tsx, kind: name === "evidence" || name === "clean" ? "general" : name, summary: spec.tagline,
    css: original?.css ?? "main{padding:16px} canvas,output{display:block} output{min-height:24px}", accent: spec.accent };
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
  assert.ok(saved?.draftVersionId);
  return { scope, saved, prompt, run, artifact, spec };
}

export function command(env, sample, mode = "repair") {
  return { prompt: sample.prompt, mode, baseVersionId: sample.saved.draftVersionId, requestId: env.store.uid("r_") };
}

export function diagnosisOf(job) {
  const doc = job.diagnosis;
  assert.ok(doc && ["reproduced", "not_reproduced", "unverified"].includes(doc.reproduction), "缺少调试诊断");
  assert.ok(Array.isArray(doc.evidence) && Array.isArray(doc.findings));
  const ids = new Set(doc.evidence.map(e => e.id));
  assert.equal(ids.size, doc.evidence.length);
  for (const row of doc.evidence) {
    assert.ok(row.id && row.summary && ["feedback","preview","service","source","browser","verification"].includes(row.source));
    if (row.location) {
      assert.match(row.location.file, /^src\/[\w./-]+\.(?:tsx?|css)$/);
      assert.ok(Number.isInteger(row.location.line) && row.location.line > 0);
    }
  }
  for (const item of doc.findings) {
    assert.ok(item.summary && ["confirmed","suspected","insufficient"].includes(item.status));
    assert.ok(Array.isArray(item.evidenceIds) && item.evidenceIds.every(id => ids.has(id)));
    if (item.status === "confirmed") assert.ok(item.evidenceIds.length);
  }
  return doc;
}
