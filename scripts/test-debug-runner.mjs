// Node 24。只运行本地构建的隔离夹具。运行时不接触共享数据库，不调用模型或启动服务。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "debug-runner-test-"));
const hooks = registerHooks({resolve(name,ctx,next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
  return next(name,ctx);
}});
const [{runChecks},{buildWeb,webFiles},{buildProject},{generateApp}] = await Promise.all([
  import("../src/lib/qa/debug.ts"),import("../src/lib/web/build.ts"),import("../src/lib/builder.ts"),import("../src/lib/codegen.ts"),
]);
hooks.deregister();
const common = { appName:"本地验收",tagline:"隔离运行",accent:"#4056ad",collections:[],pages:[] };
const click = target => ({action:"click",target});
const wait = ms => ({action:"wait",ms});
const observe = (target,as) => ({action:"observe",target,as});
const fill = (target,value) => ({action:"fill",target,value});
const press = (value,target="@page") => ({action:"press",value,target});
const check = (type,target,after,expected,from) => ({assert:type,target,after,expected,from});
const plan = (steps,checks,viewport="desktop") => ({goal:"验证受控操作",digest:"test",viewport,steps,
  checks:checks.map((row,i)=>({...row,id:"c"+i,title:"验收",role:"goal",required:true}))});
const dataSpec = {...common,collections:[{name:"tasks",label:"事项",fields:[{name:"name",type:"text",label:"名称",required:true}]}],
  pages:[{id:"list",kind:"list",title:"事项",collection:"tasks"}]};
async function buildCase(kind,source,css="") {
  if (kind==="data") {
    const files=generateApp(dataSpec);
    const key="src/pages/TasksPage.tsx";
    if (source) files[key]=source(files[key]);
    return {spec:dataSpec,artifact:await buildProject(files)};
  }
  const web={kind,title:common.appName,accent:common.accent,summary:common.tagline,tsx:source,css};
  return {spec:{...common,web},artifact:await buildWeb(webFiles(web))};
}
async function verify(name,app,scenario,expected,options={}) {
  const rows=await runChecks({...app,plan:scenario,...options});
  assert.ok(!JSON.stringify(rows).includes("private-marker"));
  assert.deepEqual(rows.map(r=>r.status),expected,name+" "+JSON.stringify(rows));
  console.log("PASS",name,app.artifact.hash.slice(0,10),rows.map(r=>r.status).join("/"));
  return rows;
}
const add=`export default function App(){
const [num,set]=useState(""); const [result,show]=useState("");
return <main><input aria-label="数量" value={num} onChange={e=>set(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")show((Number(num)*2).toFixed(2))}}/><output>{result}</output></main>}`;
const calc=plan([fill("数量","7.5"),press("Enter","@input:1")],[check("equals","@output",2,"15.00"),check("noError","@page",2)]);
const crud=plan([click("@button:2"),click("+ 新增事项"),fill("名称","probe-17"),click("保存"),{action:"reload"},click("@button:2"),
  click("编辑"),fill("名称","probe-29"),click("保存"),click("删除")],
  [check("persisted","@row",6,"probe-17"),check("persisted","@row",9,"probe-29"),check("absent","@row",10,"probe-29")]);
const scene=(moving=true)=>`export default function App(){
const ref=useRef(null); const active=useRef(true);
useEffect(()=>{const ctx=ref.current.getContext("2d");let x=25,y=34,dy=0;
function key(e){if(e.key==="ArrowDown")dy=1}
function tick(){if(active.current&&${moving}){if(dy)y+=4;else x+=4}
ctx.fillStyle="#ccc";ctx.fillRect(0,0,300,200);ctx.fillStyle="#006655";ctx.fillRect(x,y,16,16)}
tick();const t=setInterval(tick,80);window.addEventListener("keydown",key);
return ()=>{clearInterval(t);window.removeEventListener("keydown",key)}},[]);
return <main><canvas width="300" height="200" ref={ref}/><button onClick={()=>{active.current=false}}>暂停</button></main>}`;
const movement=plan([wait(550),press("ArrowDown"),wait(640),click("暂停"),observe("@canvas","paused"),wait(600)],
  [check("motion","@canvas",1),check("direction","@canvas",3,"down"),check("stable","@canvas",6,undefined,"paused")]);
const run=process.argv[2]||"all";
if (run==="all"||run==="startup") {
  const delayed = (period, draw="", pause="") => `export default function App(){
    const ref=useRef(null), timer=useRef(null);
    function start(){
      let x=12, tick=0;
      const ctx=ref.current.getContext("2d");
      timer.current=setInterval(()=>{
        tick++; x+=6;
        ctx.clearRect(0,0,280,180);
        ${draw}
        ctx.beginPath();ctx.arc(x,73,8,0,Math.PI*2);ctx.fill();
      },${period});
    }
    function stop(){clearInterval(timer.current);${pause}}
    return <main><canvas ref={ref} width="280" height="180"/><button onClick={start}>运行</button>
      <button onClick={stop}>停止</button></main>}`;
  const start = (ms=1000) => plan([click("运行"),wait(ms)],[
    check("motion","@canvas",2),check("direction","@canvas",2,"right")]);
  const stop = start();
  stop.steps.push(click("停止"),observe("@canvas","rest"),wait(600));
  stop.checks.push({...check("stable","@canvas",5,undefined,"rest"),id:"rest",title:"停止",required:true,role:"regression"});
  const initial=await verify("首周期后出现，后续持续移动且停止稳定",await buildCase("game",delayed(90)),stop,
    ["passed","passed","passed"]);
  assert.match(initial[0].actual,/跳过 1 个启动空帧/);
  const two=await verify("八帧中前两帧空白",await buildCase("game",delayed(170)),start(840),["passed","passed"]);
  assert.match(two[1].actual,/跳过 2 个启动空帧/);
  for(const [name,app,ms] of [
    ["启动空白超过两帧",delayed(300),1000],
    ["两帧空白超过四分之一",delayed(170),720],
    ["中途丢失目标",delayed(90,"if(tick===4)return;"),1000],
    ["启动后目标不唯一",delayed(90,"ctx.fillRect(154,20,14,14);"),1000],
    ["启动时目标有歧义",delayed(90,"if(tick===1)ctx.fillRect(154,20,14,14);"),1000],
  ]) await verify(name,await buildCase("game",app),start(ms),["needs_review","needs_review"]);
  await verify("停止后空帧不能忽略",await buildCase("game",delayed(90,"",
    "ref.current.getContext('2d').clearRect(0,0,280,180);")),stop,["passed","passed","needs_review"]);
}
if (run==="all"||run==="quick") {
  await verify("键盘与结果",await buildCase("tool",add),calc,["passed","passed"]);
  await verify("轨迹方向和暂停",await buildCase("game",scene()),movement,["passed","passed","passed"]);
  await verify("临时库增改删与刷新",await buildCase("data"),crud,["passed","passed","passed"]);
  const numbers=await buildCase("tool",`export default function App(){const [v,set]=useState("...");
    return <main><input type="number" defaultValue="8"/><input type="number" defaultValue="4"/>
    <button onClick={()=>{const [a,b]=document.querySelectorAll("input");set(String(Number(a.value)+Number(b.value)))}}>计算</button><output>{v}</output></main>}`);
  for(const n of ["12","13"]){
    const plus=plan([click("计算")],[check("equals","@output",1,n)]);
    plus.goal="加法结果应正确";
    await verify("独立复算核对冻结期望 " + n,numbers,plus,[n==="12"?"passed":"needs_review"]);
  }
}
if(run==="all"||run==="guards"){
  const multiple=move=>scene(move).replace("ctx.fillRect(x,y,16,16)", "ctx.fillRect(x,y,16,16);ctx.fillRect(201,118,29,33)");
  const motion=plan([wait(660)],[check("motion","@canvas",1)]);
  await verify("多目标整帧静止",await buildCase("game",multiple(false)),motion,["failed"]);
  await verify("多目标部分变化不猜目标",await buildCase("game",multiple(true)),motion,["needs_review"]);
  const animated=scene(false).replace('ctx.fillStyle="#ccc"', 'ctx.fillStyle=Math.random()>0.5?"#efefef":"#1b1b1b"');
  await verify("只有背景闪动",await buildCase("game",animated),motion,["failed"]);
  const old=await buildCase("game",scene());
  await verify("原方向与输入相同不足以证明转向",old,
    plan([press("ArrowRight"),wait(600)],[check("direction","@canvas",2,"right")]),["needs_review"]);
  const timer=await buildCase("tool",`export default function App(){
    const [v,set]=useState(20), stop=useRef(false);useEffect(()=>{const t=setInterval(()=>{if(!stop.current)set(x=>x-1)},400);
    return()=>clearInterval(t)},[]);return <main><button onClick={()=>stop.current=true}>暂停</button><output>{v}</output></main>}`);
  await verify("先确认运行再检查稳定",timer,plan([wait(1250),click("暂停"),observe("@output","n"),wait(900)],[
    check("progress","@output",1),check("stable","@output",4,undefined,"n")]),["passed","passed"]);
  const crash=await buildCase("general",`export default function App(){return <button onClick={()=>{throw Error("private-marker")}}>执行</button>}`);
  await verify("异常不回传原文",crash,plan([click("执行")],[check("noError","@page",1)]),["failed"]);
  const duplicate=await buildCase("site",'export default function App(){return <main><button>确认</button><button>确认</button></main>}');
  for (const target of ["确认","没有该控件","css=button","//button","[type=text]","https://private-marker.invalid/"]){
    await verify("歧义、不可定位或受限目标",duplicate,plan([click(target)],[check("visible","@page",1)]),["needs_review"]);
  }
  await verify("未知动作不能进入浏览器",old,plan([{action:"script",value:"private-marker"}],motion.checks),["needs_review"]);
  const abort=new AbortController();
  const delay=setTimeout(()=>abort.abort(),100);
  await verify("中途取消",old,motion,["needs_review"],{signal:abort.signal});
  clearTimeout(delay);
  await verify("超时丢弃迟到结果",old,motion,["needs_review"],{timeoutMs:20});
}
if (run==="all"||run==="matrix") {
  const {scenarios}=await import("./test-debug-runner-cases.mjs");
  for(const [kind,name,source,[from,to],scenario] of scenarios({click,wait,observe,fill,press,check,plan,scene,add})){
    const hashes=new Set();
    for(const version of ["broken","cosmetic","fixed"]){
      const edit=s=>{
        assert.ok(s.includes(from),name);
        const next=version==="fixed"?s:s.replace(from,to);
        return version==="cosmetic"?next.replace("return (\n    <div>","return (\n    <div style={{padding:1}}>"):next;
      };
      const app=await buildCase(kind,kind==="data"?edit:edit(source),version==="cosmetic"?"main{color:navy}":"");
      hashes.add(app.artifact.hash);
      const rows=await runChecks({...app,plan:scenario});
      assert.equal(rows.length,scenario.checks.length);
      console.log(name,version,app.artifact.hash.slice(0,12),rows.map(row=>row.status).join("/"));
      assert.ok(version==="fixed"?rows.every(row=>row.status==="passed"):rows.some(row=>row.status==="failed"),
        name+version+JSON.stringify(rows));
    }
    assert.equal(hashes.size,3,name);
    console.log("PASS",kind,name);
  }
}
assert.deepEqual(await readdir(process.env.ATOMS_DATA_DIR),[]);
