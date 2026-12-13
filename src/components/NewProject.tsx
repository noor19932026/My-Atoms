"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { examples, starters } from "./catalog";
import { Icon } from "./StudioIcons";
import { saveDraft } from "./studioState";
import StudioDialog from "./StudioDialog";

export default function NewProject({ prompt, update, browse }: {
  prompt: string; update: (s: string) => void; browse: () => void;
}) {
  const router = useRouter();
  const box = useRef<HTMLTextAreaElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [plan, setPlan] = useState(false);
  const [audience, setAudience] = useState("");
  const [fields, setFields] = useState("");
  const [goals, setGoals] = useState("");
  const details = [prompt.trim(), audience && "使用者：" + audience.trim(), fields && "需要记录：" + fields.trim(),
    goals && "主要功能：" + goals.trim()].filter(Boolean).join("\n");

  async function create() {
    const value = prompt.trim();
    if (value.length < 2 || loading) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/projects", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "创建失败");
      saveDraft("");
      router.push("/w/" + data.project.slug);
    } catch (e) {
      setError((e as Error).message);
      setLoading(false);
    }
  }

  function fill(s: string) {
    setError("");
    update(s);
    box.current?.focus();
  }

  return <div className="launch">
    <div className="composer-box">
      <textarea ref={box} value={prompt} disabled={loading} maxLength={4000} aria-label="应用需求"
        onChange={e => { update(e.target.value); setError(""); }}
        placeholder="描述你想做的应用，例如：为我的工作室做一个预约系统…"
        onKeyDown={e => {
          if (!e.nativeEvent.isComposing && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void create();
          }
        }}/>
      <div className="composer-foot">
        <button className="icon-btn add-example" title="从模板开始" aria-label="从模板开始" disabled={loading} onClick={browse}><Icon name="plus" size={20}/></button>
        <button className="plain-btn" onClick={() => setPlan(true)} disabled={loading}><Icon name="plan" size={16}/>整理需求</button>
        <div className="spacer"/>
        {prompt.length > 3500 && <small>{prompt.length}/4000</small>}
        <button className="btn btn-primary launch-btn" disabled={loading || prompt.trim().length < 2} onClick={() => void create()} title="Ctrl / ⌘ + Enter">
          {loading ? <><i className="spinner"/>正在创建…</> : "开始生成 →"}
        </button>
      </div>
    </div>
    {error && <p className="launch-error" role="alert">{error}</p>}
    <div className="chips examples">
      {starters.map(item => <button key={item.id} className="chip" type="button" disabled={loading}
        onClick={() => fill(examples.find(ex => ex.id === item.id)!.prompt)}>
        <Icon name={item.icon} size={16}/>{item.label}
      </button>)}
    </div>
    {plan && <StudioDialog title="整理需求" close={() => setPlan(false)}>
      <div className="brief">
        <p className="muted">补充几项关键信息，整理后可以继续编辑。这一步只在本地进行。</p>
        <label>给谁使用？<input value={audience} onChange={e => setAudience(e.target.value)} placeholder="例如，工作室前台" /></label>
        <label>需要记录什么？<input value={fields} onChange={e => setFields(e.target.value)} placeholder="例如，会员姓名、课程、预约日期" /></label>
        <label>希望完成哪些操作？<input value={goals} onChange={e => setGoals(e.target.value)} placeholder="例如，按日期查询、登记会员" /></label>
        <div className="brief-preview">{details || "这里将显示整理好的需求"}</div>
        {details.length > 4000 && <span role="alert">需求超过 4000 字，请精简内容。</span>}
        <button className="btn btn-primary" disabled={!details || details.length > 4000 || details === prompt} onClick={() => {
          setPlan(false); setAudience(""); setFields(""); setGoals(""); fill(details);
        }}>填入输入框</button>
      </div>
    </StudioDialog>}
  </div>;
}
