"use client";

import { appPath } from "@/lib/app-path";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { DesignSession } from "@/lib/design/types";
import { designRequest, designRoot, rememberDiscussion, requestId } from "./design/client";
import DiscussionHistory from "./design/DiscussionHistory";
import { Icon } from "./StudioIcons";
import { saveDraft } from "./studioState";
import StudioDialog from "./StudioDialog";
import { ChatFiles, useChatFiles } from "./ChatFiles";

export default function NewProject({ prompt, update, modelName, planning, changeMode, clearSubmitted }: {
  prompt: string; update: (s: string) => void; modelName: string | null;
  planning: boolean; changeMode: (value: boolean) => void; clearSubmitted: (value: string) => void;
}) {
  const router = useRouter();
  const uploads = useChatFiles("home");
  const box = useRef<HTMLTextAreaElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState(false);
  const [discussing, setDiscussing] = useState(false);
  const creating = useRef(false);
  type Attempt = { prompt: string; requestId: string; files: string };
  const attempt = useRef<Attempt | null>(null);
  const direct = useRef<Attempt | null>(null);
  function submission(old: Attempt | null, value: string) {
    const files = uploads.active.key;
    return old?.prompt === value && old.files === files ? old : { prompt: value, requestId: requestId(), files };
  }
  const [plan, setPlan] = useState(false);
  const [audience, setAudience] = useState("");
  const [fields, setFields] = useState("");
  const [goals, setGoals] = useState("");
  const [layout, setLayout] = useState("");
  const details = [prompt.trim(), audience.trim() && "使用者：" + audience.trim(),
    goals.trim() && "主要功能：" + goals.trim(), layout.trim() && "界面和交互：" + layout.trim(),
    fields.trim() && "需要记录：" + fields.trim()].filter(Boolean).join("\n");

  function openDiscussion(id: string) {
    rememberDiscussion(id);
    setHistory(false);
    router.push("/design");
  }

  async function discuss(value: string) {
    setDiscussing(true);
    if (!planning) saveDraft("");
    attempt.current = submission(attempt.current, value);
    const { session } = await designRequest<{ session: DesignSession }>(designRoot, {
      prompt: value, requestId: attempt.current.requestId, attachments: uploads.payload });
    uploads.sent("design:" + session.id);
    clearSubmitted(value);
    openDiscussion(session.id);
  }

  async function create(retryDiscussion = false) {
    const value = prompt.trim();
    if (uploads.pending || value.length < 2 || value.length > 4000 || !modelName || loading || creating.current) return;
    creating.current = true;
    setLoading(true);
    setError("");
    try {
      if (retryDiscussion || planning) {
        await discuss(value);
        return;
      }
      // A lost creation response may already have produced a project. Replay the original key.
      direct.current = submission(direct.current, value);
      const res = await fetch(appPath("/api/projects"), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: value, requestId: direct.current.requestId, attachments: uploads.payload }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (typeof data?.error === "string" && data.code !== "in_progress") direct.current = null;
        throw new Error(data?.error || "创建失败");
      }
      if (data.clarification) {
        direct.current = null;
        await discuss(value);
        return;
      }
      if (!data.project?.slug) throw new Error("未能确认创建结果，请保留原需求并重试。");
      direct.current = null;
      uploads.sent("project:" + data.project.slug);
      saveDraft("");
      router.push("/w/" + data.project.slug);
    } catch (e) {
      creating.current = false;
      setDiscussing(false);
      setError((e as Error).message);
      setLoading(false);
    }
  }

  function fill(s: string) {
    setError("");
    update(s);
    box.current?.focus();
  }

  return <div className="launch" aria-busy={loading}>
    <div className="creation-tools">
      <div className="creation-modes" role="group" aria-label="创建方式">
        <button aria-pressed={!planning} disabled={loading} onClick={() => { changeMode(false); setError(""); }}>
          <Icon name="code" size={16}/>直接开发
        </button>
        <button aria-pressed={planning} disabled={loading} onClick={() => { changeMode(true); setError(""); }}>
          <Icon name="plan" size={16}/>需求讨论
        </button>
      </div>
      <button className="plain-btn" onClick={() => setHistory(true)} disabled={loading}><Icon name="history" size={16}/>讨论历史</button>
    </div>
    <div className="composer-box" {...uploads.handlers(loading)}>
      <textarea ref={box} value={prompt} disabled={loading} aria-label="应用需求"
        onChange={e => { update(e.target.value); setError(""); }}
        placeholder={planning ? "描述一个初步想法，我们一起明确功能、界面和验收方式…" : "描述你想做的游戏、网站、工具或数据应用…"}
        onKeyDown={e => {
          if (!e.nativeEvent.isComposing && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void create();
          }
        }}/>
      <ChatFiles files={uploads} disabled={loading}/>
      <div className="composer-foot">
        <button className="plain-btn" onClick={() => setPlan(true)} disabled={loading}><Icon name="plan" size={16}/>整理需求</button>
        <div className="spacer"/>
        {prompt.length > 3500 && <small role="status">{prompt.length}/4000</small>}
        <button className="btn btn-primary launch-btn" disabled={uploads.pending || !modelName || loading || prompt.trim().length < 2 || prompt.length > 4000} onClick={() => void create()} title="Ctrl / ⌘ + Enter">
          {loading ? <><i className="spinner"/>{discussing ? "开始讨论中…" : "正在创建…"}</> : planning ? "开始讨论" : "开始生成 →"}
        </button>
      </div>
    </div>
    {prompt.length > 4000 && <p className="launch-error" role="alert">需求超过 4000 字，原文已保留。请缩短后再发送。</p>}
    {!modelName ? <p className="discussion-note offline-note" role="status">模型未配置，暂时无法讨论或生成应用。请配置服务端模型后刷新。</p> : (planning || discussing) && <p className="discussion-note" role="status">
      {discussing ? "正在准备讨论，请稍候。尚未创建项目。" : "需求讨论会调用已配置的 AI 模型。确认方案后才创建项目。"}
    </p>}
    {error && <div className="launch-error" role="alert">{error}
      {attempt.current?.prompt === prompt.trim() && <button className="btn btn-sm" onClick={() => void create(true)}>重试讨论</button>}
    </div>}
    {history && <DiscussionHistory close={() => setHistory(false)} choose={openDiscussion}/>}
    {plan && <StudioDialog title="整理需求" close={() => setPlan(false)}>
      <div className="brief">
        <p className="muted">选填你在意的细节。整理后的需求可以继续编辑，填入输入框时不会提交。</p>
        <label>给谁使用？<input value={audience} onChange={e => setAudience(e.target.value)} placeholder="用户角色和使用场景" /></label>
        <label>希望完成哪些操作？<input value={goals} onChange={e => setGoals(e.target.value)} placeholder="主要操作和期待的结果" /></label>
        <label>界面和交互有什么要求？<input value={layout} onChange={e => setLayout(e.target.value)} placeholder="设备、布局和操作方式" /></label>
        <label>需要记录什么？（可选）<input value={fields} onChange={e => setFields(e.target.value)} placeholder="需要保存的信息" /></label>
        <div className="brief-preview">{details || "这里将显示整理好的需求"}</div>
        {details.length > 4000 && <span role="alert">需求超过 4000 字，请精简内容。</span>}
        <button className="btn btn-primary" disabled={!details || details.length > 4000 || details === prompt} onClick={() => {
          setPlan(false); setAudience(""); setFields(""); setGoals(""); setLayout(""); fill(details);
        }}>填入输入框</button>
      </div>
    </StudioDialog>}
  </div>;
}
