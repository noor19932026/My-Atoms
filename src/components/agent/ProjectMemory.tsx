"use client";
import { useEffect,useState } from "react";

const titles = {requirements:"长期需求",decisions:"已确认的方案",behavior:"需要保留的操作",preferences:"界面与交互偏好"};
type Notes = { revision:number; base:string; items:Record<keyof typeof titles,string> };
export default function ProjectMemory({url,close}:{url:string;close:()=>void}) {
  const [data,setData]=useState<Notes>();
  const [error,setError]=useState("");
  const [saving,setSaving]=useState(false);
  useEffect(()=>{
    const abort=new AbortController();
    fetch(url+"/memory",{signal:abort.signal,cache:"no-store"}).then(async r=>{
      if (!r.ok) throw Error();
      setData(await r.json());
    }).catch(()=>{if(!abort.signal.aborted) setError("读取失败，请关闭后重试。");});
    return ()=>abort.abort();
  },[url]);
  async function save() {
    setSaving(true);
    try {
      const res=await fetch(url+"/memory",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
      if (res.ok) close();
      else setError((await res.json()).error);
    } catch { setError("未收到保存结果，请重新打开核对。"); }
    finally {setSaving(false);}
  }
  return <div className="project-memory">
    <p>后续对话会参考这些约定。本轮明确更正优先。保存不会生成版本或直接修改应用。清空后保存可移除约定。</p>
    {data && (Object.keys(titles) as (keyof typeof titles)[]).map(k=><label key={k}>{titles[k]}
      <textarea rows={3} maxLength={600} value={data.items[k]} disabled={saving}
        onChange={e=>setData({...data,items:{...data.items,[k]:e.target.value}})}/></label>)}
    {error && <p role="alert">{error}</p>}
    <button className="btn btn-primary" disabled={saving || !data} onClick={save}>保存约定</button>
  </div>;
}
