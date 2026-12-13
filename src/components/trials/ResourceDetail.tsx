"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon, Mark } from "../StudioIcons";
import { ExampleDialog } from "../StudioCards";
import type { Resource } from "../catalog";
import { readIds, saveDraft, saveIds } from "../studioState";
import DataTrial from "./DataTrial";
import NumberClub from "./NumberClub";

export function Player({ item }: { item: Resource }) {
  useEffect(() => {
    const originalTitle = document.title;
    document.title = item.title + " · Atoms Mini";
    return () => { document.title = originalTitle; };
  }, [item.title]);
  return item.kind === "puzzle" ? <NumberClub/> : <DataTrial item={item}/>;
}

export function ResourceDetail({ item }: { item: Resource }) {
  const [saved, setSaved] = useState(false);
  const [copy, setCopy] = useState("");
  const [customizing, setCustomizing] = useState(false);
  const play = "/templates/" + item.id + "/play";
  useEffect(() => {
    const sync = () => setSaved(readIds("saved").includes(item.id));
    sync();
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [item.id]);

  async function copyLink() {
    const url = window.location.origin + "/templates/" + item.id;
    try {
      await navigator.clipboard.writeText(url);
      setCopy("已复制作品链接");
      setTimeout(() => setCopy(""), 2300);
    } catch {
      setCopy(url);
    }
  }

  return <div className="resource-detail">
    <header className="resource-nav">
      <Link href="/"><Mark/>Atoms Mini</Link>
      <Link href="/resources">资源库</Link>
      <Link href="/templates">模板</Link>
      <div className="spacer"/>
      <Link className="btn btn-primary" href="/">进入工作区 <Icon name="arrow" size={15}/></Link>
    </header>
    <main>
      <nav aria-label="当前位置"><Link href="/templates">内置体验</Link><Icon name="next" size={13}/>{item.category}</nav>
      <div className="resource-title">
        <h1>{item.title}</h1>
        <div className="resource-actions">
          <button className="icon-btn" title="复制链接" aria-label="复制链接" onClick={() => void copyLink()}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M10 14l4-4m-5 1-4 4a4 4 0 0 0 6 6l4-4m0-4 4-4a4 4 0 0 0-6-6L9 7"/></svg>
          </button>
          <button className="icon-btn" aria-pressed={saved} aria-label={saved ? "取消收藏" : "收藏作品"} title={saved ? "取消收藏" : "收藏作品"}
            onClick={() => {
              const ids = readIds("saved").filter(id => id !== item.id);
              saveIds("saved", saved ? ids : [...ids, item.id]);
              setSaved(!saved);
            }}><Icon name="star" size={17} solid={saved}/></button>
          <a className="btn" href={play} target="_blank" rel="noopener"><Icon name="external" size={16}/>独立打开</a>
          {item.kind !== "puzzle" && <button className="btn btn-primary" onClick={() => setCustomizing(true)}>使用模板</button>}
        </div>
      </div>
      {copy && <p className="trial-copy" role="status">{copy}</p>}
      <div className="trial-window"><Player item={item}/></div>
      <div className="resource-meta">
        <div><h3>创作者</h3><b><Mark size={20}/>Atoms Mini <small>内置作品</small></b></div>
        <div><h3>关于作品</h3><p>{item.prompt}</p></div>
      </div>
    </main>
    {customizing && item.kind !== "puzzle" && <ExampleDialog item={item} close={() => setCustomizing(false)} useExample={text => {
      saveDraft(text);
      window.location.assign("/");
    }}/>}
  </div>;
}
