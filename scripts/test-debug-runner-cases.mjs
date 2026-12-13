// 验收夹具只有构建输入。每行同一冻结场景独立运行故障版、无效改动版及正常版。
export function scenarios({ click, wait, observe, fill, press, check, plan, scene, add }) {
  const text = (trigger,target,expected) => plan([click(trigger)], [check("equals",target,1,expected)]);
  const form = [click("@button:2"),click("+ 新增事项"),fill("名称","A17"),click("保存")];
  return [
    ["game","画布持续移动",scene(true),["active.current&&true","active.current&&false"],
      plan([wait(800)],[check("motion","@canvas",1)])],
    ["game","触摸切换回合",`export default function App(){const [turn,go]=useState(0);
      return <main><button onPointerDown={()=>go(turn+1)}>切换</button><output>{turn}</output></main>}`,
      ["turn+1","turn+0"],plan([{action:"tap",target:"切换",value:"25,50"}],[check("equals","@output",1,"1")],"mobile")],
    ["site","导航与返回",`export default function App(){const [tab,set]=useState(false);
      return <main><button onClick={()=>set(true)}>展开</button><button onClick={()=>set(false)}>返回</button>
      <output>{tab?"正文":"简介"}</output></main>}`,["set(true)","set(false)"],
      plan([click("展开"),click("返回")],[check("equals","@output",1,"正文"),check("equals","@output",2,"简介")])],
    ["site","列表筛选",`export default function App(){const [filter,set]=useState(false);
      return <main><button aria-pressed={filter} onClick={()=>set(!filter)}>筛选</button>
      <ul><li>红</li>{!filter&&<li>蓝</li>}</ul></main>}`,["!filter&&","true&&"],
      plan([click("筛选")],[check("count","@row",1,"1")])],
    ["tool","单位换算",add,["Number(num)*2","Number(num)*1"],
      plan([fill("数量","2.5"),press("Enter","数量")],[check("equals","@output",2,(2.5*2).toFixed(2))])],
    ["tool","周期读数",`export default function App(){const [v,set]=useState(30);
      useEffect(()=>{const t=setInterval(()=>set(x=>x-1),500);return()=>clearInterval(t)},[]);
      return <output>{v}</output>}`,["x-1","x-0"],plan([wait(1800)],[check("progress","@output",1)])],
    ["general","编辑预览",`export default function App(){const [v,set]=useState("初稿");
      return <main><textarea onChange={e=>set(e.target.value)}></textarea><output>{v}</output></main>}`,
      ["{v}","{\"初稿\"}"],plan([observe("@output","old"),fill("@input:1","定稿")],
        [check("changed","@output",2,undefined,"old"),check("contains","@output",2,"定稿")])],
    ["general","返回步骤",`export default function App(){const [v,set]=useState("");const [done,toggle]=useState(false);
      return <main>{!done&&<input value={v} onChange={e=>set(e.target.value)}/>}
      <button onClick={()=>toggle(!done)}>切换</button></main>}`,["()=>toggle(!done)","()=>{toggle(!done);set('')}"],
      plan([fill("@input:1","已录入"),click("切换"),click("切换")],[check("equals","@input:1",3,"已录入")])],
    ["data","保存并重新读回",null,["await create(payload)","setFormError('已保存')"],
      plan([...form,{action:"reload"},click("@button:2")],[check("persisted","@row",6,"A17")])],
    ["data","查询结果",null,["String(row.data[f.name] ?? \"\").toLowerCase().includes(query.trim().toLowerCase())","true"],
      plan([...form,fill("搜索记录","不存在")],[check("count","@row",5,"0"),check("visible","没有匹配的记录",5)])],
  ];
}
