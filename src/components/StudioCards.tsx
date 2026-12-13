import Link from "next/link";
import { useState } from "react";
import type { Project } from "@/lib/types";
import type { Example, Resource } from "./catalog";
import { Icon, Mark } from "./StudioIcons";
import { projectTitle } from "./studioState";
import StudioDialog from "./StudioDialog";

export function Artwork({ item }: { item: Example }) {
  return <div aria-hidden="true" className={"art " + item.cover}>
    <div className="art-bar"><Mark size={12}/> {item.id.toUpperCase()}<span>●　●　●</span></div>
    <strong>{item.headline}</strong>
    <div className="art-deco">{Array.from({ length: 7 }, (_, i) => <i key={i}/>)}</div>
    <div className="art-bottom">{item.sections[0]}　↗</div>
  </div>;
}

export function ExampleCard({ item, template, open }: { item: Resource; template: boolean; open: () => void }) {
  const content = <>
    {item.kind === "puzzle" ? <div className="merge-cover" aria-hidden="true">
      <div><small>NUMBER CLUB</small><strong>2048</strong><span>滑动合并 ↗</span></div>
      <div className="cover-board">{[2, 8, 16, 64, 4, 16, 32, 4, 8, 4, 2, 0, 4, 2, 0, 0].map((n, i) =>
        <i key={i} data-tile={n}>{n || ""}</i>)}</div>
    </div> : <Artwork item={item}/>}
    <div className="card-caption">
      <div><strong>{item.title}</strong><small>{template && item.kind !== "puzzle" ? item.sections.join(" · ") :  "内置示例 · " + item.category}</small></div>
      {template ? <Icon name="plus" size={16}/> : <span className="try-link">体验 <Icon name="external" size={14}/></span>}
    </div>
  </>;
  if (template) return <button className="example-card" onClick={open} aria-label={"查看模板：" + item.title}>{content}</button>;
  return <a className="example-card" href={"/templates/" + item.id} target="_blank" rel="noopener"
    aria-label={"体验：" + item.title + "（新标签页）"}>{content}</a>;
}

export function ExampleDialog({ item, useExample, close }: {
  item: Example; useExample: (prompt: string) => void; close: () => void;
}) {
  const [prompt, setPrompt] = useState(item.prompt);
  return <StudioDialog title={item.title} close={close}>
    <div className="sample-content">
      <Artwork item={item} />
      <div className="chips"><strong>预设模块</strong>{item.sections.map(s => <span className="tag" key={s}>{s}</span>)}</div>
      <label className="template-prompt">自定义需求
        <textarea maxLength={4000} value={prompt} onChange={e => setPrompt(e.target.value)} />
      </label>
      <small>仅带入需求文字，封面与示例数据不会复制到新应用。</small>
      <div className="chips trial-links">
        <a className="btn" href={"/templates/" + item.id} target="_blank" rel="noopener">体验原应用 <Icon name="external" size={15}/></a>
        <button className="btn btn-primary" disabled={prompt.trim().length < 2} onClick={() => useExample(prompt.trim())}>使用此模板 <Icon name="arrow" size={16}/></button>
      </div>
    </div>
  </StudioDialog>;
}

export function ProjectCard({ project, starred, toggle }: { project: Project; starred: boolean; toggle: () => void }) {
  const { spec, slug, publishedVersionId, draftVersionId } = project;
  const label = projectTitle(project);
  const state = project.status === "building" ? "生成中" : publishedVersionId ? (draftVersionId === publishedVersionId ? "已发布" : "有新草稿") : spec ? "已就绪" : "草稿";
  const accent = spec?.accent || "#4862ff";
  return <article className="project-card">
    <Link href={"/w/" + slug} title={spec?.tagline || project.prompt} prefetch={false}>
      <div className="project-art" style={{ backgroundColor: accent + "17" }} aria-hidden="true">
        <div className="mini-app">
          <div className="mini-head"><i style={{backgroundColor: accent}}/>{label}</div>
          <div className="mini-sidebar"><b style={{color:accent}}>总览</b>{spec?.collections.map(c => <span key={c.name}>{c.label}</span>)}</div>
          <div className="mini-fields">{spec?.collections[0]?.fields.slice(0,4).map(f =>
            <div key={f.name}>{f.label}<div/></div>)}<i style={{backgroundColor: accent}}/></div>
        </div>
      </div>
      <div className="card-caption"><div><strong>{label}</strong>
        <small>{spec ? spec.collections.length + " 个模块 · " : ""}{new Date(project.updatedAt).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })} · {spec ? spec.pages.length + " 个页面" : "等待生成"}</small></div>
        <span className="tag">{state}</span>
      </div>
    </Link>
    {draftVersionId && <Link className="icon-btn project-share" title="分享应用" aria-label={"分享应用：" + label}
      href={"/w/" + slug + "?share=1"} prefetch={false}><Icon name="share" size={16}/></Link>}
    <button className="icon-btn star" aria-label={(starred ? "取消星标" : "添加星标") + "：" + label}
      aria-pressed={starred} onClick={toggle}><Icon name="star" solid={starred} size={16}/></button>
  </article>;
}
