"use client";

import type { Action, DebugEvidence, DebugJob, Observation } from "@/lib/debug/types";
import { Diagnosis, EvidenceList } from "./Diagnosis";
import { active, type Mode } from "./useDebug";
import styles from "./debug.module.css";

const status: Record<DebugJob["status"], string> = {
  queued: "等待调试", planning: "制定复现步骤", reproducing: "复现原版问题", repairing: "生成修复候选",
  checking: "复测候选", pending_confirmation: "等待确认", not_reproduced: "未复现", needs_review: "待人工复测",
  failed: "调试未通过", cancelled: "调试已取消", superseded: "任务已失效", applied: "已应用", timed_out: "调试超时",
};
const labels = { passed: "通过", failed: "未通过", needs_review: "待复测", skipped: "未验证" };
const actions = { click: "点击", fill: "填写", press: "按键", tap: "轻触", observe: "观察", wait: "等待", reload: "刷新" };
const aliases: Record<string, string> = { "@page": "页面", "@canvas": "画布", "@status": "状态",
  "@list": "列表", "@row": "记录", "@output": "输出" };

function stepText(s: Action) {
  const target = s.target || "";
  return [actions[s.action], aliases[target] || target.replace(/^@input:/, "输入框 ").replace(/^@button:/, "按钮 "),
    s.action === "press" || s.action === "tap" ? s.value : "", s.ms && s.ms + " 毫秒"].filter(Boolean).join(" ");
}

function Result({ value, name }: { value?: Observation; name: string }) {
  return <div className={styles.result}>
    <small>{name} · <b data-result={value?.status}>{value ? labels[value.status] : "未验证"}</b></small>
    <div>{value?.actual || value?.detail || "没有实测记录"}</div>
  </div>;
}

export function DebugMode({ mode, change, disabled }: { mode: Mode; change: (next: Mode) => void; disabled: boolean }) {
  return <select aria-label="调试模式" title="自动识别故障，也可只复现或请求修复" className={styles.select}
    value={mode} disabled={disabled} onChange={event => change(event.target.value as Mode)}>
    <option value="auto">自动识别</option>
    <option value="reproduce">仅复现</option>
    <option value="repair">复现并修复</option>
  </select>;
}

export default function DebugCard({ job, version, name, loaded, proposal, blocked, cancel, cancelling, resume, sync, replay,
  locate, canLocate, ask, askDisabled }: {
  job: DebugJob; version?: string; name: (id: string) => string; loaded?: string;
  proposal?: string; blocked: boolean; cancel: () => void; cancelling: boolean;
  resume: (mode: Mode) => void; sync: () => void;
  replay?: () => void;
  locate?: (location: NonNullable<DebugEvidence["location"]>) => void;
  canLocate?: (location: NonNullable<DebugEvidence["location"]>) => boolean;
  ask?: () => void;
  askDisabled?: boolean;
}) {
  const applied = job.status === "applied";
  const current = !!version && (applied ? job.versionId : job.baseVersionId) === version;
  const running = current && active(job);
  const pending = job.status === "pending_confirmation";
  const canAsk = !!job.finishedAt && job.baseVersionId === version && job.status !== "cancelled" && job.status !== "superseded";
  const latest = job.attempts.at(-1);
  const goals = job.plan?.checks || [];
  const missing = goals.filter(c => !latest?.checks.some(v => v.id === c.id && v.status === "passed"));
  const comparison = applied || pending || !!latest;
  const elapsed = job.finishedAt && Math.max(0, Math.round((job.finishedAt - job.startedAt) / 1000));
  const label = !current ? "历史调试" : status[job.status];
  return <section className={styles.card} aria-label="调试报告" data-stage={job.status}>
    <header><strong role="status">{running && <i className="spinner"/>}{label}</strong>
      <small>{name(job.baseVersionId)}{applied && job.versionId && " → " + name(job.versionId)}
        {elapsed !== undefined && " · " + elapsed + " 秒"}</small></header>
    <p className={styles.goal}>{job.prompt}</p>
    {current && job.message && <p>{job.message}</p>}
    {!current && <p>这份报告与当前草稿版本不一致，请切回对应版本查看或重新复现。</p>}
    {job.diagnosis && <Diagnosis diagnosis={job.diagnosis}
      locate={job.baseVersionId === version ? locate : undefined} canLocate={canLocate}
      ask={canAsk ? ask : undefined} disabled={askDisabled}/>}
    {current && pending && <p>{proposal && job.proposalId === proposal ? "请在下方核对差异，确认前草稿不变。" :
      "未找到对应的待确认方案，请重新同步。"}</p>}
    {current && applied && <p role="status">{loaded === version ?
      "当前预览已加载对应版本，请按下方步骤核对实际效果。" : "尚未确认新版本预览已加载。"}</p>}
    {comparison && !running && (!goals.length || missing.length > 0) && <p className={styles.notice}>
      {goals.length ? missing.length + " 项未通过或尚未验证" : "缺少完整检查证据，请手动复测。"}
    </p>}
    {!!goals.length && <div className={styles.rows}>
      {goals.map(check => {
        const before = job.baseline?.find(o => o.id === check.id);
        const after = latest?.checks.find(o => o.id === check.id);
        return <details key={check.id}>
          <summary>{check.role === "goal" ? "目标" : "回归"} · {check.title}
            <div className={styles.pair}>
              <Result name="原版" value={before}/>
              {comparison && <Result name="候选" value={after}/>}
            </div>
          </summary>
          <p>期望 · {before?.expected || after?.expected || check.expected || "未提供"}</p>
          {before?.detail && <p>原版 · {before.detail}</p>}
          {after?.detail && <p>候选 · {after.detail}</p>}
        </details>;
      })}
    </div>}
    {job.plan && <details>
      <summary>复现步骤 · {job.plan.viewport === "mobile" ? "手机" : "桌面"} · {job.plan.steps.length} 步</summary>
      <ol>{job.plan.steps.map((step, i) => <li key={i}>{stepText(step)}</li>)}</ol>
    </details>}
    {job.attempts.length > 0 && <details>
      <summary>修复记录 · {job.attempts.length} 轮</summary>
      {job.attempts.map(a => <div key={a.round}>
        <strong>第 {a.round} 轮 · {a.result}</strong><p>{a.cause}</p><p>{a.change}</p>
        {a.checks.map(c => <p key={c.id}>{goals.find(g => g.id === c.id)?.title || "检查"} · {labels[c.status]} · {c.actual}</p>)}
        {!!a.evidence?.length && <EvidenceList evidence={a.evidence}/>}
      </div>)}
    </details>}
    <footer>
      {running && <button type="button" disabled={cancelling} onClick={cancel}>{cancelling ? "取消中…" : "取消调试"}</button>}
      {current && !running && !pending && !applied && job.status !== "superseded" && (replay ?
        job.plan && job.status !== "cancelled" && <button type="button" disabled={blocked} onClick={replay}>仅复现原计划</button> : <>
        <button type="button" disabled={blocked} onClick={() => resume("reproduce")}>补充复现步骤</button>
        <button type="button" disabled={blocked} onClick={() => resume("repair")}>继续修复</button>
      </>)}
      {(!current || pending && (!proposal || job.proposalId !== proposal)) &&
        <button type="button" onClick={sync}>重新同步</button>}
    </footer>
  </section>;
}
