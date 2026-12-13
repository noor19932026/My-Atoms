"use client";

import { appPath } from "@/lib/app-path";
import { useEffect, useRef, useState } from "react";
import type { Project, ShareCommand, ShareMetadata } from "@/lib/types";
import StudioDialog from "../StudioDialog";
import { Icon } from "../StudioIcons";
import { categories, communityRequest, errorText, RequestError, resourcePath } from "./client";
import type { SharedWork } from "./client";
import CopyLink from "./CopyLink";

type ShareState = { resource: SharedWork | null };

function ShareForm({ initial, live, busy, cancel, submit }: {
  initial: ShareMetadata; live: number; busy: boolean; cancel?: () => void;
  submit: (metadata: ShareMetadata) => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [author, setAuthor] = useState(initial.author);
  const [category, setCategory] = useState(initial.category);
  const [description, setDescription] = useState(initial.description);
  const [allowRemix, setAllowRemix] = useState(initial.allowRemix);
  return <form className="share-form" onSubmit={event => {
    event.preventDefault();
    submit({ title: title.trim(), description: description.trim(), author: author.trim(), category, allowRemix });
  }}>
    <label>作品名称<input required maxLength={60} value={title} onChange={e => setTitle(e.target.value)}
      placeholder="给公开作品取个名字"/></label>
    <div className="share-columns">
      <label>公开署名<input required maxLength={30} value={author} onChange={e => setAuthor(e.target.value)}/></label>
      <label>分类<select value={category} onChange={e => setCategory(e.target.value as ShareMetadata["category"])}>
        {categories.map(c => <option key={c}>{c}</option>)}
      </select></label>
    </div>
    <label>作品简介<textarea maxLength={200} rows={2} value={description} onChange={e => setDescription(e.target.value)}
      placeholder="选填，介绍作品的用途或体验方法"/></label>
    <label className="share-permission">
      <span>允许 Remix<small>其他人可将应用代码和结构复制到自己的项目。已创建的副本会保留。</small></span>
      <input type="checkbox" role="switch" aria-label="允许 Remix" checked={allowRemix}
        onChange={e => setAllowRemix(e.target.checked)}/>
    </label>
    <p className="share-note">所有人都能体验线上 V{live} 的独立副本。不会公开对话或数据记录。请检查应用内容和公开信息，避免包含隐私。</p>
    <div className="share-actions">
      {cancel && <button className="btn" type="button" disabled={busy} onClick={cancel}>取消</button>}
      <button className="btn btn-primary" type="submit" disabled={busy || !title.trim() || !author.trim()}>
        <Icon name="globe" size={16}/>{busy ? "正在保存…" : cancel ? "确认更新" : "发布到资源库"}</button>
    </div>
  </form>;
}

export default function ShareDialog({ project, draft, live, locked, close, publish, refresh }: {
  project: Project; draft: number; live: number; locked: boolean; close: () => void;
  publish: () => Promise<void>; refresh: () => Promise<void>;
}) {
  const url = appPath("/api/projects/" + project.id + "/share");
  const [state, setState] = useState<ShareState>();
  const [mode, setMode] = useState<"view" | "edit" | "remove">("view");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [retry, setRetry] = useState(0);
  const inFlight = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const shared = state?.resource;
  const visitorUrl = project.deployUrl && appPath(project.deployUrl);
  const online = !!(visitorUrl && project.deploymentId && live);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        if (retry) await refresh();
        const result = await communityRequest<ShareState>(url, undefined, controller.signal);
        if (!controller.signal.aborted) setState(result);
      } catch (e) {
        if (!controller.signal.aborted) setError(errorText(e));
      }
    }
    void load();
    return () => controller.abort();
  }, [url, retry, refresh]);

  useEffect(() => {
    if (error || message) panel.current?.closest("dialog")?.scrollTo({ top: 0 });
  }, [error, message]);

  async function change(command?: ShareCommand) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (command) {
        const result = await communityRequest<ShareState>(url, command);
        setState(result);
        setMessage(result.resource ? (shared ? "公开作品已更新" : "已发布到资源库") : "已从资源库撤下，访客链接仍可使用");
      } else {
        await publish();
        setMessage("访客链接已生成，作品尚未公开到资源库");
      }
      setMode("view");
    } catch (e) {
      const stale = e instanceof RequestError && [404, 409].includes(e.status);
      if (!command || stale) {
        setMode("view");
        setState(undefined);
      }
      setError(command ? errorText(e) : e instanceof Error ? e.message : "发布失败，请稍后重试");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  function switchMode(next: typeof mode) {
    setMode(next);
    setMessage("");
    setError("");
  }

  return <StudioDialog title="分享应用" close={() => !busy && close()}>
    <div ref={panel} className="share-panel" aria-busy={busy}>
      {message && <div className="share-success" role="status"><Icon name="check" size={16}/>{message}</div>}
      {error && <div className="share-error" role="alert">{error}</div>}
      {!state ? error ? <button className="btn" onClick={() => { setError(""); setRetry(n => n + 1); }}>重新同步</button> :
        <div className="blank"><i className="spinner"/>正在读取分享状态…</div> : <>
        <section className="share-live">
          <div className="share-heading"><Icon name="external" size={17}/>访客链接
            <span className="tag">{online ? "线上 V" + live : "未发布"}</span></div>
          {online ? <>
            <p>持有链接的人可访问线上应用。链接会随发布切换版本。</p>
            <div className="chips">
              <CopyLink path={visitorUrl} label="复制访客链接"/>
              <a className="plain-btn" href={visitorUrl} target="_blank" rel="noopener">打开线上应用 <Icon name="external" size={14}/></a>
            </div>
          </> : <>
            <p>{draft ? "先发布草稿，获得访客链接。之后再决定是否公开到资源库。" : "应用生成完成后即可发布。"}</p>
            {!!draft && <button className="btn btn-primary" disabled={locked || busy} onClick={() => void change()}>
              {busy ? "发布中…" : "先发布 V" + draft}</button>}
          </>}
        </section>
        <section className="share-library">
          <div className="share-heading"><Icon name="globe" size={17}/>资源库
            <span className={"tag" + (shared ? " is-shared" : "")}>{shared ? "已公开 V" + shared.version : "未公开"}</span>
          </div>
          {!online ? <p>公开后，其他人可在资源库发现并试用这个应用。</p> :
            mode === "remove" && shared ? <>
              <strong>确认从资源库撤下「{shared.title}」？</strong>
              <p>公开作品链接将失效。线上访客链接和其他人已创建的 Remix 副本会保留。</p>
              <div className="share-actions">
                <button className="btn" disabled={busy} onClick={() => switchMode("view")}>取消</button>
                <button className="btn danger" disabled={busy} onClick={() => void change({
                  action: "unshare", expectedRevision: shared.revision,
                })}>确认撤下</button>
              </div>
            </> : shared && mode === "view" ? <>
              <div className="work-line">
                <div><strong>{shared.title}</strong>
                  <small>{shared.author} · {shared.category} · {shared.allowRemix ? "允许 Remix" : "仅体验"}</small></div>
              </div>
              <div className="chips">
                <CopyLink path={resourcePath(shared.id)} label="复制作品链接"/>
                <a className="plain-btn" target="_blank" rel="noopener" href={resourcePath(shared.id)}>查看作品 <Icon name="external" size={14}/></a>
              </div>
              <p>{shared.version !== live ? "当前线上为 V" + live + "，资源库仍保留 V" + shared.version + "。" :
                "资源库保留这个版本。后续发布不会自动更新公开作品。"}</p>
              <div className="share-actions">
                <button className="plain-btn remove-share" disabled={busy} onClick={() => switchMode("remove")}>从资源库撤下</button>
                <button className="btn" disabled={busy || locked} onClick={() => switchMode("edit")}>
                  {shared.version !== live ? "更新到 V" + live : "编辑分享"}</button>
              </div>
            </> : <>
              {draft !== live && <p className="share-warning">将公开线上 V{live}，草稿 V{draft} 尚未发布。</p>}
              {shared && <p>保存后将用线上 V{live} 更新公开作品，并刷新体验环境。</p>}
              <ShareForm initial={shared || { title: draft === live ? project.spec?.appName || "" : "",
                author: "匿名创作者", category: "其他", description: "", allowRemix: false }}
                live={live} busy={busy || locked} cancel={shared ? () => switchMode("view") : undefined}
                submit={metadata => void change({ action: "share", expectedDeploymentId: project.deploymentId!,
                  expectedRevision: shared?.revision ?? null, ...metadata })}/>
            </>}
        </section>
      </>}
    </div>
  </StudioDialog>;
}
