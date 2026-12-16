"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Project } from "@/lib/types";
import Gallery from "./community/Gallery";
import { Crew, Icon, Mark } from "./StudioIcons";
import { ProjectCard } from "./StudioCards";
import NewProject from "./NewProject";
import InviteControl from "./InviteControl";
import StudioDialog from "./StudioDialog";
import { loadDraft, projectTitle, readIds, saveDraft, saveIds } from "./studioState";

const pages = {
  home: { name: "首页", url: "/", icon: "home" },
  resources: { name: "资源库", url: "/resources", icon: "compass" },
  projects: { name: "我的项目", url: "/projects", icon: "folder" },
} as const;
export type StudioView = keyof typeof pages;
const sections = { discover: "发现", projects: "我的项目" };
type Section = keyof typeof sections;


export default function Studio({ view, projects, modelName, sharedWorkspace, access }: {
  access?: import("@/lib/invite").InviteAccess;
  view: StudioView; projects: Project[]; modelName: string | null; sharedWorkspace: boolean;
}) {
  const router = useRouter();
  const viewer = access === "viewer";
  const isHome = view === "home";
  const isShelf = view === "projects";
  const isLibrary = view === "resources";
  const workspaceName = sharedWorkspace ? "共享工作区" : "个人工作区";
  const projectsName = sharedWorkspace ? "工作区项目" : "我的项目";
  const [section, setSection] = useState<Section>(isShelf ? "projects" : "discover");
  const [search, setSearch] = useState("");
  const [stars, setStars] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [onlyStars, setOnlyStars] = useState(false);
  const [help, setHelp] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [planning, setPlanning] = useState(false);
  const [idea, setIdea] = useState<string>();

  useEffect(() => {
    function hydrate() {
      setStars(readIds("stars"));
      setRecent(readIds("recent"));
      setPrompt(loadDraft());
    }
    function syncTabs(event: StorageEvent) {
      hydrate();
      // A community detail can create a project in another tab.
      if (event.key === "studio.recent") router.refresh();
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") setMobileOpen(false);
    }
    hydrate();
    window.addEventListener("storage", syncTabs);
    window.addEventListener("pageshow", hydrate);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("storage", syncTabs);
      window.removeEventListener("pageshow", hydrate);
      window.removeEventListener("keydown", escape);
    };
  }, [router]);

  function choose(key: Section) {
    setSection(key);
    setSearch("");
  }

  function fill(value: string) {
    saveDraft(value);
    setPrompt(value);
  }

  function toggleStar(id: string) {
    const next = stars.includes(id) ? stars.filter(s => s !== id) : [...stars, id];
    setStars(next);
    saveIds("stars", next);
  }

  const sortKey = (id: string) => recent.includes(id) ? recent.indexOf(id) : recent.length;
  const ordered = [...projects].sort((a, b) => sortKey(a.id) - sortKey(b.id) || b.updatedAt - a.updatedAt);
  const query = search.trim().toLowerCase();
  const visible = ordered.filter(p => (!onlyStars || stars.includes(p.id)) &&
    [p.spec?.appName, p.name, p.prompt, p.spec?.tagline].some(s => s?.toLowerCase().includes(query)));

  const listing = section === "projects";
  const more = listing ? "/projects" : "/resources";
  const limited = isHome ? 4 : undefined;

  return <div className={"studio" + (collapsed ? " collapsed" : "") + (mobileOpen ? " nav-open" : "")}>
    {mobileOpen && <button className="nav-shade" aria-label="关闭菜单" onClick={() => setMobileOpen(false)}/>}
    <aside className="rail">
      <div className="rail-logo">
        <Link href="/"><Mark/>Atoms Mini</Link>
        <button className="icon-btn fold-rail" onClick={() => setCollapsed(true)} aria-label="收起侧栏"><Icon name="panel"/></button>
        <button className="icon-btn mobile-nav" onClick={() => setMobileOpen(false)} aria-label="关闭侧栏"><Icon name="close"/></button>
      </div>
      <nav aria-label="主导航">
        {Object.entries(pages).map(([id, page]) => <Link key={id} href={page.url} prefetch={false}
          aria-current={id === view ? "page" : undefined} onClick={() => setMobileOpen(false)}>
          <Icon name={page.icon} size={19}/>{id === "projects" ? projectsName : page.name}
        </Link>)}
      </nav>
      <div className="recent">
        <div className="rail-label">最近访问</div>
        {ordered.length ? ordered.slice(0, 10).map(p => <Link key={p.id} href={"/w/" + p.slug} prefetch={false}>
          <span className="project-initial" style={{ backgroundColor: p.spec?.accent || "#4a62ff" }}>{projectTitle(p).slice(0, 1)}</span>
          <span>{projectTitle(p)}</span>
        </Link>) : <p>还没有最近项目</p>}
      </div>
      <div className="session-info">
        <span className="user-avatar"><Icon name="user"/></span>
        <div><strong>{workspaceName}</strong><small>{sharedWorkspace ? "所有演示访客可访问" : "当前浏览器会话"}</small></div>
        <button className="icon-btn" aria-label="使用帮助" title="使用帮助" onClick={() => setHelp(true)}><Icon name="help"/></button>
      </div>
    </aside>
    <main className="studio-main">
      <header className="studio-bar">
        <button className="icon-btn mobile-nav" aria-label="展开导航" onClick={() => setMobileOpen(true)}><Icon name="menu" size={21}/></button>
        {collapsed && <button className="icon-btn fold-rail" aria-label="展开侧栏" onClick={() => setCollapsed(false)}><Icon name="panel"/></button>}
        {!isHome ? <h1>{isShelf ? projectsName : pages[view].name}</h1> : <Link href="/" className="mobile-brand"><Mark size={21}/>Atoms Mini</Link>}
        <div className="spacer"/>
        <button className="engine" data-offline={!modelName} onClick={() => setHelp(true)} title="查看当前工作区说明">
          <i className="dot"/>{modelName ? modelName + " 已配置" : "模型未配置"}
        </button>
        {(!isHome || !viewer) && <InviteControl access={access}/>}
        {!isHome && !viewer && <Link href="/" className="btn btn-primary new-btn"><Icon name="plus" size={16}/>新建项目</Link>}
      </header>
      {isHome && <section className="hero">
        <Crew/>
        <h1>{viewer ? "探索 Atoms Mini 的作品" : planning ? "先聊聊你的想法" : "今天想创造什么？"}</h1>
        {viewer ? <div className="invite-welcome">
          <p>当前为只读模式，可以查看项目、源码和预览。验证邀请码后即可创建和修改应用。</p>
          <Link className="btn" href="/projects" prefetch={false}>{projectsName}</Link>
          <InviteControl access={access}/>
        </div> : <NewProject modelName={modelName} prompt={planning ? idea ?? prompt : prompt} update={planning ? setIdea : fill}
          planning={planning} changeMode={setPlanning}
          clearSubmitted={value => {
            if (value === prompt.trim()) fill("");
            setIdea(undefined);
          }}/>}
        {sharedWorkspace && <p className="shelf-note">共享演示 · 项目和对话对其他演示访客可见，请使用示例信息。</p>}
      </section>}
      <section className={"gallery" + (isHome ? " featured" : "")} aria-label={listing ? "项目列表" : "资源列表"}>
        <div className="gallery-head">
          {isLibrary ? <div className="library-lead"><h2>发现作品</h2><p>由创作者选择公开的应用，可以直接体验。</p></div> :
          <div className="segments">
            {isShelf ? ["全部", "已星标"].map((s, i) =>
              <button key={s} aria-pressed={onlyStars === !!i} onClick={() => setOnlyStars(!!i)}>{s}</button>) :
              (Object.keys(sections) as Section[]).map(k =>
                <button key={k} aria-pressed={section === k} onClick={() => choose(k)}>{k === "projects" ? projectsName : sections[k]}</button>)}
          </div>}
          {isHome ? <Link href={more} prefetch={false} className="plain-btn">查看全部 <Icon name="arrow" size={15}/></Link> :
            <label className="find"><Icon name="search" size={16}/><input aria-label={listing ? "搜索项目" : "搜索资源"} type="search"
              placeholder={listing ? "搜索项目" : "搜索资源"} value={search} onChange={e => setSearch(e.target.value)}/></label>}
        </div>
        {!listing ? <Gallery viewer={viewer} featured={isHome} projects={ordered} search={query} onClear={() => setSearch("")}/> :
          visible.length ? <div className="gallery-grid">
          {visible.slice(0, limited).map(p => <ProjectCard viewer={viewer} project={p} key={p.id} starred={stars.includes(p.id)} toggle={() => toggleStar(p.id)}/>)}
        </div> : <div className="blank">
          <Icon name={onlyStars ? "star" : "folder"} size={28}/>
          <strong>{query ? "没有匹配的项目" : onlyStars ? "还没有星标项目" : viewer ? "暂无可查看的项目" : "创建你的第一个应用"}</strong>
          {query || onlyStars ? <button className="btn" onClick={() => { setSearch(""); setOnlyStars(false); }}>显示全部项目</button> :
            viewer ? <Link className="btn" href="/resources">浏览作品</Link> :
            <Link className="btn btn-primary" href="/" onClick={() => window.scrollTo(0,0)}>新建项目</Link>}
        </div>}
        {isShelf && <p className="shelf-note">{viewer ? "只读模式，输入邀请码后可创建和修改应用。" : sharedWorkspace ? "工作区项目与对话由演示访客共享。" : "仅显示当前会话创建的应用。"}星标保存在此浏览器中。</p>}
      </section>
    </main>
    {help && <StudioDialog title={workspaceName} close={() => setHelp(false)}>
      <div className="brief"><strong>{modelName ? modelName + " 已配置" : "模型未配置"}</strong>
        <p>明确的需求可以直接开发。还没定好功能时，选择「需求讨论」或直接描述大致想法，等方案确认后再开发。</p>
        <p>{modelName ? "需求讨论和生成应用会调用已配置的模型，可能消耗模型额度。" : "请在服务端配置模型并重新加载。你仍可查看已有项目和讨论记录。"}</p>
        <p>创建应用后可以在工作台继续修改。发布只生成访客链接，主动选择「发布到资源库」才会出现在公开列表。</p>
        <p>「整理需求」只在当前浏览器内组织文字，直到你主动提交。</p>
        <p>{sharedWorkspace ? "新建和历史项目、对话及草稿预览对所有演示访客开放，请使用示例信息。" : "项目跟随当前浏览器会话，清除 Cookie 后无法找回。"}Web 应用刷新会重置临时状态。数据应用的预览与线上记录分开保存。</p>
        <a className="btn btn-primary" href="https://github.com/noor19932026/My-Atoms" target="_blank" rel="noopener noreferrer">
          查看 GitHub 源码 <Icon name="external" size={15}/>
        </a>
        <button className="btn" onClick={() => setHelp(false)}>知道了</button>
      </div>
    </StudioDialog>}
  </div>;
}
