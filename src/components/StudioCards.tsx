import Link from "next/link";
import type { Project } from "@/lib/types";
import { Icon } from "./StudioIcons";
import { WebArtwork, webLabels } from "./WebShowcase";
import { projectTitle } from "./studioState";

export function ProjectCard({ project, starred, toggle, viewer }: { viewer?: boolean; project: Project; starred: boolean; toggle: () => void }) {
  const { spec, slug, publishedVersionId, draftVersionId } = project;
  const label = projectTitle(project);
  const web = spec?.web;
  const date = new Date(project.updatedAt).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
  const state = project.status === "building" ? "生成中" : publishedVersionId ? (draftVersionId === publishedVersionId ? "已发布" : "有新草稿") : spec ? "已就绪" : "草稿";
  const accent = spec?.accent || "#4862ff";
  return <article className="project-card">
    <Link href={"/w/" + slug} title={spec?.tagline || project.prompt} prefetch={false}>
      {web ? <WebArtwork title={web.title} kind={web.kind} accent={web.accent}/> : !spec ?
        <div className="project-art waiting-art" aria-hidden="true"><Icon name="layers" size={32}/></div> :
        <div className="project-art" style={{ backgroundColor: accent + "17" }} aria-hidden="true">
          <div className="mini-app">
            <div className="mini-head"><i style={{backgroundColor: accent}}/>{label}</div>
            <div className="mini-sidebar"><b style={{color:accent}}>总览</b>{spec.collections.map(c => <span key={c.name}>{c.label}</span>)}</div>
            <div className="mini-fields">{spec.collections[0]?.fields.slice(0,4).map(f =>
              <div key={f.name}>{f.label}<div/></div>)}<i style={{backgroundColor: accent}}/></div>
          </div>
        </div>}
      <div className="card-caption"><div><strong>{label}</strong>
        <small>{web ? webLabels[web.kind] + " · " + date :
          spec ? spec.collections.length + " 个模块 · " + date + " · " + spec.pages.length + " 个页面" :
            date + " · " + (project.status === "building" ? "正在生成" : "等待生成")}</small></div>
        <span className="tag">{state}</span>
      </div>
    </Link>
    {!viewer && draftVersionId && <Link className="icon-btn project-share" title="分享应用" aria-label={"分享应用：" + label}
      href={"/w/" + slug + "?share=1"} prefetch={false}><Icon name="share" size={16}/></Link>}
    <button className="icon-btn star" aria-label={(starred ? "取消星标" : "添加星标") + "：" + label}
      aria-pressed={starred} onClick={toggle}><Icon name="star" solid={starred} size={16}/></button>
  </article>;
}
