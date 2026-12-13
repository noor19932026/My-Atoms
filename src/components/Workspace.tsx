"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodePane from "./CodePane";
import PreviewPane from "./PreviewPane";
import type { ChatLine, Diagnostic, Project, Run, RunEvent } from "@/lib/types";
import type { Proposal } from "@/lib/review";
import { ComparePanel, DiagnosticPanel, ProposalCard, type ReviewAction } from "./ReviewPanels";
import { STATUS, TaskSteps, VersionCard, linkResults } from "./RunHistory";
import type { VersionLite } from "./RunHistory";
import { Icon, Mark } from "./StudioIcons";
import StudioDialog from "./StudioDialog";
import ShareDialog from "./community/ShareDialog";
import { projectTitle, rememberProject } from "./studioState";

const TERMINAL = new Set(["ready", "failed", "cancelled", "deployed"]);
const tools = [
  ["preview", "预览", "eye"], ["code", "代码", "code"],
  ["compare", "对比", "compare"], ["diagnose", "诊断", "pulse"],
] as const;

export default function Workspace(props: {
  project: Project;
  initialFiles: Record<string, string>;
  initialVersions: VersionLite[];
  initialRun: Run | null;
  initialRuns: Run[];
  initialHistory: ChatLine[];
  initialProposal: Proposal | null;
  initialDiagnostics: Diagnostic[];
  modelEnabled: boolean;
  initialEvents: RunEvent[];
  initialBalance: number;
  initialPreviewUrl: string | null;
}) {
  const [project, setProject] = useState(props.project);
  const [files, setFiles] = useState(props.initialFiles);
  const [versions, setVersions] = useState(props.initialVersions);
  const [run, setRun] = useState(props.initialRun);
  const [events, setEvents] = useState(props.initialEvents);
  const eventCursor = useRef({ runId: props.initialRun?.id, seq: props.initialEvents.at(-1)?.seq ?? 0 });
  const refreshId = useRef(0);
  const [balance, setBalance] = useState(props.initialBalance);
  const [messages, setMessages] = useState(props.initialHistory);
  const [tab, setTab] = useState<"preview" | "code" | "compare" | "diagnose">("preview");
  const [proposal, setProposal] = useState(props.initialProposal);
  const [diagnostics, setDiagnostics] = useState(props.initialDiagnostics);
  const [recheck, setRecheck] = useState(false);
  const [from, setFrom] = useState<string>();
  const [reload, setReload] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [menu, setMenu] = useState(false);
  const [focus, setFocus] = useState(false);
  const [runs, setRuns] = useState(props.initialRuns);
  const [projectMenu, setProjectMenu] = useState(false);
  const [activity, setActivity] = useState(false);
  const [otherProjects, setOtherProjects] = useState<Project[]>([]);
  const [toast, setToast] = useState("");
  const [disconnected, setDisconnected] = useState(false);
  const chatRef = useRef<HTMLDivElement>(null);
  const running = !!run && !TERMINAL.has(run.status);
  const locked = busy || running;
  const projectUrl = "/api/projects/" + project.id;
  const liveIndex = versions.findIndex(v => v.id === project.publishedVersionId);
  const liveLabel = liveIndex < 0 ? "未发布" : "线上 V" + (versions.length - liveIndex);
  const preview = project.draftVersionId ? "/api/preview/" + project.id + "?v=" + project.draftVersionId : props.initialPreviewUrl;
  const showError = useCallback((error: unknown) => {
    setToast(error instanceof Error ? error.message : "操作失败，请重试");
  }, []);

  const refresh = useCallback(async () => {
    const request = ++refreshId.current;
    const res = await fetch(projectUrl, { cache: "no-store" });
    if (!res.ok) throw new Error("工作台同步失败，请刷新页面");
    const data = await res.json();
    const latest: Run | null = data.runs.at(-1) || null;
    const seq = data.events.at(-1)?.seq ?? 0;
    if (request !== refreshId.current || (latest?.id === eventCursor.current.runId && seq < eventCursor.current.seq)) return;
    eventCursor.current = { runId: latest?.id, seq };
    setDisconnected(false);
    setProject(data.project);
    setFiles(data.files);
    setVersions(data.versions);
    setBalance(data.balance);
    setMessages(data.history);
    setProposal(data.proposal);
    setDiagnostics(data.diagnostics);
    setEvents(data.events);
    setRuns(data.runs);
    setRun(latest);
  }, [projectUrl]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 3800);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [messages, running, focus, proposal, recheck]);

  useEffect(() => {
    rememberProject(props.project.id);
    const url = new URL(window.location.href);
    if (url.searchParams.get("share") === "1") {
      setSharing(true);
      url.searchParams.delete("share");
      window.history.replaceState(null, "", url);
    }
  }, [props.project.id]);
  useEffect(() => {
    if (!projectMenu) return;
    const controller = new AbortController();
    void fetch("/api/projects", { cache: "no-store", signal: controller.signal })
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data) setOtherProjects(data.projects.filter((p: Project) => p.id !== props.project.id)); })
      .catch(() => { if (!controller.signal.aborted) setToast("未能读取其他项目"); });
    return () => controller.abort();
  }, [projectMenu, props.project.id]);

  const activeId = running ? run.id : null;
  useEffect(() => {
    if (!activeId) return;
    const stream = new EventSource("/api/runs/" + activeId + "/stream");
    let closed = false;
    stream.onopen = () => setDisconnected(false);
    stream.onerror = () => setDisconnected(true);
    stream.onmessage = (message) => {
      if (closed || activeId !== eventCursor.current.runId) return;
      const ev: RunEvent = JSON.parse(message.data);
      // Ignore replay before it can change the tab, status or trigger a second refresh.
      if (ev.seq > eventCursor.current.seq) {
        eventCursor.current.seq = ev.seq;
        setEvents(prev => [...prev, ev]);
      } else if (ev.type !== "run.done") {
        return;
      }
      // A snapshot may already contain run.done while its status still says running.
      // Even then, close this stream once and load the committed version.
      if (ev.type === "run.status" && !TERMINAL.has(String(ev.data.status))) {
        setRun(prev => prev && { ...prev, status: ev.data.status as Run["status"] });
      }
      if (ev.type === "preview.ready") setTab("preview");
      if (ev.type === "run.done") {
        closed = true;
        stream.close();
        setDisconnected(false);
        void refresh().catch(err => { setDisconnected(true); showError(err); });
      }
    };
    return () => { closed = true; stream.close(); };
  }, [activeId, refresh, showError]);

  async function post(url: string, payload: object) {
    const res = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 409) {
        await refresh();
        setRecheck(!!data.recheck);
      }
      throw new Error(data.error || "操作失败，请重试");
    }
    return data;
  }

  const report = useCallback(async (status: number, reason?: string) => {
    if (!project.draftVersionId) return;
    try {
      const response = await fetch(projectUrl + "/diagnostics", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "report", status, reason, versionId: project.draftVersionId }),
      });
      if (response.ok) setDiagnostics((await response.json()).diagnostics);
    } catch { setToast("无法连接诊断服务，请检查网络"); }
  }, [projectUrl, project.draftVersionId]);

  function compare(version?: string) {
    setMenu(false);
    setFrom(version);
    setTab("compare");
  }

  function followRun(task: Run, replacePending = false) {
    refreshId.current++;
    eventCursor.current = { runId: task.id, seq: 0 };
    setDisconnected(false);
    setMessages(lines => [
      ...(replacePending ? lines.slice(0, -1) : lines),
      { role: "me", text: task.prompt, runId: task.id },
    ]);
    setEvents([]);
    setRun(task);
  }

  async function review(action: ReviewAction) {
    if (!proposal || locked) return;
    setBusy(true);
    try {
      const data = await post(projectUrl + "/proposals/" + proposal.id, { action });
      setRecheck(false);
      if (data.run && !data.replay) {
        setProposal(null);
        followRun(data.run);
      } else {
        await refresh();
        if (action === "cancel") setToast("已取消，草稿未改变");
      }
    } catch (error) { showError(error); } finally { setBusy(false); }
  }

  async function send(choice?: string) {
    const prompt = (choice || input).trim();
    if (!prompt || locked) return;
    setBusy(true);
    if (!choice) setInput("");
    setMessages(m => [...m.map(line => ({ ...line, choices: undefined })), { role: "me", text: prompt }]);
    try {
      const data = await post(projectUrl + "/runs", { prompt });
      if (data.proposal || data.exchange) {
        await refresh();
        if (data.proposal) setRecheck(false);
      } else {
        followRun(data.run, true);
      }
    } catch (error) {
      if (!choice) setInput(prompt);
      showError(error);
      await refresh().catch(showError);
    } finally {
      setBusy(false);
    }
  }

  async function restore(id: string) {
    setMenu(false);
    setBusy(true);
    try {
      const data = await post(projectUrl + "/restore", { versionId: id });
      followRun(data.run);
    } catch (error) { showError(error); } finally { setBusy(false); }
  }

  async function copyLink(path: string) {
    try {
      await navigator.clipboard.writeText(window.location.origin + path);
      setToast("访客链接已复制");
    } catch { setToast("可从「打开线上」复制访客链接"); }
  }

  async function publish(id: string, fromShare = false) {
    if (id !== versions[0]?.id && !window.confirm("将线上应用切换到此历史版本？草稿和线上记录会保留。")) return;
    setMenu(false);
    setBusy(true);
    try {
      const data = await post(projectUrl + "/publish", {
        versionId: id, expectedDeploymentId: project.deploymentId || null,
      });
      setProject(p => ({ ...p, deploymentId: data.deploymentId, publishedVersionId: data.versionId, deployUrl: data.url }));
      if (!fromShare) await copyLink(data.url);
    } catch (error) {
      if (fromShare) throw error;
      showError(error);
    } finally { setBusy(false); }
  }

  const results = useMemo(() => linkResults(messages, runs, versions), [messages, runs, versions]);
  const title = projectTitle(project);
  const moduleName = project.spec?.collections[0]?.label;
  const currentTime = (ts: number) => new Date(ts).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  });
  const suggest = (value: string) => {
    setInput(value);
    inputRef.current?.focus();
  };

  return (
    <div className={"ws" + (focus ? " focused" : "")}>
      <header className="ws-bar">
        <div className="ws-name">
          <Link href="/" className="logo" title="返回首页" aria-label="返回首页"><Mark size={25}/></Link>
          <button className="title-picker" onClick={() => setProjectMenu(true)} title={title}>
            <span>{title}</span><Icon name="down" size={15}/>
          </button>
          <div className="spacer"/>
          <span className="compact-live">{liveLabel}</span>
          <button className="history-btn" title="版本历史" aria-haspopup="dialog" onClick={() => setMenu(true)}>
            <Icon name="history" size={17}/>版本 {versions.length} ▾
          </button>
        </div>
        <div className="ws-tools">
          <div className="tool-list">
            {tools.map(([key, name, icon]) => <button className="tab" key={key} aria-pressed={tab === key}
              onClick={() => key === "compare" ? compare() : setTab(key)}>
              <Icon name={icon} size={16}/>{name}
              {key === "diagnose" && diagnostics.length > 0 && <i className="diag-indicator" />}
            </button>)}
          </div>
          <div className="spacer"/>
          <span className="version-state">草稿 V{versions.length} · {liveLabel}</span>
          {project.deployUrl && <a className="icon-btn live-link" title="打开线上" aria-label="打开线上" href={project.deployUrl} target="_blank" rel="noreferrer"><Icon name="external"/></a>}
          <a className="plain-btn export-btn" href={projectUrl + "/export"} title="导出当前源码 JSON" download><Icon name="download" size={16}/>导出</a>
          <button className="btn share-btn" aria-label="分享" title="分享应用" aria-haspopup="dialog"
            onClick={() => setSharing(true)}><Icon name="share" size={15}/><span>分享</span></button>
          <button className="btn btn-primary publish-btn" disabled={locked || !versions.length || liveIndex === 0}
            onClick={() => void publish(versions[0].id)}>{liveIndex === 0 ? "已发布" : "发布草稿"}</button>
        </div>
      </header>
      <main className="ws-body">
        <section className="panel ws-left" aria-label="历史会话">
          <div className="panel-body" ref={chatRef}>
            <div className="chat" aria-live="polite">
              {messages.map((line, index) => {
                const result = results.get(index);
                const runId = line.runId || result?.task.id;
                return <div key={runId ? line.role + ":" + runId : index} data-run-id={runId}
                  className={"msg" + (line.role === "me" ? " msg-me" : "")}>
                  {line.role === "ai" && <div className="agent-name">
                    <span className="bot"><Icon name="spark" size={16}/></span>Atoms Mini
                    {line.source && <small>{line.source}</small>}
                    {result && <time>{currentTime(result.task.startedAt)}</time>}
                  </div>}
                  {result && <TaskSteps task={result.task} events={result.task.id === run?.id ? events : undefined}/>}
                  <div className="bubble">{line.text}</div>
                  {result?.version && <VersionCard version={result.version} number={versions.length - result.index}
                    current={result.index === 0} live={result.index === liveIndex} history={() => setMenu(true)}
                    inspect={() => result.index === 0 ? setTab("preview") : compare(result.version!.id)} />}
                  {line.choices && <div className="chips">{line.choices.map(c =>
                    <button className="chip" key={c} disabled={locked} onClick={() => void send(c)}>{c}</button>)}</div>}
                </div>;
              })}
              {proposal && <ProposalCard proposal={proposal} base={versions.length} disabled={locked} recheck={recheck}
                onAction={action => void review(action)} onEdit={() => {
                  setInput(proposal.prompt);
                  inputRef.current?.focus();
                  setToast("编辑后发送，新方案会替换当前方案");
                }} />}
              {busy && !running && <div className="bubble bubble-note" role="status"><span className="spinner" />正在处理…</div>}
              {running && <div className="msg">
                <div className="agent-name"><span className="bot"><Icon name="spark" size={16}/></span>Atoms Mini</div>
                <TaskSteps key={run.id} events={events} task={run} running />
                {disconnected && <button className="btn btn-sm" onClick={() => void refresh().catch(showError)}>重新同步</button>}
              </div>}
            </div>
          </div>
          <div className="composer">
            <div className="suggestions">
              <button className="chip" disabled={locked} onClick={() => void send("这个应用有哪些字段？")}>查看字段</button>
              {moduleName && <button className="chip" disabled={locked} onClick={() => suggest("给" + moduleName + "加一个来源字段")}>添加字段</button>}
              <button className="chip" disabled={locked} onClick={() => suggest("把主题色换成绿色")}>修改主题色</button>
            </div>
            <div className="chat-box">
              <textarea ref={inputRef} value={input} onChange={e => setInput(e.target.value)} maxLength={4000}
                placeholder="继续描述你的想法，或询问当前功能…" aria-label="项目对话"
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }} />
              <div className="composer-row">
                <span><Icon name="coin" size={15}/>模拟积分 {balance}</span>
                {running ? <button className="btn btn-sm" onClick={() => void post("/api/runs/" + run.id + "/cancel", {}).catch(showError)}>停止</button>
                  : <button className="btn btn-primary btn-sm" onClick={() => void send()} disabled={!input.trim() || busy}>发送 ⏎</button>}
              </div>
            </div>
          </div>
        </section>
        <section className="panel work-pane" aria-label="应用工作区">
          <div className="work-actions">
            <button className="plain-btn" onClick={() => setActivity(true)} title="查看最近一次运行">
              <Icon name="pulse" size={15}/>活动
            </button>
            <button className="plain-btn" onClick={() => setFocus(!focus)}>{focus ? "退出放大" : "放大 ↗"}</button>
          </div>
          <div className="preview-slot" hidden={tab !== "preview"}>
            <PreviewPane key={reload} url={preview} report={report} onDiagnose={() => setTab("diagnose")} />
          </div>
          {tab === "code" && <CodePane files={files} />}
          {tab === "compare" && <ComparePanel key={(from || "") + versions.length} url={projectUrl} versions={versions}
            initialFrom={from} live={project.publishedVersionId} />}
          {tab === "diagnose" && <DiagnosticPanel items={diagnostics} versions={versions} url={projectUrl}
            modelEnabled={props.modelEnabled} onCompare={() => compare()}
            onCite={id => {
              void post(projectUrl + "/diagnostics", { action: "cite", diagnosticId: id })
                .then(refresh).then(() => { setFocus(false); inputRef.current?.focus(); }).catch(showError);
            }}
            onReload={() => { setReload(n => n + 1); setTab("preview"); void refresh().catch(showError); }} />}
        </section>
      </main>
      {sharing && <ShareDialog project={project} draft={versions.length} live={liveIndex < 0 ? 0 : versions.length - liveIndex}
        locked={locked} close={() => setSharing(false)} publish={() => publish(versions[0].id, true)} refresh={refresh}/>}
      {menu && <StudioDialog title="版本历史" close={() => setMenu(false)} side>
        <div className="version-menu">
          <p className="muted">恢复只更新草稿，发布才会改变线上页面。业务数据保留。</p>
          {!versions.length && <p>生成完成后，版本将出现在这里。</p>}
          {versions.map((v, i) => <article key={v.id} className={"version-item" + (i === 0 ? " current" : "")}>
            <div className="version-meta"><b>V{versions.length - i}</b>{i === 0 && <span>草稿</span>}{liveIndex === i && <span>线上</span>}<time>{currentTime(v.createdAt)}</time></div>
            <p>{v.label}</p>
            <div className="chips"><small>{v.fileCount} 个文件</small><div className="spacer"/>
              {i > 0 && <button className="btn btn-sm" onClick={() => compare(v.id)}>对比</button>}
              {i > 0 && <button className="btn btn-sm" disabled={locked} onClick={() => void restore(v.id)}>恢复草稿</button>}
              {liveIndex !== i && <button className="btn btn-sm" disabled={locked} onClick={() => void publish(v.id)}>发布</button>}
            </div>
          </article>)}
          {project.deployUrl && <div className="chips">
            <a className="btn" href={project.deployUrl} target="_blank" rel="noreferrer">打开线上 ↗</a>
            <button className="btn" onClick={() => void copyLink(project.deployUrl!)}>复制访客链接</button>
          </div>}
          <a className="plain-btn" href={projectUrl + "/export"} download>导出当前源码 JSON <Icon name="download" size={15}/></a>
          {toast && <div role="status">{toast}</div>}
        </div>
      </StudioDialog>}
      {projectMenu && <StudioDialog title="项目导航" close={() => setProjectMenu(false)} side>
        <div className="project-menu">
          <Link href="/"><Icon name="home"/>首页</Link>
          <Link href="/resources"><Icon name="compass"/>资源库</Link>
          <Link href="/templates"><Icon name="grid"/>模板</Link>
          <Link href="/projects"><Icon name="folder"/>我的项目</Link>
          <small>当前项目</small><strong>{title}</strong>
          {otherProjects.length > 0 && <small>切换项目</small>}
          {otherProjects.slice(0,10).map(p => <Link key={p.id} href={"/w/" + p.slug} prefetch={false}>
            <Icon name="layers"/>{projectTitle(p)}</Link>)}
        </div>
      </StudioDialog>}
      {activity && <StudioDialog title="运行活动" close={() => setActivity(false)} side>
        <div className="task-panel">
          <small>最近一次任务</small>
          <div className="chips"><span>{Object.keys(files).length} 个文件</span><span>{versions.length} 个版本</span><span>模拟积分 {balance}</span></div>
          {run && <><strong>{run.prompt}</strong><TaskSteps key={"activity-"+run.id} task={run} events={events} running={running} expanded/></>}
        </div>
      </StudioDialog>}
      {toast && !menu && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
