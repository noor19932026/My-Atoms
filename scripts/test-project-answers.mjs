// Real model, disposable projects. Check the result and verify that answering stays read-only.
import assert from "node:assert/strict";
import { local } from "./p06-local.mjs";

assert.ok(process.argv.includes("--live"));
await local(async ({author, meter, env}) => {
  const {fixture, api} = author();
  const cases = [
    ["tool", "当前这个项目字符数是怎么计算的？请按代码解释，不修改。",
      'const [value,setValue]=useState(""); return <main><textarea value={value} onChange={e=>setValue(e.target.value)}/><output>{value.length}</output></main>',
      /length|长度/],
    ["site", "当前网站文章只展示哪些？请根据代码解释筛选条件，先不改。",
      'const posts=[{title:"甲",published:true},{title:"乙",published:false}];return <main>{posts.filter(p=>p.published).map(p=><p key={p.title}>{p.title}</p>)}</main>',
      /published|已发布/],
    ["game", "当前游戏每次点击后分数是怎么计算的？只看代码。",
      'const [score,setScore]=useState(1);return <main><output>{score}</output><button onClick={()=>setScore(score*3)}>前进</button></main>',
      /3|三倍/],
    ["general", "按当前代码，输出的名字是如何选出来的？只解释。",
      'const names=["小明","安妮"]; const [index,setIndex]=useState(0); return <main><button onClick={()=>setIndex(1)}>切换</button><output>{names[index]}</output></main>',
      /index|索引|下标/],
    ["data", "当前图书模块的备注是必填还是选填？请核实字段定义，不要改。", null, /必填/],
  ];
  const failed=[];
  for (const [kind,prompt,body,pattern] of cases) {
    const item=await fixture(kind,body?[kind+" 项目",prompt,"export default function App(){"+body+"}"]:undefined);
    const baseVersionId=item.saved.draftVersionId;
    const before=meter.length;
    const path="projects/"+item.scope.pid;
    const data=await api(path+"/runs",{requestId:"answer_"+kind,prompt,baseVersionId,view:{kind:"draft",ref:baseVersionId}});
    const answer=data.exchange?.text ?? "";
    console.log(kind,meter.length-before,answer.slice(0,220));
    if (!pattern.test(answer) || /依据不足|无法核实|找不到可支持/.test(answer)) failed.push(kind);
    assert.equal(env.store.listVersions(item.scope.pid).length,1);
    assert.equal(env.store.pendingReview(item.scope.pid),null);
  }
  assert.deepEqual(failed,[]);
  console.log("PASS 五类应用的真实只读问答与版本隔离");
});
