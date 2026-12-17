"use client";
import { useEffect, useRef, useState } from "react";
type Step = { seq:number; text:string; at:number; ms?:number };
type Packet = { steps:Step[]; started:number; cursor:number; done:boolean };

export function TurnHistory({url,target}:{url:string;target:string}) {
  const [items,setItems] = useState<Step[]>();
  const [issue,setIssue] = useState("");
  const fetching = useRef(false);
  async function read(){
    if (fetching.current || items) return;
    fetching.current=true;
    setIssue("");
    try {
      const lines:Step[]=[];
      let cursor=0;
      do {
        const res=await fetch(url+"/progress?once=1&ref="+encodeURIComponent(target)+"&after="+cursor,
          {cache:"no-store",signal:AbortSignal.timeout(6000)});
        if (!res.ok) throw Error();
        const data:Packet|null=await res.json();
        if (!data || data.cursor<=cursor) break;
        lines.push(...data.steps);
        cursor=data.cursor;
        if (data.done) break;
      } while (lines.length<500);
      setItems(lines);
    } catch {setIssue("进度暂时不可用，收起后可重新读取。");}
    finally { fetching.current=false; }
  }
  return <details className="turn-history" onToggle={e=>{if(e.currentTarget.open)void read();}}>
    <summary>查看处理过程</summary>
    {issue || (!items ? "读取中…" : !items.length ? "没有可回看的步骤" :
      <ol>{items.map(item=><li key={item.seq}>{item.text}{item.ms!=null && <small> · {(item.ms/1000).toFixed(1)} 秒</small>}</li>)}</ol>)}
  </details>;
}

export default function TurnProgress({ url, target, sync }: {url:string; target:string; sync?:()=>void}) {
  const [steps, setSteps] = useState<Step[]>([]);
  const [start, setStart] = useState(Date.now);
  const [clock, setClock] = useState(Date.now);
  const [state, setState] = useState("正在提交");
  const [done, setDone] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(sync);
  latest.current = sync;
  useEffect(() => {
    let closed = false, after = 0, timer:ReturnType<typeof setTimeout> | undefined;
    const path = url+"/progress?ref="+encodeURIComponent(target);
    const tick = setInterval(() => setClock(Date.now()),1000);
    let stream:EventSource | undefined;
    const close = () => { closed=true; stream?.close(); clearInterval(tick); clearTimeout(timer); };
    function receive(data:Packet) {
      if (closed) return;
      setStart(data.started);
      setState("服务端已受理");
      after = data.cursor;
      setSteps(old => [...old,...data.steps.filter(s => s.seq>(old.at(-1)?.seq ?? 0))].slice(-60));
      if (data.done) { close(); setDone(true); latest.current?.(); }
    }
    async function poll() {
      if (closed) return;
      try {
        const r = await fetch(path+"&once=1&after="+after,{cache:"no-store",signal:AbortSignal.timeout(6000)});
        if (!r.ok) throw Error();
        const data = await r.json();
        if (data) receive(data);
      } catch { if (!closed) setState("进度连接中断，正在重连"); }
      if (!closed) timer = setTimeout(poll,1500);
    }
    if (typeof EventSource === "undefined") void poll();
    else {
      stream = new EventSource(path);
      stream.onmessage = e => receive(JSON.parse(e.data));
      stream.onerror = () => { stream?.close(); if (!closed) void poll(); };
      // An intermediary may buffer the event stream without closing it.
      timer = setTimeout(() => { if (!after && !closed) { stream?.close(); void poll(); } },4500);
    }
    return close;
  },[url,target]);
  useEffect(() => {
    const el = box.current;
    const panel = el?.closest(".panel-body");
    if (el && panel && panel.scrollHeight-panel.scrollTop-panel.clientHeight<210)
      el.scrollIntoView({block:"nearest"});
  },[steps]);
  if (done) return null;
  const elapsed = Math.max(0,Math.floor((clock-start)/1000));
  return <div className="turn-progress" ref={box} data-turn-progress="">
    <div><strong>{state}</strong><time>{elapsed} 秒</time></div>
    <p role="status">{steps.at(-1)?.text ?? "正在等待任务进度"}</p>
    {steps.length>1 && <details><summary>查看已执行的 {steps.length} 个步骤</summary>
      <ol>{steps.map(item=><li key={item.seq}>{item.text}{item.ms != null && <small> · {(item.ms/1000).toFixed(1)} 秒</small>}</li>)}</ol>
    </details>}
  </div>;
}
