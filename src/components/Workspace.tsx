"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import CodePane from "./CodePane";
import PreviewPane from "./PreviewPane";
import type { ChatLine, Diagnostic, Project, Run, RunEvent } from "@/lib/types";
import type { Proposal } from "@/lib/review";
import { ComparePanel, DiagnosticPanel, ProposalCard, type ReviewAction } from "./ReviewPanels";

interface VersionLite {
  id: string;
  label: string;
  createdAt: number;
  fileCount: number;
}

const TERMINAL = new Set(["ready", "failed", "cancelled", "deployed"]);
const STATUS: Record<string, string> = {
  queued: "排队中", planning: "理解需求", scaffolding: "整理结构", implementing: "生成文件",
  verifying: "编译校验", repairing: "修复中", ready: "已就绪", failed: "生成失败",
  cancelled: "已取消", deployed: "已发布",
};

function Activity({ events, run }: { events: RunEvent[]; run: Run | null }) {
  const files = events.filter(e => e.type === "file.updated").map(e => String(e.data.path));
  return <div className="activity">
    {events.map(({ seq, type, data }) => {
      if (type === "file.updated") {
        if (files[0] !== data.path) return null;
        return <details key={seq} className="activity-files">
          <summary>已生成 {files.length} 个文件</summary>
          {files.map(path => <div className="mono" key={path}>{path}</div>)}
        </details>;
      }
      let title = "";
      let note = "";
      let state = "";
      switch (type) {
        case "run.status":
          if (TERMINAL.has(String(data.status))) return null;
          title = run?.mode === "restore" ? "检查历史版本" : STATUS[String(data.status)];
          break;
        case "assistant.reply":
          title = data.source === "llm" ? "模型规划 · " + run?.model :
            run?.model === "本地引擎" ? "本地规则" : "已回退到本地规则";
          break;
        case "build.passed":
          title = run?.mode === "restore" ? "历史产物校验通过" : "编译通过";
          note = String(data.ms) + " ms · " + Math.round(Number(data.bytes) / 1024) + " KB";
          state = "ok";
          break;
        case "preview.ready": title = "预览已更新"; state = "ok"; break;
        case "run.done":
          if (data.unchanged) title = "没有变化，保留原版";
          else if (data.status !== "ready") { title = String(data.error || "任务已取消"); state = "err"; }
          break;
      }
      return title ? <div key={seq} className={"log " + state}><span className="dot" />
        <div className="log-body"><div className="log-title">{title}</div>{note && <div className="log-desc">{note}</div>}</div>
      </div> : null;
    })}
    {!events.length && <div className="muted">等待任务事件…</div>}
  </div>;
}

export default function Workspace(props: {
  project: Project;
  initialFiles: Record<string, string>;
  initialVersions: VersionLite[];
  initialRun: Run | null;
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
  const [menu, setMenu] = useState(false);
  const [focus, setFocus] = useState(false);
  const [showLog, setShowLog] = useState<boolean | null>(null);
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
    const res = await fetch(projectUrl, { cache: "no-store" });
    if (!res.ok) throw new Error("工作台同步失败，请刷新页面");
    const data = await res.json();
    setProject(data.project);
    setFiles(data.files);
    setVersions(data.versions);
    setBalance(data.balance);
    setMessages(data.history);
    setProposal(data.proposal);
    setDiagnostics(data.diagnostics);
    setEvents(data.events);
    setRun(data.runs.at(-1) || null);
  }, [projectUrl]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 3800);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [messages, running, focus, proposal, recheck]);

  const activeId = running ? run.id : null;
  useEffect(() => {
    if (!activeId) return;
    const stream = new EventSource("/api/runs/" + activeId + "/stream");
    stream.onopen = () => setDisconnected(false);
    stream.onerror = () => setDisconnected(true);
    stream.onmessage = (message) => {
      const ev: RunEvent = JSON.parse(message.data);
      setEvents(prev => prev.some(item => item.seq === ev.seq) ? prev : [...prev, ev]);
      if (ev.type === "run.status" && !TERMINAL.has(String(ev.data.status))) {
        setRun(prev => prev && { ...prev, status: ev.data.status as Run["status"] });
      }
      if (ev.type === "preview.ready") setTab("preview");
      if (ev.type === "run.done") {
        stream.close();
        setDisconnected(false);
        void refresh().catch(err => { setDisconnected(true); showError(err); });
      }
    };
    return () => stream.close();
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

  async function review(action: ReviewAction) {
    if (!proposal || locked) return;
    setBusy(true);
    try {
      const data = await post(projectUrl + "/proposals/" + proposal.id, { action });
      setRecheck(false);
      if (data.run && !data.replay) {
        setProposal(null);
        setMessages(lines => [...lines, { role: "me", text: proposal.prompt }]);
        setEvents([]);
        setRun(data.run);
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
        setEvents([]);
        setRun(data.run);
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
      setEvents([]);
      setRun(data.run);
    } catch (error) { showError(error); } finally { setBusy(false); }
  }

  async function copyLink(path: string) {
    try {
      await navigator.clipboard.writeText(window.location.origin + path);
      setToast("访客链接已复制");
    } catch { setToast("可从「打开线上」复制访客链接"); }
  }

  async function publish(id: string) {
    if (id !== versions[0]?.id && !window.confirm("将线上应用切换到此历史版本？草稿和线上记录会保留。")) return;
    setMenu(false);
    setBusy(true);
    try {
      const data = await post(projectUrl + "/publish", {
        versionId: id, expectedDeploymentId: project.deploymentId || null,
      });
      setProject(p => ({ ...p, deploymentId: data.deploymentId, publishedVersionId: data.versionId, deployUrl: data.url }));
      await copyLink(data.url);
    } catch (error) { showError(error); } finally { setBusy(false); }
  }

  return (
    <div className={"ws" + (focus ? " focused" : "") + (showLog === null ? "" : showLog ? " show-log" : " hide-log")}>
      <header className="ws-bar">
        <Link href="/" className="logo" title="返回首页" aria-label="返回首页"><div className="logo-mark">A</div></Link>
        <div className="ws-title">
          <span className="name">{project.spec?.appName || project.name}</span>
          {run && <span className={"badge " + (running ? "badge-amber" : run.status === "failed" ? "badge-red" : "badge-green")}>
            <i className={"dot" + (running ? " pulse" : "")} />{STATUS[run.status]}
          </span>}
        </div>
        <div className="spacer" />
        <span className="version-state">草稿 V{versions.length} · {liveLabel}</span>
        {project.deployUrl && <a className="btn btn-sm live-link" href={project.deployUrl} target="_blank" rel="noreferrer">打开线上 ↗</a>}
        <div className="menu">
          <button className="btn btn-sm" aria-expanded={menu} onClick={() => setMenu(!menu)}>版本 {versions.length} ▾</button>
          {menu && <div className="menu-pop" onKeyDown={e => { if (e.key === "Escape") setMenu(false); }}>
            <div className="menu-item muted">恢复只更新草稿，发布才会改变线上页面。业务数据保留。</div>
            {versions.map((v, i) => <div key={v.id} className="menu-item">
              <span>V{versions.length - i} · {v.label}
                <div className="t">{i === 0 && "草稿 "}{liveIndex === i && "线上 "}{v.fileCount} 文件</div>
              </span>
              {i > 0 && <button className="btn btn-sm" onClick={() => compare(v.id)}>对比</button>}
              {i > 0 && <button className="btn btn-sm" disabled={locked} onClick={() => void restore(v.id)}>恢复草稿</button>}
              {liveIndex !== i && <button className="btn btn-sm" disabled={locked} onClick={() => void publish(v.id)}>发布</button>}
            </div>)}
            {project.deployUrl && <div className="menu-item">
              <a href={project.deployUrl} target="_blank" rel="noreferrer">打开线上 ↗</a>
              <button className="btn btn-sm" onClick={() => void copyLink(project.deployUrl!)}>复制访客链接</button>
            </div>}
            <a className="menu-item" href={projectUrl + "/export"} download>导出当前源码 JSON ↓</a>
          </div>}
        </div>
        <a className="btn btn-sm export-btn" href={projectUrl + "/export"} download>导出</a>
        <button className="btn btn-primary btn-sm" disabled={locked || !versions.length || liveIndex === 0}
          onClick={() => void publish(versions[0].id)}>{liveIndex === 0 ? "已发布" : "发布草稿"}</button>
      </header>
      <main className="ws-body">
        <section className="panel ws-left">
          <div className="panel-head"><strong>项目对话</strong>
            <span className="muted">{project.spec ? project.spec.collections.length + " 个模块" : "规划中"}</span>
          </div>
          <div className="panel-body" ref={chatRef}>
            <div className="chat" aria-live="polite">
              {messages.map((line, index) => <div key={index} className={"msg" + (line.role === "me" ? " msg-me" : "")}>
                {line.role === "ai" && <div className="agent-name">Atoms Mini {line.source && <span> · {line.source}</span>}</div>}
                <div className="bubble">{line.text}</div>
                {line.choices && <div className="chips">{line.choices.map(c =>
                  <button className="chip" key={c} disabled={locked} onClick={() => void send(c)}>{c}</button>)}</div>}
              </div>)}
              {proposal && <ProposalCard proposal={proposal} base={versions.length} disabled={locked} recheck={recheck}
                onAction={action => void review(action)} onEdit={() => {
                  setInput(proposal.prompt);
                  inputRef.current?.focus();
                  setToast("编辑后发送，新方案会替换当前方案");
                }} />}
              {busy && !running && <div className="bubble bubble-note" role="status"><span className="spinner" />正在处理…</div>}
              {running && <div className="bubble bubble-note">
                <span className="spinner" /> {STATUS[run.status]}
                {disconnected && <button className="btn btn-sm" onClick={() => void refresh().catch(showError)}>重新同步</button>}
              </div>}
            </div>
          </div>
          <div className="composer">
            <textarea ref={inputRef} value={input} onChange={e => setInput(e.target.value)} maxLength={4000}
              placeholder="继续描述要改的地方，或询问当前功能…" aria-label="项目对话"
              onKeyDown={e => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }} />
            <div className="composer-row">
              <button className="btn btn-ghost btn-sm" disabled={locked} onClick={() => void send("这个应用有哪些字段？")}>查看字段</button>
              {running ? <button className="btn btn-sm" onClick={() => void post("/api/runs/" + run.id + "/cancel", {}).catch(showError)}>停止</button>
                : <button className="btn btn-primary btn-sm" onClick={() => void send()} disabled={!input.trim() || busy}>发送 ⏎</button>}
            </div>
          </div>
        </section>
        <section className="panel work-pane">
          <div className="panel-head">
            <div className="tabs">
              <button className={"tab" + (tab === "preview" ? " active" : "")} onClick={() => setTab("preview")}>预览</button>
              <button className={"tab" + (tab === "code" ? " active" : "")} onClick={() => setTab("code")}>代码</button>
              <button className={"tab" + (tab === "compare" ? " active" : "")} onClick={() => compare()}>对比</button>
              <button className={"tab" + (tab === "diagnose" ? " active" : "")} onClick={() => setTab("diagnose")}>
                诊断{diagnostics.length > 0 && <i className="diag-indicator" />}</button>
            </div>
            <div className="tabs">
              {!focus && <button className={"tab log-toggle" + (showLog ? " active" : "")} aria-pressed={showLog ?? undefined} onClick={() => setShowLog(showLog === null ? window.innerWidth < 1080 : !showLog)}>活动</button>}
              <button className="tab" onClick={() => setFocus(!focus)}>{focus ? "退出放大" : "放大 ↗"}</button>
            </div>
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
        <aside className="panel ws-right">
          <div className="panel-head">运行活动<button className="tab" aria-label="收起活动" onClick={() => setShowLog(false)}>×</button></div>
          <div className="panel-body">
            <div className="stat-row">
              <div className="stat-mini"><div className="k">文件</div><div className="v">{Object.keys(files).length}</div></div>
              <div className="stat-mini"><div className="k">版本</div><div className="v">{versions.length}</div></div>
              <div className="stat-mini"><div className="k">模拟积分</div><div className="v">{balance}</div></div>
            </div>
            <Activity events={events} run={run}/>
          </div>
        </aside>
      </main>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
