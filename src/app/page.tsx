import { author } from "@/lib/session";
import Link from "next/link";
import NewProject from "@/components/NewProject";
import * as store from "@/lib/store";
import { llmEnabled, llmModel } from "@/lib/llm";

export const dynamic = "force-dynamic";

const STATUS: Record<string, { label: string; cls: string }> = {
  draft: { label: "草稿", cls: "badge" },
  building: { label: "生成中", cls: "badge badge-amber" },
  preview_ready: { label: "已就绪", cls: "badge badge-green" },
  published: { label: "已发布", cls: "badge badge-accent" },
};

export default async function Home() {
  const owner = await author();
  const projects = store.listProjects(owner);
  const balance = store.getBalance(owner);

  return (
    <div className="home">
      <div className="nav">
        <div className="logo">
          <div className="logo-mark">A</div>
          Atoms Mini
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="badge">模拟积分 {balance.toFixed(1)}</span>
          <span className={llmEnabled() ? "badge badge-green" : "badge"}>
            <span className="dot" style={{ background: llmEnabled() ? "#3ddc97" : "#8a8a9c" }} />
            {llmEnabled() ? `${llmModel()} 已配置` : "本地引擎"}
          </span>
        </div>
      </div>

      <section className="hero">
        <h1>今天想做<em>什么应用？</em></h1>
        <p>描述你的需求，生成可以录入数据的网页，再通过对话调整和发布。</p>
        <NewProject />
      </section>

      <div className="section-row">
        <h2>你的项目 · {projects.length}</h2>
        <span className="muted" style={{ fontSize: 12 }}>
          项目仅保存在当前浏览器会话下
        </span>
      </div>

      {projects.length === 0 ? (
        <div className="empty-home">还没有项目。在上面输入一句话，几十秒后你就有第一个可用的应用。</div>
      ) : (
        <div className="cards">
          {projects.map((p) => {
            const st = STATUS[p.status] ?? STATUS.draft;
            const cols = p.spec?.collections?.length ?? 0;
            return (
              <Link key={p.id} href={`/w/${p.slug}`} className="pcard">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start" }}>
                  <div className="pcard-title">{p.spec?.appName || p.name}</div>
                  <span className={st.cls}>{st.label}</span>
                </div>
                <div className="pcard-meta">
                  {p.spec?.tagline || p.prompt}
                  <br />
                  {cols ? `${cols} 个数据集合 · ${p.spec?.pages?.length ?? 0} 个页面` : "等待生成"}
                </div>
                <div className="pcard-foot">
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    {new Date(p.updatedAt).toLocaleString("zh-CN", {
                      month: "2-digit",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  <span style={{ fontSize: 12, color: "var(--accent)" }}>打开 →</span>
                </div>
              </Link>
            );
          })}
        </div>
      )}

      <footer className="home-note">当前支持表单、台账和数据总览 · 清除会话后无法找回项目</footer>
    </div>
  );
}
