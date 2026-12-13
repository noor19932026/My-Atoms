"use client";

import { useEffect, useState } from "react";
import type { Proposal, Review, Comparison } from "@/lib/review";
import type { Diagnostic } from "@/lib/types";

type VersionChoice = { id: string; label: string; createdAt: number };
export type ReviewAction = "confirm" | "cancel" | "refresh";

function Changes({ review, proposal }: { review: Review; proposal?: Proposal }) {
  return <div className="changes">
    {review.changes.map((item, i) => {
      const impact = proposal?.impacts?.find(stat => stat.index === i);
      const mode = item.before == null ? "add" : item.after == null ? "remove" : "edit";
      return <div className={"change " + mode} key={i}>
        <div className="change-head">
          <b>{mode === "add" ? "新增" : mode === "remove" ? "移除" : "调整"}</b>
          <strong>{item.area} · {item.label}</strong>
        </div>
        <div className="change-values">
          {item.before != null && <del>{item.before}</del>}
          {mode === "edit" && <span> → </span>}
          {item.after != null && <ins>{item.after}</ins>}
        </div>
        {proposal && item.risk && <div className="risk">
          {impact ? <>
            {impact.count} 条{item.risk.check === "missing" ? "缺值" : item.risk.check === "options" ? "选项不匹配" :
              item.risk.check === "filled" ? "有值" : "受影响"} · 手工 {impact.manual} / 模拟 {impact.sample}
          </> : "未统计，暂时无法应用"}
          <div>{mode === "remove" ? "新版不再显示，历史值保留。" : "历史数据不会自动转换，编辑时可能需要补填或调整。"}</div>
        </div>}
        {proposal && mode === "add" && item.after?.includes("选填") && <small>旧记录可留空</small>}
      </div>;
    })}
    {review.unchanged.length > 0 && <div className="unchanged">保持不变 · {review.unchanged.join("、")}</div>}
  </div>;
}

export function ProposalCard({ proposal, base, disabled, recheck, onAction, onEdit }: {
  proposal: Proposal;
  base: number;
  disabled: boolean;
  recheck: boolean;
  onAction: (action: ReviewAction) => void;
  onEdit: () => void;
}) {
  const hasRisk = proposal.changes.some(c => c.risk);
  return <section aria-label="待确认方案" className="proposal-card">
    <div className="proposal-title"><strong>待确认方案</strong><span>基于 V{base}</span></div>
    <div className="proposal-meta">
      {proposal.source === "llm" ? proposal.model : proposal.model === "本地引擎" ? "本地规则" : "模型未采用 · 本地规则"}
      {" · "}{proposal.changes.length} 项变化
    </div>
    <p>{proposal.prompt}</p>
    <Changes review={proposal} proposal={proposal} />
    {hasRisk && <div className="review-note">仅统计你的预览记录 · {new Date(proposal.createdAt).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai" })}</div>}
    <div className="review-note">应用后生成新草稿，线上保持不变。{proposal.model !== "本地引擎" && "规划可能已消耗模型额度，确认时不再调用模型。"}</div>
    {recheck && <div role="alert" className="risk">统计已过期。请刷新分析后再次确认。</div>}
    <button className="btn btn-primary" disabled={disabled || recheck || !proposal.impacts}
      onClick={() => onAction("confirm")}>应用到草稿</button>
    <div className="review-buttons">
      <button className="btn btn-ghost btn-sm" disabled={disabled} onClick={onEdit}>调整方案</button>
      {hasRisk && <button className="btn btn-ghost btn-sm" disabled={disabled} onClick={() => onAction("refresh")}>刷新分析</button>}
      <button className="btn btn-ghost btn-sm" disabled={disabled} onClick={() => onAction("cancel")}>取消</button>
    </div>
  </section>;
}

export function ComparePanel({ url, versions, initialFrom, live }: {
  url: string;
  versions: VersionChoice[];
  initialFrom?: string;
  live?: string;
}) {
  const [from, setFrom] = useState(initialFrom || versions[1]?.id);
  const [to, setTo] = useState(versions[0]?.id);
  const [diff, setDiff] = useState<Comparison | null>(null);
  const [problem, setProblem] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    setDiff(null);
    setProblem(false);
    if (!from || !to || from === to) return;
    void fetch(url + "/compare?from=" + encodeURIComponent(from) + "&to=" + encodeURIComponent(to), { cache: "no-store" })
      .then(res => { if (!res.ok) throw Error(); return res.json(); })
      .then(data => { if (current) setDiff(data); })
      .catch(() => { if (current) setProblem(true); });
    return () => { current = false; };
  }, [from, to, url, retry]);
  if (versions.length < 2) return <div className="p1-empty">生成第二个版本后，可以对比应用结构和文件变化。</div>;
  const options = versions.map((v, index) => <option key={v.id} value={v.id}>
    V{versions.length - index}{index === 0 ? " · 草稿" : ""}{v.id === live ? " · 线上" : ""} · {v.label}
  </option>);
  return <section className="p1-panel" aria-label="版本对比">
    <h2>版本对比</h2>
    <div className="version-pair">
      <label>原版本<select value={from} onChange={e => setFrom(e.target.value)}>{options}</select></label>
      <button className="btn" aria-label="交换版本" onClick={() => { setFrom(to); setTo(from); }}>⇄</button>
      <label>目标版本<select value={to} onChange={e => setTo(e.target.value)}>{options}</select></label>
    </div>
    <p className="muted">按版本快照对比，不改变草稿、线上应用或业务数据。</p>
    {from === to ? <div className="p1-empty">请选择两个不同版本。</div> :
      problem ? <button className="btn" onClick={() => setRetry(n => n + 1)}>对比失败，重试</button> :
      !diff ? <div className="p1-empty">读取版本快照…</div> : <>
        <h3>应用结构 · {diff.changes.length} 项变化</h3>
        {!diff.changes.length && <p>两版应用结构一致。</p>}
        <Changes review={diff} />
        <h3>源文件 · {diff.files.length} 个变化</h3>
        {diff.files.map(file => <details key={file.path} className="changed-file">
          <summary><span className="mono">{file.path}</span> <span>{file.kind}</span> <ins>+{file.added}</ins> <del>−{file.removed}</del></summary>
          <pre>{file.lines.map((line, i) => <span key={i} className={line[0] === "+" ? "plus" : "minus"}>{line}{"\n"}</span>)}</pre>
          {file.lines.length < file.added + file.removed && <p className="muted">只展示前 80 行差异。</p>}
        </details>)}
      </>}
  </section>;
}

export function DiagnosticPanel({ url, items, versions, modelEnabled, onCompare, onReload, onCite }: {
  url: string;
  items: Diagnostic[];
  versions: VersionChoice[];
  modelEnabled: boolean;
  onCompare: () => void;
  onReload: () => void;
  onCite: (id: string) => void;
}) {
  const [explanations, setExplanations] = useState<Record<string, string>>({});
  const [pending, setPending] = useState("");
  async function explain(id: string) {
    setPending(id);
    try {
      const res = await fetch(url + "/diagnostics", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "explain", diagnosticId: id }),
      });
      const data = await res.json();
      setExplanations(prev => ({ ...prev, [id]: res.ok ? data.source + " · " + data.text : data.error }));
    } catch {
      setExplanations(prev => ({ ...prev, [id]: "暂时无法获取建议，请重试。" }));
    } finally { setPending(""); }
  }
  return <section className="p1-panel" aria-label="错误诊断">
    <h2>错误诊断</h2>
    <p className="muted">最近 20 条规划、构建与预览事件。诊断不会修改项目或创建版本。</p>
    {!items.length && <div className="p1-empty">暂无错误记录<br />如遇到问题，请在预览中重现，再来这里检查。</div>}
    {items.map(d => {
      const i = versions.findIndex(v => v.id === d.versionId);
      return <article className="diagnostic" key={d.id}>
        <div className="diag-meta">{d.stage}{i >= 0 ? " · 关联 V" + (versions.length - i) : ""} · {new Date(d.ts).toLocaleString("zh-CN")}</div>
        <h3>{d.title}</h3>
        <p>{d.evidence}</p>
        <p className="diagnostic-tip">{d.action}</p>
        {explanations[d.id] && <p aria-live="polite">{explanations[d.id]}</p>}
        <div className="chips">
          {d.stage === "预览" && <button className="btn btn-sm" onClick={onReload}>重载预览</button>}
          <button className="btn btn-sm" onClick={() => onCite(d.id)}>带入对话</button>
          {versions.length > 1 && <button className="btn btn-sm" onClick={onCompare}>对比最近版本</button>}
          {modelEnabled && <button className="btn btn-sm" disabled={!!pending} onClick={() => void explain(d.id)}>
            {pending === d.id ? "分析中…" : "请求 AI 分析"}</button>}
        </div>
      </article>;
    })}
    {modelEnabled && items.length > 0 && <p className="muted">AI 分析只发送错误分类与脱敏证据，会消耗一次模型调用。</p>}
  </section>;
}
