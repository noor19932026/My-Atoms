"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { appPath } from "@/lib/app-path";
import type { report } from "@/lib/operations/report";

type Overview = ReturnType<typeof report>;
type Row=Record<string,unknown>;
const api=appPath("/api/admin");
const sections=["运营概览","访客与项目","模型用量","任务与异常","邀请码","系统与审计"];
const names:Record<string,string>={home:"首页",workspace:"工作台",published:"访问作品",resources:"社区",other:"其他",
  login:"管理员登录",denied:"登录拒绝",logout:"退出",issued:"生成邀请码",revoked:"撤销邀请码",redeemed:"兑换邀请码"};
const num=(n:unknown)=>n==null?"—":Number(n).toLocaleString("zh-CN");
const time=(t:unknown)=>t?new Date(Number(t)).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}):"—";
const seconds=(ms:unknown)=>ms==null?"—":(Number(ms)/1000).toFixed(1)+" 秒";
const size=(n:number)=>n>=1073741824?(n/1073741824).toFixed(1)+" GB":(n/1048576).toFixed(1)+" MB";
function table(title:string,head:string[],rows:ReactNode[][],note?:string) {
  return <section className="ops-table"><h2>{title}<small>{rows.length} 条</small></h2>{note&&<p>{note}</p>}
    {rows.length?<div><table><thead><tr>{head.map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r,i)=><tr key={i}>{r.map((cell,j)=><td key={j}>{cell}</td>)}</tr>)}</tbody></table></div>:
      <div className="ops-empty">所选范围内没有记录</div>}</section>;
}
function stats(pairs:[string,ReactNode][]) {
  return <div className="ops-stats">{pairs.map(([k,v])=><div key={k}><span>{k}</span><b>{v}</b></div>)}</div>;
}
function Chart({data}:{data:Overview}) {
  const count=data.days===1?24:data.days;
  const duration=data.days*86400000/count;
  const list=Array.from({length:count},(_,i)=>{
    const item=data.traffic.find(r=>Number(r.bucket)===i);
    const start=data.now-duration*(count-i);
    return {views:Number(item?.hits??0),users:Number(item?.people??0),label:time(start).slice(0,11)};
  });
  const peak=Math.max(1,...list.map(row=>row.views));
  return <section className="ops-chart"><h2>访问趋势 <small>每{data.days===1?"小时":"24 小时"}汇总</small></h2>
    <p><i/>浏览量 <i/>独立浏览器</p>
    <div className="ops-bars">{list.map((point,i)=><div key={i}
      title={point.label+" 起 · 浏览 "+point.views+" · 浏览器 "+point.users}>
      <span style={{height:point.views/peak*100+"%"}}/><span style={{height:point.users/peak*100+"%"}}/>
    </div>)}</div><footer><span>{list[0].label}</span><span>峰值 {num(peak===1&&!data.views?0:peak)}</span><span>现在</span></footer>
  </section>;
}
function Panels({data,tab,open,change}:{data:Overview;tab:number;open:(id:string)=>void;change:(body:Row)=>Promise<void>}) {
  const [days,setDays]=useState(7),[quota,setQuota]=useState(1);
  const [active,setActive]=useState(false);
  const models=data.models as Row[];
  const sum=(field:string)=>models.reduce((n,item)=>n+Number(item[field]??0),0);
  const host=data.host;
  const rates=models.length && models.every(m=>m.cost!=null);
  switch (tab) {
    case 0:return <>
      {stats([["页面浏览",num(data.views)],["独立浏览器",num(data.visitors)],["模型请求",num(sum("calls"))],["全部项目",num(data.total)]])}
      <div className="ops-grid"><Chart data={data}/><section className="ops-split"><h2>访问分布</h2>
        {data.pages.length===0 && <p>尚无访问记录</p>}{data.pages.map(row=><div key={String(row.page)}>
          <span>{names[String(row.page)]} <b>{num(row.n)}</b></span>
          <meter value={Number(row.n)} max={Math.max(data.views,1)}/></div>)}</section></div>
      <h2>对话完成耗时</h2>
      {stats([["中位数 P50",seconds(data.p50)],["P95",seconds(data.p95)],["完成样本",num(data.samples)],["15 分钟活跃浏览器",num(data.online)]])}
      {table("工作台消息结果",["状态","消息数"],data.outcomes.map(r=>[String(r.label),num(r.n)]))}
      <p>按项目工作台已结束的消息计算，含失败。统计从服务端受理至返回结果或后台任务结束的时间，不含人工确认。</p>
    </>;
    case 1:return <>
      {table("访问记录",["浏览器标识","浏览次数","访问项目","曾获编辑权限","最近访问","作者标识"],data.users.map(r=>[
        String(r.device),num(r.hits),num(r.projects),r.editor?"是":"—",time(r.last),data.shared?"共享演示":String(r.owner??"—")]),
        "按匿名浏览器聚合，浏览器标识不代表实名账号。最多显示最近 200 个。")}
      {table("项目目录",["项目","作者标识","版本","发布次数","期间访问","累计对话轮次","累计请求","最近对话"],data.projects.map(r=>[
        String(r.title??"未命名"),data.shared?"共享演示":String(r.owner),num(r.versions),num(r.publications),num(r.publishedViews),num(r.turns),num(r.requests),time(r.last)]),
        "全站项目，按最近对话排序，最多显示 200 个。")}
    </>;
    case 2:return <>
      {stats([["模型请求",num(sum("calls"))],["输入 Token",num(sum("input"))],["输出 Token",num(sum("output"))],
        ["估算费用",rates?"¥"+sum("cost").toFixed(4):"—"]])}
      {table("按模型和调用阶段",["模型","阶段","请求","输入","输出","缺报","请求异常","费用估算"],models.map(r=>[
        String(r.model),String(r.stage),num(r.calls),num(r.input),num(r.output),num(r.missing),num(r.errors),
        r.cost==null?"—":"¥"+Number(r.cost).toFixed(5)]),
        "缺报时仅合计已知 Token。未配置单价或有缺报时不估算总费用。阶段次数不等于独立 Agent 数量。")}
    </>;
    case 3:return <>
      {table("开发任务",["类型","项目标识","状态","心跳或到期时间"],data.active.map(r=>[
        String(r.kind),String(r.project),String(r.status),time(r.at)]))}
      {table("异常与中止事件",["阶段","事件","次数","最近一次"],data.notices.map(r=>[
        String(r.stage),String(r.outcome),num(r.n),time(r.last)]),"包含重试前的中间异常。")}
      {table("最近执行记录",["开始","分流","请求数","异常事件","最新节点","操作"],data.attempts.map(r=>[
        time(r.started),String(r.route??"—"),num(r.calls),num(r.errors),String(r.latest),
        <button key={String(r.turn)} onClick={()=>open(String(r.turn))}>查看过程 ↗</button>]),"最近 200 轮。仅显示阶段和计量。")}
    </>;
    case 4:return <>
      {data.inviteRequired?<form className="ops-issue" onSubmit={async e=>{
        e.preventDefault(); if(active)return;
        setActive(true);try{await change({action:"issue",days,quota});}finally{setActive(false);}
      }}><label>有效天数<input type="number" min={1} max={365} required value={days} onChange={e=>setDays(e.target.valueAsNumber||0)}/></label>
        <label>可兑换次数<input type="number" min={1} max={10000} required value={quota} onChange={e=>setQuota(e.target.valueAsNumber||0)}/></label>
        <button className="ops-primary" disabled={active}>生成邀请码</button></form>:<p>本实例未启用邀请码，无法生成。</p>}
      {table("后台签发记录",["尾号","生成时间","已兑换 / 限额","有效期至","状态","操作"],data.invites.map(r=>[
        String(r.label),time(r.created),num(r.uses)+" / "+num(r.quota),time(r.expires),
        r.disabled?"已撤销":Number(r.expires)<=data.now?"过期":r.uses===r.quota?"已用完":"有效",
        r.disabled?"—":<button key={String(r.id)} onClick={()=>{if(confirm("撤销后，使用此码的已有编辑会话也会失效。确认撤销？"))
          void change({action:"disable",id:r.id});}}>撤销</button>]),"这里仅管理后台签发的邀请码。服务器配置中的固定码继续由配置文件管理。")}
    </>;
    default:return <>
      {stats([["开发名额",data.active.length+" / "+(host.concurrency??"不限")],["浏览器名额",host.browser.active+" / "+host.browser.limit],
        ["进程内存",size(host.rss)],["可用磁盘",size(host.disk)]])}
      {table("实例状态",["逻辑处理器","可用 / 总内存","数据库主文件","运行时间"],[[host.cores,size(host.free)+" / "+size(host.memory),size(host.db),Math.floor(host.uptime/60)+" 分钟"]])}
      {table("管理操作",["时间","操作","对象"],data.audit.map(r=>[time(r.at),names[String(r.event)]??String(r.event),String(r.subject||"—")]))}
    </>;
  }
}

export default function Console(){
  const [data,setData]=useState<Overview>();
  const [tab,select]=useState(0),[days,range]=useState(7);
  const [error,warn]=useState(""),[code,reveal]=useState("");
  const [pending,wait]=useState(false);
  const [rows,show]=useState<(string|number|null)[][]>();
  const dialog=useRef<HTMLDialogElement>(null);
  const generation=useRef(0);
  async function load(body?:Row,period=days){
    const nonce=++generation.current;
    wait(true);warn("");
    try{
      if(body){
        const r=await fetch(api,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
        const result=await r.json();
        if(!r.ok) {if(r.status===401)setData(undefined);throw Error(result.error);}
        if(body.action==="logout"){setData(undefined);show(undefined);reveal("");return;}
        if(result.code)reveal(result.code);
      }
      const r=await fetch(api+"?days="+period,{cache:"no-store"});
      if(nonce!==generation.current)return;
      if(r.status===401){setData(undefined);reveal("");return;}
      if(!r.ok)throw Error("数据暂不可用");
      setData(await r.json());range(period);
    }catch(err){if(nonce===generation.current)warn(err instanceof Error?err.message:"请求失败");}
    finally{if(nonce===generation.current)wait(false);}
  }
  useEffect(()=>{ void load(); },[]);
  async function open(turn:string){
    try{
      const r=await fetch(api+"?turn="+encodeURIComponent(turn),{cache:"no-store"});
      if(!r.ok)throw Error();
      show((await r.json()).events);dialog.current?.showModal();
    }catch{warn("未能读取记录，请刷新后重试。");}
  }
  if(!data)return <main className="ops ops-login"><form onSubmit={e=>{
    e.preventDefault();const input=e.currentTarget.elements.namedItem("key") as HTMLInputElement;
    void load({action:"login",key:input.value.trim()});input.value="";
  }}><div className="ops-logo">A<span> / 运营</span></div><h1>管理后台</h1>
    <label>管理员密钥<input type="password" name="key" autoComplete="current-password" required/></label>
    {error&&<p role="alert">{error}</p>}<button className="ops-primary" disabled={pending}>登录</button></form></main>;
  return <main className="ops"><aside><div className="ops-logo">A<span> / Atoms Mini</span></div>
    <nav>{sections.map((title,i)=><button key={title} aria-current={tab===i?"page":undefined}
      onClick={()=>{select(i);reveal("");}}><small>0{i+1}</small>{title}</button>)}</nav>
    <button disabled={pending} onClick={()=>void load({action:"logout"})}>退出登录</button></aside>
    <article><header><div><small>管理后台 · {time(data.now)} 更新</small><h1>{sections[tab]}</h1></div>
      <div><select aria-label="统计范围" value={days} disabled={pending} onChange={e=>void load(undefined,Number(e.target.value))}>
        <option value={1}>最近 24 小时</option><option value={7}>最近 7 天</option><option value={30}>最近 30 天</option>
      </select><button disabled={pending} onClick={()=>void load()}>{pending?"读取中":"刷新"}</button></div></header>
      {error&&<p role="alert">{error}</p>}
      {code&&<div className="ops-code">仅本次显示，请立即保存 <code>{code}</code><button onClick={()=>reveal("")}>收起</button></div>}
      <Panels data={data} tab={tab} change={load} open={open}/>
      <dialog ref={dialog}><button onClick={()=>dialog.current?.close()}>关闭</button>
        {table("执行过程",["时间","阶段","结果","说明","HTTP","耗时"],(rows??[]).map(([at,stage,outcome,label,http,ms])=>
          [time(at),stage,outcome,label,http??"—",seconds(ms)]))}</dialog>
    </article></main>;
}
