"use client";
import { useEffect,useRef } from "react";
import { usePathname } from "next/navigation";
import { appPath } from "@/lib/app-path";

export default function Visit() {
  const path=usePathname();
  const last=useRef("");
  useEffect(()=>{
    if (!path || last.current===path || window.self!==window.top || navigator.doNotTrack==="1") return;
    last.current=path;
    const [,group,slug]=path.split("/");
    if (["admin","api"].includes(group)) return;
    const page=group==="w"?"workspace":group==="p"?"published":group==="resources"?"resources":group?"other":"home";
    void fetch(appPath("/api/visits"),{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({page,slug:group==="w"?slug:undefined}),keepalive:true}).catch(()=>{});
  },[path]);
  return null;
}
