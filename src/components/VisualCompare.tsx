"use client";
import { useEffect,useRef,useState } from "react";
import StudioDialog from "./StudioDialog";
import styles from "./VisualCheck.module.css";
import { TurnUsageDetails } from "./MessageFooter";
import type { TurnUsage } from "@/lib/usage-types";

type Comparison={ before:string; after:string; observed:string; remaining:string; usage?:TurnUsage };
export default function VisualCompare({url,versionId,proposalId,disabled}:{url:string;versionId:string;proposalId:string;disabled:boolean}) {
  const [open,setOpen]=useState(false);
  const [viewport,choose]=useState("desktop");
  const [busy,wait]=useState(false);
  const [result,show]=useState<Comparison>();
  const [error,warn]=useState("");
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  function close() { request.current?.abort();request.current=null;setOpen(false);show(undefined);warn("");wait(false); }
  async function compare() {
    if (request.current || disabled) return;
    const controller=new AbortController();
    request.current=controller;
    wait(true);warn("");
    try {
      const res=await fetch(url+"/visual/compare",{method:"POST",signal:controller.signal,
        headers:{"Content-Type":"application/json"},body:JSON.stringify({versionId,proposalId,viewport,imageConsent:true})});
      const data=await res.json();
      if (!res.ok) throw Error(data.error);
      if (!controller.signal.aborted) show(data);
    } catch (e) { if (!controller.signal.aborted) warn(e instanceof Error?e.message:"对比失败"); }
    finally { if(request.current===controller){request.current=null;wait(false);} }
  }
  return <>
    <button className="btn btn-sm" disabled={disabled} onClick={()=>setOpen(true)}>对比修改前后截图</button>
    {open && <StudioDialog title="视觉对比" close={close}>
      <div className={styles.compare}>
        <div className={styles.choices}>
          {["desktop","mobile"].map(v=><button className="btn" key={v} disabled={busy || viewport===v}
            onClick={()=>{choose(v);show(undefined);warn("");}}>{v==="desktop"?"桌面":"手机"}</button>)}
        </div>
        <p>在同一视口重新打开原稿和候选。点击对比会将两张脱敏首屏及需求发送给视觉模型。视觉意见不替代交互验收，不会应用修改。</p>
        {!result && <button className="btn btn-primary" disabled={busy || disabled} onClick={compare}>{busy?"正在截图并核对差异…":"同意并对比"}</button>}
        {error&&<p role="alert">{error}</p>}
        {result&&<>
          <div className={styles.pair}>{[result.before,result.after].map((src,i)=><figure key={i}>
            <figcaption>{i?"待确认候选":"当前草稿"}</figcaption><img alt={i?"修改后":"修改前"} src={src}/></figure>)}</div>
          <p>{result.observed}</p>{result.remaining&&<p>待核对 · {result.remaining}</p>}
          {result.usage&&<TurnUsageDetails usage={result.usage}/>}
        </>}
      </div>
    </StudioDialog>}
  </>;
}
