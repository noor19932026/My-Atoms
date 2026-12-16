"use client";

import { useEffect, useState } from "react";
import { appPath } from "@/lib/app-path";
import type { Proposal, Review, Comparison, FileChange } from "@/lib/review";
import { ConflictList } from "./ProtectionPanel";
import type { Protection } from "@/lib/protection-types";
import type { Diagnostic } from "@/lib/types";
import type { RuntimeFrame, RuntimeLog } from "@/lib/preview-log";
import { MessageFooter } from "./MessageFooter";
import { Icon } from "./StudioIcons";
import StudioDialog from "./StudioDialog";
import PreviewPane from "./PreviewPane";
import { candidateState } from "./acceptance/repair";
import RepairStatus from "./acceptance/RepairStatus";
import CandidateChecks, { CandidateTargets, candidateChecks } from "./agent/CandidateChecks";
import styles from "./agent/CandidateChecks.module.css";
import RuntimeLogPanel, { type RepairControls } from "./RuntimeLogPanel";

type VersionChoice = { id: string; label: string; createdAt: number };
export type ReviewAction = "confirm" | "cancel" | "refresh" | "adjust";

function ProposalFooter({ proposal }: { proposal: Proposal }) {
  const state = proposal.repair && candidateState(proposal.repair);
  const text = [
    ...(state ? [state.label + " · 尚未应用", state.detail] : []),
    proposal.prompt,
    ...(proposal.evidence?.goals?.map(goal => "目标 · " + goal) ?? []),
    ...(proposal.evidence?.preserve?.map(item => "需要保留 · " + item) ?? []),
    proposal.manualReview,
    proposal.verification?.message,
    ...(proposal.repair ? [proposal.repair.cause, proposal.repair.verification] : []),
    ...proposal.changes.map(item => item.area + " · " + item.label + "：" +
      (item.before ?? "无") + " → " + (item.after ?? "移除")),
    ...(proposal.conflicts?.map(conflict => conflict.message) ?? []),
  ].filter(Boolean).join("\n");
  return <MessageFooter text={text} copyLabel="复制方案" finishedAt={proposal.createdAt}
    durationMs={proposal.preparationMs} usage={proposal.usage}/>;
}

function CodeChanges({ file }: { file: FileChange }) {
  return <details className="changed-file">
    <summary><span className="mono">{file.path}</span> <span>{file.kind}</span> <ins>+{file.added}</ins> <del>−{file.removed}</del></summary>
    <pre>{file.lines.map((line, i) => <span key={i} className={line[0] === "+" ? "plus" : "minus"}>{line}{"\n"}</span>)}</pre>
    {file.lines.length < file.added + file.removed && <p className="muted">只展示前 80 行差异。</p>}
  </details>;
}

function Changes({ review, proposal }: { review: Review; proposal?: Proposal }) {
  if (!review.changes.length && !review.unchanged.length) return null;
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
              item.risk.check === "filled" ? "有值" : "受影响"}
          </> : "未统计，暂时无法应用"}
          <div>{mode === "remove" ? "新版不再显示，历史值保留。" : "历史数据不会自动转换，编辑时可能需要补填或调整。"}</div>
        </div>}
        {proposal && mode === "add" && item.after?.includes("选填") && <small>旧记录可留空</small>}
      </div>;
    })}
    {review.unchanged.length > 0 && <div className="unchanged">保持不变 · {review.unchanged.join("、")}</div>}
  </div>;
}

export function ProposalCard({ proposal, projectId, base, disabled: locked, waitingForAnswers, recheck, onAction, onEdit, manage, protection, modelEnabled, web = false, currentVersionId, onSync }: {
  projectId: string;
  web?: boolean;
  currentVersionId?: string;
  onSync: () => void;
  waitingForAnswers?: boolean;
  modelEnabled: boolean;
  proposal: Proposal;
  protection?: Protection;
  manage: () => void;
  base: number;
  disabled: boolean;
  recheck: boolean;
  onAction: (action: ReviewAction) => void;
  onEdit: () => void;
}) {
  const [previewing, setPreviewing] = useState(false);
  const [loadedProposal, setLoadedProposal] = useState<string>();
  const repair = proposal.repair && candidateState(proposal.repair);
  if (proposal.baseVersionId !== currentVersionId) return <section aria-label="历史方案" className="proposal-card">
    <strong>{repair ? "修复候选已过期" : "方案已过期"}</strong>
    <p>这份方案基于其他版本，不能应用到当前草稿。</p>
    <button className="btn btn-sm" disabled={locked} onClick={onSync}>重新同步</button>
  </section>;
  if (proposal.source !== "llm") return <section aria-label="历史方案" className="proposal-card">
    <strong>旧版本的本地方案</strong>
    {repair && <RepairStatus state={repair} scope="历史方案 · 尚未应用"/>}
    <p>已保留当前草稿。请取消旧方案，重新向 AI 提交修改需求。</p>
    <button className="btn btn-sm" disabled={locked} onClick={() => onAction("cancel")}>取消方案</button>
    <ProposalFooter proposal={proposal}/>
  </section>;
  const hasRisk = proposal.changes.some(c => c.risk);
  const disabled = locked || waitingForAnswers || !modelEnabled;
  const conflicts = proposal.conflicts ?? [];
  const blocked = conflicts.length > 0;
  const verified = protection?.rules.length && proposal.ruleRevision === protection.revision && !blocked;
  const review = candidateChecks(proposal);
  const canApply = !disabled && !blocked && !recheck && !!proposal.impacts && !review.blocked;
  const previewUrl = appPath("/api/projects/" + encodeURIComponent(projectId) + "/proposals/" +
    encodeURIComponent(proposal.id) + "/preview?v=" + encodeURIComponent(proposal.id));
  const closePreview = () => {
    setLoadedProposal(undefined);
    setPreviewing(false);
  };
  return <section aria-label="待确认方案" className="proposal-card">
    <div className="proposal-title"><strong>{proposal.repair ? "AI 修复方案" : "待确认方案"}</strong><span>基于 V{base}</span></div>
    <div className="proposal-meta">
      {web ? "AI 生成 · " + proposal.model : proposal.model}
      {" · "}{proposal.changes.length} 项变化
    </div>
    {!modelEnabled && <div className="risk">模型未配置。可以预览已有方案，配置后再继续修改或应用。</div>}
    {repair && !review.blocked && <RepairStatus state={repair} scope="尚未应用"/>}
    {proposal.repair ? <>
      <p>{proposal.prompt}</p>
      <p><strong>可能的原因</strong> · {proposal.repair.cause}</p>
    </> : <CandidateTargets proposal={proposal}/>}
    {!!verified && <div className="checked-rules">
      已检查 {protection?.rules.length} 条保护规则，仅应用下列变更。
    </div>}
    {blocked && <div className="proposal-blocked" role="alert">
      <strong>与需求保护冲突</strong>
      <ConflictList conflicts={conflicts}/>
      <div className="chips">
        <button className="btn btn-primary" disabled={disabled} onClick={() => onAction("adjust")}>保留受保护项并重新提案</button>
        <button className="plain-btn" disabled={disabled} onClick={manage}>管理保护规则</button>
      </div>
    </div>}
    <Changes review={proposal} proposal={proposal} />
    {proposal.repair && <>
      <CodeChanges file={proposal.repair.diff}/>
      <p><strong>复测步骤</strong> · {proposal.repair.verification}</p>
    </>}
    <CandidateChecks proposal={proposal} review={review}/>
    {!web && hasRisk && <div className="review-note">仅统计你的预览记录 · {new Date(proposal.createdAt).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai" })}</div>}
    {review.blocked ? <div className="review-note">原草稿 V{base} 已保留，线上版本未变。</div> :
      web ? <div className="web-review-note">原草稿 V{base} 已保留。确认后将加载 V{base + 1}，线上版本保持不变。</div> :
      blocked ? <div className="review-note">保留受保护的内容，重新检查其余修改。新方案仍需确认。</div> :
      <div className="review-note">原草稿 V{base} 已保留。应用后生成新草稿，线上保持不变。确认时不再调用模型。</div>}
    {waitingForAnswers ? <div role="status" className="risk">还有问题待回答。请先完成讨论，或取消这份方案。</div> :
      recheck && <div role="alert" className="risk">统计已过期。请刷新分析后再次确认。</div>}
    <div className="proposal-actions">
      <button className={review.trial ? "btn btn-primary" : "btn"} disabled={locked || review.blocked}
        aria-haspopup="dialog" onClick={() => setPreviewing(true)}><Icon name="eye" size={16}/>预览修改</button>
      {!review.trial && <button className={blocked || review.blocked ? "btn" : "btn btn-primary"} disabled={!canApply}
        onClick={() => onAction("confirm")}>应用到草稿</button>}
    </div>
    {proposal.debugJobId && modelEnabled && <div className="review-note">如需调整，请取消此方案后编辑原需求。已保存的草稿不会改变。</div>}
    <div className="review-buttons">
      <button className="btn btn-ghost btn-sm" disabled={disabled} onClick={onEdit}>
        {proposal.debugJobId ? "取消并调整" : "调整方案"}
      </button>
      {!web && hasRisk && <button className="btn btn-ghost btn-sm" disabled={disabled} onClick={() => onAction("refresh")}>刷新分析</button>}
      <button className="btn btn-ghost btn-sm" disabled={locked} onClick={() => onAction("cancel")}>取消</button>
    </div>
    <ProposalFooter proposal={proposal}/>
    {previewing && <StudioDialog title={"修改预览 · 基于 V" + base} close={closePreview}>
      <div className="history-viewer proposal-viewer">
        <PreviewPane candidate url={previewUrl} webLabel={web ? "独立试用 · 未应用" : undefined} onLoaded={setLoadedProposal}/>
        <footer>
          <small className={styles.trialHint}>
            {web ? "试用不影响当前草稿和线上版本，关闭后试用状态会重置。" :
              "仅预览页面结构，不读取或修改已有数据。"}
            {review.trial && (review.pending.length ?
              " 请核对未验证项 · " + review.pending.map(item => item.title).join("、") :
              " 部分效果未验证，请先试用再决定是否应用。")}
          </small>
          <div className="chips">
            <button className="btn" onClick={closePreview}>返回方案</button>
            <button className="btn btn-primary" disabled={!canApply || loadedProposal !== proposal.id}
              onClick={() => { closePreview(); onAction("confirm"); }}>
              {review.trial ? "确认试用结果并应用" : "应用到草稿"}
            </button>
          </div>
        </footer>
      </div>
    </StudioDialog>}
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
        {diff.files.map(file => <CodeChanges key={file.path} file={file}/>)}
      </>}
  </section>;
}

export function DiagnosticPanel({
  url, items, versions, modelEnabled, onCompare, onReload, onCite, logs, files, onClearLogs, onLocate, repair,
}: {
  url: string;
  items: Diagnostic[];
  repair: RepairControls;
  versions: VersionChoice[];
  modelEnabled: boolean;
  logs: RuntimeLog[];
  files: Record<string, string>;
  onClearLogs: () => void;
  onLocate: (frame: RuntimeFrame) => void;
  onCompare?: () => void;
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
    <RuntimeLogPanel key={versions[0]?.id} logs={logs} files={files} version={versions.length} repair={repair}
      onClearLogs={onClearLogs} onLocate={onLocate}/>
    <p className="muted">最近 20 条规划、构建与预览事件。诊断不会修改项目或创建版本。</p>
    {!items.length && <div className="p1-empty">暂无诊断记录</div>}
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
          {onCompare && versions.length > 1 && <button className="btn btn-sm" onClick={onCompare}>对比最近版本</button>}
          {modelEnabled && <button className="btn btn-sm" disabled={!!pending} onClick={() => void explain(d.id)}>
            {pending === d.id ? "分析中…" : "请求 AI 分析"}</button>}
        </div>
      </article>;
    })}
    {modelEnabled && items.length > 0 && <p className="muted">「请求 AI 分析」只发送错误分类与脱敏证据。
      {repair.blocked ? "" : "需要修改代码时，在上方选择一条错误并点击「让 AI 修复」。"}</p>}
  </section>;
}
