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
const [{runChecks,runDebugObservation},{buildWeb,webFiles},{buildProject},{generateApp}] = await Promise.all([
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
if (run==="all" || run==="layout") {
  const box = (target, expected, after=1) => check("layout", target, after, expected);
  const game = await buildCase("game", `export default function App(){
    const [open,start]=useState(false);
    return <main><canvas width={400} height={400}/>{!open&&<button onClick={()=>start(true)}>进入</button>}
      <footer><button>甲</button><button disabled>乙</button><button>丙</button></footer></main>}`,
    "main{width:min(432px,100%);margin:auto;position:relative}canvas{width:100%;aspect-ratio:1;display:block}" +
    "main>button{position:absolute;inset:0;width:100%;height:100%}footer{display:flex;gap:12px;justify-content:center}footer button{width:48px}");
  const before = await verify("画布按显示尺寸验收，区分启动遮罩与操作后状态", game,
    plan([wait(200),click("进入")],[box("@canvas","size=432x432 centerX inView"),box("@canvas","uncovered"),
      box("@canvas","uncovered",2),box("@footer","row=3 equalWidth equalGap gap=12 rowCenter",2),
      box("@page","fitX fitY",2)]), ["passed","failed","passed","passed","passed"]);
  assert.match(before[0].actual,/432×432/);
  await verify("手机按实际宽度测量，拒绝桌面尺寸", game,
    plan([wait(200)],[box("@canvas","size=432x432"),box("@canvas","width=390 centerX"),box("@page","fitX fitY")],"mobile"),
    ["failed","passed","passed"]);
  const site = await buildCase("site", 'export default function App(){return <main><h1>首页</h1></main>}',
    "main{width:1174px;height:832px}h1{margin:0;width:100px;font-size:20px}");
  const overflow = await verify("网站标题位置和文档真实溢出",site,
    plan([wait(200)],[box("@title","centerX"),box("@title","x=0 y=0 fontSize=20"),box("@page","fitX fitY")]),
    ["failed","passed","failed"]);
  assert.match(overflow[2].actual,/54.*32/);
  assert.match(overflow[0].detail,/祖先容器.*1174/);
  const tool = await buildCase("tool",add,"output{display:block;width:120px;margin:auto}");
  await verify("工具输入后复核结果和位置", tool,plan(calc.steps,[...calc.checks,box("@output","width=120 centerX",2)]),
    ["passed","passed","passed"]);
  const general = await buildCase("general",'export default function App(){return <section><button>A</button><button>B</button></section>}',
    "section{width:222px;display:flex;gap:5px}button{width:50px}");
  const {inspectPreview} = await import("../src/lib/qa/debug.ts");
  const ref = (await inspectPreview(general)).elements.find(e=>e.tag==="section").ref;
  await verify("通用前端按结构引用检查间距，失效引用待复核", general,
    plan([wait(200)],[box("@ref:"+ref,"width=222 row=2 gap=5"),box("@ref:"+ref,"row=2 rowCenter"),
      box("@ref:e00000000","width=222"),box("@page","fitX")]),["passed","failed","needs_review","passed"]);
  await verify("数据应用真实临时库读回、修改和删除并复核布局",await buildCase("data"),
    plan(crud.steps,[...crud.checks,box("@page","fitX",6),box("@button:1","inView",6)]),Array(5).fill("passed"));
}
if(run==="all"||run==="first-paint"){
  const inspect = plan([click("运行")],[check("visible","运行",1),check("noError","@page",1)]);
  const source = `export default function App(){
    const [value]=useState(initial());
    const period=90;
    function initial(){return period}
    return <button onClick={()=>{}}>运行{value ? "" : " "}</button>
  }`;
  const fixed=await buildCase("game",source.replace(
    "const [value]=useState(initial());\n    const period=90;", "const period=90;\n    const [value]=useState(initial());"));
  const broken=await buildCase("game",source);
  const noPaint=await buildCase("game","export default function App(){return null}");
  const native=await buildCase("game",`queueMicrotask(()=>{throw new Error("private-marker")});
export default function App(){return null}`);
  for(const [app,expected] of [[fixed,["passed","passed"]],[broken,["needs_review","failed"]],
    [native,["needs_review","failed"]],[noPaint,["needs_review","needs_review"]]]){
    const original = JSON.stringify(app.artifact);
    const plain=await runChecks({...app,plan:inspect});
    assert.deepEqual(plain.map(item=>item.status),expected,JSON.stringify(plain));
    const observed=await runDebugObservation({...app,plan:inspect});
    assert.deepEqual(observed.checks,plain);
    if(expected[1]==="failed"){
      assert.ok(observed.evidence.some(item=>item.code==="runtime"&&item.step===0&&
        item.location?.file==="src/App.tsx"),JSON.stringify(observed));
    }
    assert.equal(JSON.stringify(app.artifact),original);
    assert.ok(!JSON.stringify(observed).includes("private-marker"));
  }
  console.log("PASS React 首屏 TDZ、浏览器原生异常、无异常空白和正常基线，保留源码位置与原始产物");
}
if(run==="all"||run==="observation"){
  const game = await buildCase("game", `export default function App(){
    const canvas=useRef(null), active=useRef(false), turn=useRef(false);
    const [status,write]=useState("就绪");
    function start(){
      if(active.current) return;
      active.current=true;
      const start=Date.now();
      const ctx=canvas.current.getContext("2d");
      let x=30,y=30;
      function paint(){
        ctx.clearRect(0,0,300,240);
        ctx.fillRect(220,145,6,6);
        ctx.fillRect(x,y,22,22);
      }
      paint();
      setInterval(()=>{if(turn.current)y+=3;else x+=3;paint()},45);
      requestAnimationFrame(()=>write("运行中"));
      window.addEventListener("keydown",e=>{
        if(e.key==="ArrowDown"&&Date.now()-start<250){turn.current=true;write("已转向")}
      });
    }
    return <main><canvas ref={canvas} width="300" height="240"/>
      <button onClick={start}>运行</button><output>{status}</output>
      <button onClick={()=>{throw new Error("private-marker")}}>异常</button></main>
  }`);
  const timing=plan([click("运行"),wait(180),press("ArrowDown"),wait(540)],
    [check("motion","@canvas",2),check("direction","@canvas",4,"down"),check("equals","@output",4,"已转向")]);
  const plain=await runChecks({...game,plan:timing});
  assert.deepEqual(plain.map(x=>x.status),["passed","passed","passed"],JSON.stringify(plain));
  const observed=await runDebugObservation({...game,plan:timing});
  assert.deepEqual(observed.checks,plain,"诊断探针不得推进时钟或改变轨迹判定");
  const consecutive=plan([click("运行"),wait(180),press("ArrowRight"),press("ArrowDown"),wait(540)],
    [check("motion","@canvas",2),check("direction","@canvas",5,"down")]);
  const next=await runDebugObservation({...game,plan:consecutive});
  assert.deepEqual(next.checks.map(row=>row.status),["passed","passed"],JSON.stringify(next));
  assert.ok(next.evidence.some(row=>row.code==="input"&&row.step===3));
  assert.ok(next.evidence.some(row=>row.code==="input"&&row.step===4));
  const expired=plan([click("运行"),wait(180),observe("@output","prior"),press("ArrowRight"),press("ArrowDown"),wait(540)],
    [check("motion","@canvas",2),check("stable","@output",4,undefined,"prior"),check("direction","@canvas",6,"down")]);
  const generous=await buildCase("game",game.spec.web.tsx.replace("Date.now()-start<250","Date.now()-start<1500"));
  const stale=await runChecks({...generous,plan:expired});
  assert.equal(stale[2].status,"needs_review",JSON.stringify(stale));
  assert.match(stale[2].detail,/输入前无法确认目标方向/);
  console.log("PASS 连续按键保存同一虚拟时刻的轨迹，时钟推进后拒绝沿用未重新采样的方向");
  for(const code of ["input","frame","timer","draw","dom"]) {
    assert.ok(observed.evidence.some(row=>row.code===code&&row.step>0),code+JSON.stringify(observed));
  }
  assert.ok(observed.evidence.some(row=>row.code==="input"&&row.step===3));
  const broken=await runDebugObservation({...game,plan:plan([click("异常")],[check("noError","@page",1)])});
  assert.equal(broken.checks[0].status,"failed");
  assert.ok(broken.evidence.some(row=>row.code==="runtime"&&row.step===1&&row.location?.file==="src/App.tsx"),JSON.stringify(broken));
  assert.ok(!JSON.stringify(broken).includes("private-marker"));
  console.log("PASS 静态干扰下追踪较大目标、及时输入、探针与原断言一致及运行错误定位");
  const random=await buildCase("game",scene().replace("if(dy)y+=4;else x+=4","x=20+Math.random()*90;y=20+Math.random()*90"));
  await verify("随机跳变不能作为运动轨迹",random,plan([wait(900)],[check("motion","@canvas",1)]),["needs_review"]);
}
if(run==="all"||run==="turn"){
  const shuttle = (mode) => `export default function App(){
    const ref=useRef(null),state=useRef({x:26,y:22,down:false,active:false,started:0});
    function begin(){Object.assign(state.current,{x:26,y:22,down:false,active:true,started:Date.now()})}
    useEffect(()=>{
      const ctx=ref.current.getContext("2d"), p=state.current;
      const key=e=>{if(e.key==="ArrowDown"&&p.active&&Date.now()-p.started<${mode==="relocate"?620:340}&&${mode!=="ignore"})p.down=true};
      function draw(){
        if(p.active&&${mode!=="still"}&&(${mode!=="relocate"}||Date.now()-p.started>=145))p.down?p.y+=5:p.x+=5;
        ctx.clearRect(0,0,360,220);ctx.fillStyle="#3d7";ctx.fillRect(p.x,p.y,20,20);
        ctx.fillStyle="#a21";ctx.fillRect(${mode==="noise"?"270-p.x":mode==="relocate"?"p.x===26&&p.y===22?270:230":"230"},138,19,18);
      }
      draw();const t=setInterval(draw,55);window.addEventListener("keydown",key);
      return ()=>{clearInterval(t);window.removeEventListener("keydown",key)};
    },[]);
    return <main><canvas ref={ref} width={360} height={220}/><button onClick={begin}>运行</button>
      <button onClick={()=>state.current.active=false}>暂停</button><button onClick={()=>state.current.active=true}>继续</button>
      <button onClick={${mode==="no-reset"?"()=>{}":"begin"}}>重置</button></main>
  }`;
  const steps = [observe("@canvas","initial"),click("运行"),press("ArrowTurn"),click("暂停"),observe("@canvas","paused"),
    wait(620),click("继续"),click("重置")];
  const checks = [check("motion","@canvas",2),check("direction","@canvas",3,"turn"),
    check("stable","@canvas",6,undefined,"paused"),check("motion","@canvas",7),
    check("restarted","@canvas",8,undefined,"initial"),check("noError","@page",8)];
  const adaptive = plan(steps, checks);
  await verify("同等尺寸静物不挡运动检测，及时转向并保留暂停继续与重置",await buildCase("general",shuttle("ok")),
    adaptive,["passed","passed","passed","passed","passed","passed"]);
  await verify("启动时静物一次重新布局，随后仍能追踪同一移动目标",await buildCase("general",shuttle("relocate")),
    adaptive,["passed","passed","passed","passed","passed","passed"]);
  await verify("原稿持续静止，不能通过启动、输入或恢复检查",await buildCase("general",shuttle("still")),
    adaptive,["failed","failed","needs_review","failed","needs_review","passed"]);
  const noReset=await runChecks({...await buildCase("general",shuttle("no-reset")),plan:adaptive});
  assert.equal(noReset[3].status,"passed");
  assert.equal(noReset[4].status,"failed","持续运动不能冒充返回初始位置");
  const ignored=await runChecks({...await buildCase("general",shuttle("ignore")),plan:adaptive});
  assert.equal(ignored[0].status,"passed");
  assert.equal(ignored[1].status,"failed");
  const noisy=await runChecks({...await buildCase("general",shuttle("noise")),plan:adaptive});
  assert.equal(noisy[0].status,"needs_review");
  assert.notEqual(noisy[1].status,"passed");
  const detached=plan([press("ArrowTurn")],[check("direction","@canvas",1,"turn")]);
  await verify("没有前置真实运动的转向计划被拒绝",await buildCase("general",shuttle("ok")),
    detached,["needs_review"]);
}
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
