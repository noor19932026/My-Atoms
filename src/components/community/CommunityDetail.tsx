"use client";

import { appPath } from "@/lib/app-path";
import Link from "next/link";
import InviteControl from "../InviteControl";
import { useEffect, useRef, useState } from "react";
import { Icon, Mark } from "../StudioIcons";
import StudioDialog from "../StudioDialog";
import { readIds, rememberProject, saveIds } from "../studioState";
import { communityRequest, errorText, RequestError, resourceApi, resourcePath, useCommunity, workColor } from "./client";
import type { SharedWork } from "./client";
import CopyLink from "./CopyLink";

function Remix({ work, refresh }: { work: SharedWork; refresh: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [slug, setSlug] = useState("");
  const [stale, setStale] = useState(false);
  const request = useRef("");
  const inFlight = useRef(false);

  async function createCopy() {
    if (inFlight.current || stale || slug) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    request.current ||= Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
    try {
      const { project } = await communityRequest<{ project: { id: string; slug: string } }>(
        resourceApi(work.id) + "/remix", { expectedRevision: work.revision, requestId: request.current });
      rememberProject(project.id);
      setSlug(project.slug);
      refresh();
    } catch (e) {
      setError(errorText(e));
      if (e instanceof RequestError && [403, 404, 409].includes(e.status)) setStale(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (!work.allowRemix) return <span className="view-only" title="作者未开放 Remix">仅体验</span>;
  if (slug && !open) return <a href={appPath("/w/" + slug)} className="btn btn-primary">打开我的副本</a>;
  return <>
    <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="remix" size={16}/>Remix</button>
    {open && <StudioDialog title={slug ? "已添加到我的项目" : "Remix 到我的项目"} close={() => !busy && setOpen(false)}>
      <div className="remix-panel">
        <div className="work-line">
          <span className="work-sigil" style={{ backgroundColor: workColor(work.accent) }}><Icon name={slug ? "check" : "remix"}/></span>
          <div><strong>{work.title}</strong><small>{work.author} · 公开版 V{work.version}</small></div>
        </div>
        <p>{slug ? "副本已保存到工作区。你可以在工作台继续修改和发布。" :
          "将这个版本保存为独立的可编辑项目。只复制应用结构和代码，数据记录与对话不会带入。修改副本不会影响原作。"}</p>
        {error && <p className="share-error" role="alert">{error}</p>}
        <div className="share-actions">
          {slug ? <>
            <Link className="btn" href="/projects">我的项目</Link>
            <a className="btn btn-primary" href={appPath("/w/" + slug)}>进入工作台 <Icon name="arrow" size={15}/></a>
          </> : <>
            <button className="btn" disabled={busy} onClick={() => setOpen(false)}>取消</button>
            {stale ? <button className="btn btn-primary" onClick={() => { setOpen(false); refresh(); }}>刷新作品</button> :
              <button className="btn btn-primary" disabled={busy} onClick={() => void createCopy()}>
                {busy ? "正在创建…" : "确认 Remix"}</button>}
          </>}
        </div>
      </div>
    </StudioDialog>}
  </>;
}

export default function CommunityDetail({ id, standalone = false, access }: { id: string; standalone?: boolean; access?: import("@/lib/invite").InviteAccess }) {
  const { data, error, refresh } = useCommunity<{ resource: SharedWork }>(resourceApi(id));
  const [saved, setSaved] = useState(false);
  const work = data?.resource;
  useEffect(() => {
    const sync = () => setSaved(readIds("community-saved").includes(id));
    sync();
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [id]);
  useEffect(() => {
    if (!work) return;
    const previous = document.title;
    document.title = work.title + " · Atoms Mini";
    return () => { document.title = previous; };
  }, [work]);

  if (!work) return <main className="blank work-status">
    {error ? <><Icon name="compass" size={32}/><strong role="alert">{error}</strong>
      <div className="chips"><Link href="/resources" className="btn">返回资源库</Link>
        <button className="btn btn-primary" onClick={refresh}>重新加载</button></div></> :
      <><i className="spinner"/>正在打开作品…</>}
  </main>;
  const frame = <iframe className="work-frame" title="作品预览" key={work.revision}
    src={resourceApi(id) + "/preview"} sandbox="allow-scripts allow-forms allow-modals" referrerPolicy="no-referrer"/>;
  if (standalone) return <main className="work-player">{frame}</main>;
  return <div className="resource-detail community-detail">
    <header className="resource-nav">
      <Link href="/"><Mark/>Atoms Mini</Link>
      <Link href="/resources">资源库</Link>
      <div className="spacer"/>
      <Link className="btn" href="/projects"><Icon name="folder" size={16}/>我的项目</Link>
    </header>
    <main>
      <nav aria-label="当前位置"><Link href="/resources">资源库</Link><Icon name="next" size={13}/>{work.category}</nav>
      <div className="resource-title">
        <div><h1>{work.title}</h1>
          <div className="work-facts">V{work.version}<span>·</span>
            {new Date(work.updatedAt).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })} 更新
            <Icon name="remix" size={14}/>{work.remixCount} 次 Remix</div></div>
        <div className="resource-actions">
          <CopyLink path={resourcePath(id)} label="复制作品链接" compact/>
          <button className="icon-btn" aria-pressed={saved} aria-label={saved ? "取消收藏" : "收藏作品"}
            title={saved ? "取消收藏" : "收藏作品"} onClick={() => {
              const ids = readIds("community-saved").filter(key => key !== id);
              saveIds("community-saved", saved ? ids : [...ids, id]);
              setSaved(!saved);
            }}><Icon name="star" size={17} solid={saved}/></button>
          <a className="btn" href={resourcePath(id) + "/play"} target="_blank" rel="noopener">
            <Icon name="external" size={15}/>独立打开</a>
          {access === "viewer" ? <InviteControl access={access}/> : <Remix key={work.revision} work={work} refresh={refresh}/>}
        </div>
      </div>
      <div className="trial-window">{frame}</div>
      <div className="resource-meta">
        <div><h3>创作者</h3><b><span className="work-sigil" style={{ backgroundColor: workColor(work.accent) }}>
          <Icon name="user" size={16}/></span>{work.author}</b></div>
        <div><h3>关于作品</h3><p>{work.description || "创作者暂未填写简介。"}</p>
          <small>体验数据与作者的线上应用隔离，请勿填写敏感信息。</small></div>
      </div>
    </main>
  </div>;
}
