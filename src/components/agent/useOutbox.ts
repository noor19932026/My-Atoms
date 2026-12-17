"use client";
import { useEffect, useState } from "react";

type Unconfirmed = { id:string; text:string; at:number };

// A tab-local receipt only. Never auto-submit after a lost connection or infer that a request was rejected.
export function useOutbox(url:string,disabled:boolean) {
  const [missing,show]=useState<Unconfirmed[]>([]);
  const name="atoms.unconfirmed.v1:"+url;
  function entries():Unconfirmed[] {
    try {
      const data=JSON.parse(sessionStorage.getItem(name) ?? "[]");
      return Array.isArray(data)?data.filter(r=>r && typeof r.text==="string" && r.text.length<=4000 &&
        typeof r.id==="string" && /^[\w-]{1,110}$/.test(r.id) && typeof r.at==="number"): [];
    } catch { return []; }
  }
  function write(rows:Unconfirmed[]) {
    try {
      if (rows.length) sessionStorage.setItem(name,JSON.stringify(rows));
      else sessionStorage.removeItem(name);
    } catch { /* Server-side history remains available in private browsing. */ }
  }
  function remember(id:string|undefined,text:string) {
    if (!id || disabled) return;
    write([...entries().filter(r=>r.id!==id),{id,text,at:Date.now()}]);
  }
  function clear(id?:string) {
    if (!id) return;
    write(entries().filter(r=>r.id!==id));
    show(old=>old.filter(r=>r.id!==id));
  }
  async function reconcile(id?:string,signal?:AbortSignal) {
    if (!id || disabled) return;
    try {
      const r=await fetch(url+"/progress?once=1&ref="+encodeURIComponent("message:"+id),{signal,cache:"no-store"});
      if (r.ok && await r.json()) { clear(id); return; }
    } catch { /* Keep the original input. */ }
    if (signal?.aborted) return;
    const saved=entries().find(row=>row.id===id);
    if (saved) show(old=>[...old.filter(r=>r.id!==id),saved]);
  }
  useEffect(()=>{
    if (disabled) { show([]);return; }
    const controller=new AbortController();
    for (const row of entries()) void reconcile(row.id,controller.signal);
    return ()=>controller.abort();
  },[url,disabled]);
  return {missing,remember,clear,reconcile};
}
