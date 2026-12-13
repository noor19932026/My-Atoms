"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Project } from "@/lib/types";
import { examples, demos } from "./catalog";
import Gallery from "./community/Gallery";
import type { Example } from "./catalog";
import { Crew, Icon, Mark } from "./StudioIcons";
import { ExampleCard, ExampleDialog, ProjectCard } from "./StudioCards";
import NewProject from "./NewProject";
import StudioDialog from "./StudioDialog";
import { loadDraft, projectTitle, readIds, saveDraft, saveIds } from "./studioState";

const pages = {
  home: { name: "首页", url: "/", icon: "home" },
  resources: { name: "资源库", url: "/resources", icon: "compass" },
  templates: { name: "模板", url: "/templates", icon: "grid" },
  projects: { name: "我的项目", url: "/projects", icon: "folder" },
} as const;
export type StudioView = keyof typeof pages;
const sections = { discover: "发现", projects: "我的项目", templates: "模板" };
type Section = keyof typeof sections;


export default function Studio({ view, projects, balance, engine }: {
  view: StudioView; projects: Project[]; balance: number; engine: string;
}) {
  const router = useRouter();
  const isHome = view === "home";
  const isShelf = view === "projects";
  const isLibrary = view === "resources";
  const isTemplates = view === "templates";
  const [section, setSection] = useState<Section>(isShelf ? "projects" : "discover");
  const [category, setCategory] = useState("全部");
  const [search, setSearch] = useState("");
  const [stars, setStars] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [saved, setSaved] = useState<string[]>([]);
  const [savedOnly, setSavedOnly] = useState(false);
  const [onlyStars, setOnlyStars] = useState(false);
  const [example, setExample] = useState<Example>();
  const [help, setHelp] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const gallery = useRef<HTMLElement>(null);

  useEffect(() => {
    function hydrate() {
      setStars(readIds("stars"));
      setRecent(readIds("recent"));
      setSaved(readIds("saved"));
      setPrompt(loadDraft());
      if (isTemplates) setSection(location.hash === "#templates" ? "templates" : "discover");
      if (isLibrary && location.hash === "#templates") router.replace("/templates#templates");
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
    window.addEventListener("hashchange", hydrate);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("storage", syncTabs);
      window.removeEventListener("pageshow", hydrate);
      window.removeEventListener("hashchange", hydrate);
      window.removeEventListener("keydown", escape);
    };
  }, [isTemplates, isLibrary, router]);

  function choose(key: Section) {
    setSection(key);
    setSavedOnly(false);
    setCategory("全部");
    setSearch("");
    if (isTemplates) window.history.replaceState(null, "", "/templates" + (key === "templates" ? "#templates" : ""));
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
  const template = section === "templates";
  const discover = section === "discover" && !isTemplates;
  const catalog = template ? examples : demos;
  const categories = ["全部", ...new Set(catalog.map(item => item.category))];
  const items = catalog.filter(e => (!savedOnly || saved.includes(e.id)) &&
    (category === "全部" || e.category === category) &&
    [e.title, e.prompt, e.category, ...(e.kind === "puzzle" ? [] : e.sections)].some(s => s.toLowerCase().includes(query)));
  const more = listing ? "/projects" : template ? "/templates#templates" : "/resources";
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
          <Icon name={page.icon} size={19}/>{page.name}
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
        <div><strong>个人工作区</strong><small>当前浏览器会话</small></div>
        <button className="icon-btn" aria-label="使用帮助" title="使用帮助" onClick={() => setHelp(true)}><Icon name="help"/></button>
      </div>
    </aside>
    <main className="studio-main">
      <header className="studio-bar">
        <button className="icon-btn mobile-nav" aria-label="展开导航" onClick={() => setMobileOpen(true)}><Icon name="menu" size={21}/></button>
        {collapsed && <button className="icon-btn fold-rail" aria-label="展开侧栏" onClick={() => setCollapsed(false)}><Icon name="panel"/></button>}
        {!isHome ? <h1>{pages[view].name}</h1> : <Link href="/" className="mobile-brand"><Mark size={21}/>Atoms Mini</Link>}
        <div className="spacer"/>
        <button className="engine" onClick={() => setHelp(true)} title="查看当前工作区说明"><i className="dot"/>{engine}</button>
        <button className="credit" title="查看模拟积分说明" onClick={() => setHelp(true)}><Icon name="coin" size={17}/>{balance.toFixed(1)}<span>模拟积分</span></button>
        {!isHome && <Link href="/" className="btn btn-primary new-btn"><Icon name="plus" size={16}/>新建项目</Link>}
      </header>
      {isHome && <section className="hero">
        <Crew/>
        <h1>今天想创造什么？</h1>
        <NewProject prompt={prompt} update={fill} browse={() => {
          choose("templates"); gallery.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}/>
      </section>}
      <section ref={gallery} className={"gallery" + (isHome ? " featured" : "")} aria-label={listing ? "项目列表" : "资源列表"}>
        <div className="gallery-head">
          {isLibrary ? <div className="library-lead"><h2>发现作品</h2><p>由创作者选择公开的应用，可以直接体验。</p></div> :
          <div className="segments">
            {isShelf ? ["全部", "已星标"].map((s, i) =>
              <button key={s} aria-pressed={onlyStars === !!i} onClick={() => setOnlyStars(!!i)}>{s}</button>) :
              (Object.keys(sections) as Section[]).filter(k => isHome || k !== "projects").map(k =>
                <button key={k} aria-pressed={section === k} onClick={() => choose(k)}>{isTemplates ? (k === "templates" ? "自定义模板" : "内置体验") : sections[k]}</button>)}
          </div>}
          {isHome ? <Link href={more} prefetch={false} className="plain-btn">查看全部 <Icon name="arrow" size={15}/></Link> :
            <label className="find"><Icon name="search" size={16}/><input aria-label={listing ? "搜索项目" : "搜索资源"} type="search"
              placeholder={listing ? "搜索项目" : "搜索资源"} value={search} onChange={e => setSearch(e.target.value)}/></label>}
        </div>
        {isTemplates && <div className="category-list">
          {categories.map(c => <button key={c} aria-pressed={category === c} onClick={() => setCategory(c)}>{c}</button>)}
          {!template && <button className="saved-filter" aria-pressed={savedOnly} onClick={() => setSavedOnly(!savedOnly)}>
            <Icon name="star" solid={savedOnly} size={15}/>已收藏
          </button>}
        </div>}
        {discover ? <Gallery featured={isHome} projects={ordered} search={query} onClear={() => setSearch("")}/> :
          listing ? visible.length ? <div className="gallery-grid">
          {visible.slice(0, limited).map(p => <ProjectCard project={p} key={p.id} starred={stars.includes(p.id)} toggle={() => toggleStar(p.id)}/>)}
        </div> : <div className="blank">
          <Icon name={onlyStars ? "star" : "folder"} size={28}/>
          <strong>{query ? "没有匹配的项目" : onlyStars ? "还没有星标项目" : "创建你的第一个应用"}</strong>
          {query || onlyStars ? <button className="btn" onClick={() => { setSearch(""); setOnlyStars(false); }}>显示全部项目</button> :
            <Link className="btn btn-primary" href="/" onClick={() => window.scrollTo(0,0)}>新建项目</Link>}
        </div> : items.length ? <div className="gallery-grid">
          {items.slice(0, limited).map(item => <ExampleCard key={item.id} item={item} template={template} open={() => { if (item.kind !== "puzzle") setExample(item); }}/>)}
        </div> : <div className="blank">没有匹配的资源<button className="btn" onClick={() => choose(section)}>重置筛选</button></div>}
        {!isHome && !isLibrary && <p className="shelf-note">{listing ? "仅显示当前会话创建的应用。星标保存在此浏览器中。" :
          template ? "选择模板，把需求带回首页后再开始生成。" : "内置示例仅用于试用，体验数据保存在当前浏览器。"}</p>}
      </section>
    </main>
    {example && <ExampleDialog item={example} close={() => setExample(undefined)} useExample={text => {
      fill(text);
      setExample(undefined);
      if (!isHome) router.push("/");
      else { window.scrollTo({ top: 0, behavior: "smooth" }); document.querySelector<HTMLTextAreaElement>(".launch textarea")?.focus(); }
    }}/>}
    {help && <StudioDialog title="个人工作区" close={() => setHelp(false)}>
      <div className="brief"><strong>{engine} · 模拟积分 {balance.toFixed(1)}</strong>
        <p>创建应用后可以在工作台继续修改。发布只生成访客链接，主动选择「发布到资源库」才会出现在公开列表。</p>
        <p>「整理需求」仅在浏览器内整理文字。模拟积分用于展示生成消耗，不代表实际模型费用。</p>
        <p>项目跟随当前浏览器会话，清除 Cookie 后无法找回。预览与线上记录分开保存，请使用演示数据。</p>
        <button className="btn" onClick={() => setHelp(false)}>知道了</button>
      </div>
    </StudioDialog>}
  </div>;
}
