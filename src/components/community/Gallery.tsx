"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import type { Project } from "@/lib/types";
import { Icon } from "../StudioIcons";
import StudioDialog from "../StudioDialog";
import { projectTitle, readIds } from "../studioState";
import { categories, resourcePath, useCommunity, workColor } from "./client";
import type { SharedWork } from "./client";

function ChooseProject({ projects, close }: { projects: Project[]; close: () => void }) {
  return <StudioDialog title="分享我的应用" close={close}>
    <div className="select-work">
      <p>选择项目，在工作台确认要公开的版本和作品介绍。</p>
      {projects.filter(p => p.draftVersionId).map(project => <Link key={project.id}
        href={"/w/" + project.slug + "?share=1"} prefetch={false}>
        <span className="work-sigil" style={{ backgroundColor: workColor(project.spec?.accent || "") }}>
          <Icon name="layers"/>
        </span>
        <b>{projectTitle(project)}</b>
        <small>{project.publishedVersionId ? "管理分享" : "待发布"}</small>
        <Icon name="next" size={15}/>
      </Link>)}
    </div>
  </StudioDialog>;
}

function WorkCover({ work }: { work: SharedWork }) {
  const { accent, title, category } = work;
  const index = Array.from(title).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 3;
  return <div className={"work-cover cover-" + index} aria-hidden="true"
    style={{ "--ink": workColor(accent) } as CSSProperties}>
    <div className="cover-shape"><i/><i/><i/><i/><i/></div>
    <div className="cover-copy"><span><Icon name="layers" size={15}/>{category}</span>
      <strong>{title}</strong><Icon name="arrow" size={22}/></div>
  </div>;
}

function WorkCard({ work }: { work: SharedWork }) {
  return <a href={resourcePath(work.id)} target="_blank" rel="noopener" className="work-card"
    aria-label={"体验：" + work.title + "（新标签页）"} title={work.description || work.title}>
    <WorkCover work={work}/>
    <div className="card-caption">
      <div><strong>{work.title}</strong>
        <small>{work.author} · V{work.version}</small></div>
      {work.allowRemix ? <span className="can-remix"><Icon name="remix" size={14}/>Remix {work.remixCount || ""}</span> :
        <Icon name="external" size={15}/>}
    </div>
  </a>;
}

export default function Gallery({ featured, projects, search, onClear }: {
  featured: boolean; projects: Project[]; search: string; onClear: () => void;
}) {
  const { data, error, refresh } = useCommunity<{ resources: SharedWork[] }>("/api/resources");
  const [category, setCategory] = useState("全部");
  const [saved, setSaved] = useState<string[]>([]);
  const [savedOnly, setSavedOnly] = useState(false);
  const [remixOnly, setRemixOnly] = useState(false);
  const [selecting, setSelecting] = useState(false);
  useEffect(() => {
    const sync = () => setSaved(readIds("community-saved"));
    sync();
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const canShare = projects.some(project => project.draftVersionId);
  const shareAction = canShare ?
    <button className="btn btn-primary" onClick={() => setSelecting(true)}><Icon name="share" size={15}/>分享我的应用</button> :
    <Link className="btn btn-primary" href="/"><Icon name="plus" size={16}/>创建应用</Link>;
  const works = data?.resources || [];
  const items = works.filter(w => (!remixOnly || w.allowRemix) && (!savedOnly || saved.includes(w.id)) &&
    (category === "全部" || category === w.category) &&
    [w.title, w.author, w.category, w.description].some(s => s.toLowerCase().includes(search)));
  const filtered = !!search || remixOnly || savedOnly || category !== "全部";
  const reset = () => { onClear(); setSavedOnly(false); setRemixOnly(false); setCategory("全部"); };

  return <>
    {!featured && <div className="category-list community-filters">
      {["全部", ...categories.filter(c => c === category || works.some(w => w.category === c))].map(c =>
        <button key={c} aria-pressed={category === c} onClick={() => setCategory(c)}>{c}</button>)}
      <div className="spacer"/>
      <button aria-pressed={remixOnly} onClick={() => setRemixOnly(!remixOnly)}><Icon name="remix" size={15}/>可 Remix</button>
      <button aria-pressed={savedOnly} onClick={() => setSavedOnly(!savedOnly)}><Icon name="star" size={15} solid={savedOnly}/>已收藏</button>
      <button aria-label="刷新作品" title="刷新作品" onClick={refresh}><Icon name="refresh" size={15}/></button>
      {!!works.length && canShare && shareAction}
    </div>}
    {error ? <div className="blank" role="alert">{error}<button className="btn" onClick={refresh}>重新加载</button></div> :
      !data ? <div className="blank" role="status"><i className="spinner"/>正在读取公开作品…</div> :
      items.length ? <div className="gallery-grid work-grid">
        {items.slice(0, featured ? 4 : undefined).map(w => <WorkCard key={w.id} work={w}/>)}
      </div> : filtered ? <div className="blank"><Icon name="search" size={24}/>
        <strong>{savedOnly && !saved.length ? "还没有收藏作品" : "没有匹配的作品"}</strong>
        <button className="btn" onClick={reset}>重置筛选</button>
      </div> :
      <div className="community-empty">
        <div className="empty-orbit" aria-hidden="true"><i/><i/><span><Icon name="globe" size={30}/></span></div>
        <div><strong>还没有公开作品</strong><p>在工作台选择「分享」，将已发布的应用公开到资源库。</p></div>
        {!featured ? shareAction : canShare ? shareAction : <Link className="plain-btn" href="/templates">浏览模板 <Icon name="arrow" size={15}/></Link>}
      </div>}
    {selecting && <ChooseProject projects={projects} close={() => setSelecting(false)}/>}
  </>;
}
