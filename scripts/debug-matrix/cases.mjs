// 执行器专用隔离夹具。三态只改变被测实现，所有目标、步骤与断言均在运行之前指定。
export const variants = ["broken", "ineffective", "control"];

const click = target => ({ action: "click", target });
const fill = (target, value) => ({ action: "fill", target, value });
const wait = ms => ({ action: "wait", ms });
const observe = (target, as) => ({ action: "observe", target, as });
const reload = { action: "reload" };
const check = (role, after, assertion, target, expected, from) => ({
  role, after, assert: assertion, target, ...(expected !== undefined && { expected }),
  ...(from && { from }), required: true,
});
const goal = (...args) => check("goal", ...args);
const keep = (...args) => check("regression", ...args);
const content = (after, text) => goal(after, "contains", "@page", text);
const remains = (after, text) => keep(after, "contains", "@page", text);

export const cases = [
  {
    id: "drift", kind: "game", title: "浮标位移", goal: "启动后浮标持续向右移动，停泊仍可用",
    steps: [observe("@canvas", "dock"), click("放航"), wait(720), click("停泊")],
    checks: [goal(3, "motion", "@canvas", undefined, "dock"),
      goal(3, "direction", "@canvas", "right", "dock"), remains(4, "靠岸中")],
    source: (ok, decoy) => `
      const [sail,setSail]=useState(false);
      const ref=useRef(null);
      useEffect(()=>{
        const ctx=ref.current.getContext("2d");
        let x=40, t=0;
        function draw(){
          ctx.fillStyle=${decoy ? 't++ % 2 ? "#203048" : "#22334a"' : '"#203048"'};
          ctx.fillRect(0,0,320,150);
          ctx.fillStyle="#eab76a";ctx.fillRect(x,75,22,22);
          if (sail) x=Math.min(283,x+${ok ? 3 : 0});
        }
        draw();const h=setInterval(draw,32);return ()=>clearInterval(h);
      },[sail]);
      return <><canvas ref={ref} width="320" height="150"/><div>{sail?"航行中":"靠岸中"}</div>
        <button onClick={()=>setSail(true)}>放航</button><button onClick={()=>setSail(false)}>停泊</button></>;`,
  },
  {
    id: "turn", kind: "game", title: "轮流取石", goal: "空选不消耗回合，取一粒才轮换，允许重开",
    steps: [click("空选"), click("取一粒"), click("重开")],
    checks: [goal(1,"equals","@output","蓝方 · 余五"),keep(2,"equals","@output","橙方 · 余四"),
      keep(3,"equals","@output","蓝方 · 余五")],
    source: (ok, decoy) => `
      const [n,set]=useState(0);
      return <><output>{n?"橙方 · 余四":"蓝方 · 余五"}</output>
        <button onClick={()=>set(${ok ? 0 : 1})}>空选</button>
        <button onClick={()=>set(1)}>取一粒</button><button onClick={()=>set(0)}>重开</button>
        ${decoy ? "<aside>每次仅能取一粒</aside>" : ""}</>;`,
  },
  {
    id: "archive", kind: "site", title: "展厅导航", mobile: true, goal: "深入二级展厅后能读到策展正文，返回入口",
    steps: [click("常设馆"), click("纸艺区"), click("回到入口")],
    checks: [content(2,"纤维与日光共同记录了一座城"),remains(3,"本周展览索引")],
    source: (ok, decoy) => `
      const [at,set]=useState(0);
      return <><nav>{at===0?<button onClick={()=>set(1)}>常设馆</button>:at===1?
        <button onClick={()=>set(2)}>纸艺区</button>:<button onClick={()=>set(0)}>回到入口</button>}</nav>
        <aside>{["/","/exhibits","/exhibits/paper"][at]}</aside>
        <article>{at===0?"本周展览索引":at===2 && ${ok}?"纤维与日光共同记录了一座城":"常设馆导览"}</article>
        ${decoy ? "<i>导览更新</i>" : ""}</>;`,
  },
  {
    id: "shelf", kind: "site", title: "书架筛选", goal: "类别筛选改变列表内容，详情关闭后仍保留筛选",
    steps: [click("游记"), click("查看北岛"), click("收起详情"), click("全部作品")],
    checks: [goal(1,"count","@row","1"),remains(2,"冬季渡船纪事"),keep(3,"count","@row","1"),
      keep(4,"count","@row","2")],
    source: (ok, decoy) => `
      const [travel,select]=useState(false),[detail,showDetail]=useState(false);
      return <><button aria-pressed={travel} onClick={()=>select(true)}>游记</button>
        <button onClick={()=>select(false)}>全部作品</button>
        <table><tbody><tr><td><button onClick={()=>showDetail(true)}>查看北岛</button></td></tr>
        {(!travel || ${!ok})&&<tr><td>烘焙笔记</td></tr>}</tbody></table>
        {detail&&<section>冬季渡船纪事<button onClick={()=>showDetail(false)}>收起详情</button></section>}
        ${decoy ? '<span>{travel?"已筛选":"未筛选"}</span>' : ""}</>;`,
  },
  {
    id: "countdown", kind: "tool", title: "分段倒计时", goal: "读数多次递减，冻结后不变，继续后重启变化",
    steps: [click("开始计时"),observe("@output","a"),wait(860),click("冻结"),observe("@output","b"),
      wait(500),click("继续计时"),observe("@output","c"),wait(860)],
    checks: [goal(3,"progress","@output",undefined,"a"),keep(6,"stable","@output",undefined,"b"),
      keep(9,"progress","@output",undefined,"c")],
    source: (ok, decoy) => `
      const [active,set]=useState(false),[ticks,step]=useState(95);
      useEffect(()=>{ if(!active)return; const h=setInterval(()=>step(t=>t-1),140);
        return ()=>clearInterval(h); },[active]);
      return <><output>{${ok ? "ticks" : 95}}</output><button onClick={()=>set(true)}>开始计时</button>
        <button onClick={()=>set(false)}>冻结</button><button onClick={()=>set(true)}>继续计时</button>
        ${decoy ? '<small>{ticks%2?"更新中":"正在计时"}</small>' : ""}</>;`,
  },
  {
    id: "length", kind: "tool", title: "英寸转厘米", mobile: true, goal: "连续换算新输入，空值清空结果后可以纠正",
    steps: [fill("英寸","5"), click("换算"),fill("英寸","8.5"),click("换算"),
      ...["Home", "Delete", "Delete", "Delete"].map(value => ({action:"press", target:"英寸", value})),click("换算"),fill("英寸","2"),click("换算")],
    checks: [keep(2,"equals","@output","12.70 cm"),goal(4,"equals","@output","21.59 cm"),
      keep(9,"equals","@output","请填长度"),keep(11,"equals","@output","5.08 cm")],
    source: (ok, decoy) => `
      const [input,set]=useState(""),[out,show]=useState("");
      const convert=()=>show(!input?"请填长度":${ok ? "" : 'out.endsWith("cm")?out:'}(Number(input)*2.54).toFixed(2)+" cm");
      return <><input aria-label="英寸" value={input} onChange={e=>set(e.target.value)}/>
        <button onClick={convert}>换算</button><output>{out}</output>
        ${decoy ? '<div>最近输入 {input}</div>' : ""}</>;`,
  },
  {
    id: "revision", kind: "data", title: "标本表单", goal: "保存后可读回，编辑跨刷新保留，删除后不再出现",
    steps: [click("入册"),fill("标本名","冷杉七号"),click("入册"),wait(350),reload,wait(320),
      fill("标本名","垂柳九号"),click("改名"),wait(300),reload,wait(320),click("移除")],
    checks: [keep(1,"contains","@page","名称必填"),goal(6,"persisted","@list","冷杉七号"),
      keep(11,"persisted","@list","垂柳九号"),keep(12,"absent","@list","垂柳九号")],
    collections: [collection("specimens","标本")],
    source: (ok, decoy) => `
      const [s,set]=useState(""),[rows,show]=useState([]),[note,say]=useState("");
      async function read(){show(await db.list("specimens"))}
      useEffect(()=>{read()},[]);
      async function add(){
        if(!s){say("名称必填");return}
        ${ok ? 'await db.create("specimens",{name:s});await read();' : 'show([{id:"local",data:{name:s}}]);'}
        say("${decoy ? "已同步" : "已登记"}");
      }
      async function change(){if(rows[0]){await db.update("specimens",rows[0].id,{name:s});await read()}}
      async function remove(){if(rows[0]){await db.remove("specimens",rows[0].id);await read()}}
      return <><input aria-label="标本名" value={s} onChange={e=>set(e.target.value)}/>
        <button onClick={add}>入册</button><button onClick={change}>改名</button><button onClick={remove}>移除</button>
        <p>{note}</p><ul>{rows.map(r=><li key={r.id}>{r.data.name}</li>)}</ul></>;`,
  },
  {
    id: "relation", kind: "data", title: "站点与测点", goal: "改名只作用在所选站点，关联查询能找到原测点",
    collections: [collection("stations","站点"),collection("meters","测点",true)],
    steps: [click("建立站点"),wait(600), click("调整甲站"),wait(400),reload,wait(400), click("查询乙站"),wait(350)],
    checks: [keep(2,"persisted","@list","松林乙站"),keep(6,"persisted","@list","新甲站"),
      goal(6,"persisted","@list","松林乙站"),keep(8,"contains","@page","露水测点")],
    source: (ok, decoy) => `
      const [rows,show]=useState([]),[found,display]=useState("");
      async function read(){show(await db.list("stations"))}
      useEffect(()=>{read()},[]);
      async function create(){
        await db.create("stations",{name:"山谷甲站"});
        await db.create("stations",{name:"松林乙站"});
        const site=(await db.list("stations")).find(r=>r.data.name==="松林乙站");
        await db.create("meters",{name:"露水测点",station:site.id}); await read();
      }
      async function rename(){
        for(const r of rows) if(${ok ? 'r.data.name==="山谷甲站"' : 'true'}) await db.update("stations",r.id,{name:"新甲站"});
        await read();
      }
      async function query(){
        const site=rows.find(r=>r.data.name==="松林乙站");
        const linked=(await db.list("meters")).filter(r=>r.data.station===site?.id);
        display(linked.map(r=>r.data.name).join("、"));
      }
      return <><button onClick={create}>建立站点</button><button onClick={rename}>调整甲站</button>
        <button onClick={query}>查询乙站</button><p>{found}</p>
        <ul>{rows.map(r=><li key={r.id}>{r.data.name}</li>)}</ul>
        ${decoy ? "<p>站点编辑完成</p>" : ""}</>;`,
  },
  {
    id: "caption", kind: "general", title: "字幕校对", goal: "编辑后预览采用新正文，撤回可还原",
    steps: [fill("字幕正文","晴日缓行"),click("送往屏幕"),click("撤回")],
    checks: [goal(2,"equals","@output","晴日缓行"),keep(3,"equals","@output","序幕")],
    source: (ok, decoy) => `
      const [draft,type]=useState(""),[applied,set]=useState(false);
      return <><textarea aria-label="字幕正文" value={draft} onChange={e=>type(e.target.value)}/>
        <button onClick={()=>set(true)}>送往屏幕</button><button onClick={()=>set(false)}>撤回</button>
        <output>{applied && ${ok}?draft:"序幕"}</output>
        ${decoy ? '<span>{applied?"新字幕已送达":"准备"}</span>' : ""}</>;`,
  },
  {
    id: "route", kind: "general", title: "行程编排", mobile: true, goal: "从复核页返回再前进，保留已选站点，重新编排后恢复空状态",
    steps: [click("选取东岸"),click("复核行程"),click("返回编辑"),click("复核行程"),click("全部清空")],
    checks: [keep(2,"equals","@output","东岸码头"),goal(4,"equals","@output","东岸码头"),
      keep(5,"equals","@output","尚未编排")],
    source: (ok, decoy) => `
      const [step,go]=useState(false),[port,set]=useState("");
      return <>{step?<button onClick={()=>{go(false);${ok ? "" : 'set("")'}}}>返回编辑</button>:
        <><button onClick={()=>set("东岸码头")}>选取东岸</button><button onClick={()=>go(true)}>复核行程</button></>}
        <button onClick={()=>{go(false);set("")}}>全部清空</button><output>{port||"尚未编排"}</output>
        ${decoy ? '<div>{step?"第 2 步":"第 1 步"}</div>' : ""}</>;`,
  },
];

function collection(name, label, linked = false) {
  const fields = [{ name: "name", label: "名称", type: "text", required: true }];
  if (linked) fields.push({ name: "station", label: "所属站点", type: "text", required: true });
  return { name, label, fields };
}

export function fixture(item, variant) {
  const css = "body{margin:0;font:16px system-ui}main{padding:16px}button,textarea,input{padding:8px;margin:4px;max-width:88%}output,canvas{display:block;margin:8px 0}";
  const data = item.kind === "data";
  const tsx = 'import React,{useState,useEffect,useRef} from "react";\n' +
    (data ? 'import {db} from "./db";\n' : "") +
    "export default function App(){" + item.source(variant === "control", variant === "ineffective") + "}";
  const spec = { appName: item.title, tagline: item.goal, accent:"#296199", collections: item.collections ?? [], pages: [] };
  if (data) spec.pages = item.collections.map(c => ({ kind:"list", id:c.name, collection:c.name, title:c.label }));
  else spec.web = { kind:item.kind, title:item.title, summary:item.goal, accent:spec.accent, tsx, css };
  return { spec, tsx, css };
}
