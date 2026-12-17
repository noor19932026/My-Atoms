"use client";

import type { Action, DebugEvidence, DebugJob, Observation } from "@/lib/debug/types";
import { countTargetIssue, layoutIssue } from "@/lib/debug/targets";
import { Diagnosis, EvidenceList } from "./Diagnosis";
import { active, type Mode } from "./useDebug";
import { MessageFooter } from "../MessageFooter";
import styles from "./debug.module.css";

const status: Record<DebugJob["status"], string> = {
  queued: "排队中", planning: "制定复现步骤", reproducing: "排查问题", repairing: "正在调整代码",
  checking: "检查修改效果", pending_confirmation: "等待确认", not_reproduced: "本次未复现", needs_review: "暂无可用方案",
  failed: "调试未通过", cancelled: "调试已取消", superseded: "任务已失效", applied: "已应用", timed_out: "调试超时",
};
const labels = { passed: "通过", failed: "未通过", needs_review: "未验证", skipped: "未验证" };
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
  return <select aria-label="调试模式" title="默认自动处理。也可指定只检查问题或尝试修复。" className={styles.select}
    value={mode} disabled={disabled} onChange={event => change(event.target.value as Mode)}>
    <option value="auto">自动处理</option>
    <option value="reproduce">仅复现</option>
    <option value="repair">尝试修复</option>
  </select>;
}

export default function DebugCard({ job, version, name, loaded, proposal, blocked, cancel, cancelling, resume, sync, replay,
  locate, canLocate, ask, askDisabled, goalsInProposal }: {
  job: DebugJob; version?: string; name: (id: string) => string; loaded?: string;
  goalsInProposal?: boolean;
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
  const matched = pending && !!proposal && proposal === job.proposalId;
  const canAsk = !!job.finishedAt && job.baseVersionId === version && job.status !== "cancelled" && job.status !== "superseded";
  const last = job.attempts.at(-1);
  // 重复补丁不会重新执行。仅引用本任务中相同产物的实测结果，不能用其他候选冒充。
  const replayed = !running && last?.digest && !last.checks.length
    ? job.attempts.slice().reverse().find(a => a.digest === last.digest && a.checks.length) : undefined;
  const latest = replayed ?? last;
  const goals = job.plan?.checks || [];
  const invalidCount = goals.some(countTargetIssue);
  const invalidLayout = goals.some(layoutIssue);
  const missing = goals.filter(c => !latest?.checks.some(v => v.id === c.id && v.status === "passed"));
  const comparison = !!latest?.checks.length;
  const noProposal = current && !running && !pending && !applied && job.status !== "superseded";
  const unmeasured = job.baseline?.find(c => c.status === "needs_review");
  const stopped = job.diagnosis?.scope === "external" ? "需要外部能力" :
    unmeasured ? "原稿目标未能测量" : job.diagnosis?.reproduction === "reproduced" ? "已复现，等待处理" :
    !job.plan ? "检查条件待确认" : "修复依据不足";
  const label = !current ? "历史调试" : pending && !matched ? "正在核对方案" : matched && job.manualReview ? "可试用修改" :
    job.status === "needs_review" && !job.attempts.length ? stopped : status[job.status];
  // 兼容旧版计划校验失败的记录。内部参数无法由用户修正。
  const planError = job.message?.startsWith("无法安全复测");
  const note = planError ? "平台未能自动检查这个目标，未生成修改。" : job.message;
  const summary = [job.prompt, label, note, ...(job.task?.goals.map((g, i) => (i + 1) + ". " + g) ?? []), ...(job.diagnosis?.findings.map(f => f.summary) ?? [])].filter(Boolean).join("\n");
  return <section className={styles.card} aria-label="调试报告" data-stage={job.status}>
    <header><strong role="status">{running && <i className="spinner"/>}{label}</strong>
      <small>{name(job.baseVersionId)}{applied && job.versionId && " → " + name(job.versionId)}</small></header>
    <p className={styles.goal}>{job.prompt}</p>
    {noProposal && !!job.bestRound && ["failed","timed_out","needs_review"].includes(job.status) &&
      <p>第 {job.bestRound} 轮保留了已验证的进展。继续同一问题时可复用，仍需完整复测和确认。</p>}
    {current && note && !pending && <p>{note}</p>}
    {noProposal && job.status === "needs_review" && !job.attempts.length && <small>
      尚未生成修改{unmeasured && !note?.includes(unmeasured.actual) ? " · " + unmeasured.actual : ""}
    </small>}
    {!current && <p>报告仅适用于当时的版本。</p>}
    {noProposal && <p className={styles.notice}>草稿未变。{invalidLayout
      ? "旧检查未能正确测量布局。继续修复时会重新制定检查计划。"
      : invalidCount
      ? "旧检查选错了计数对象，数量结果无效。" + (replay ? "模型可用时可重新制定检查计划。" : "点击「继续修复」并发送，系统会重新制定检查计划。")
      : !replay && "可直接在对话里补充看到的现象或期望效果。"}</p>}
    {current && pending && <p>{matched ? "可在下方预览修改，确认后才会更新草稿。" :
      "未找到对应的待确认方案，请重新同步。"}</p>}
    {current && applied && <p role="status">{loaded === version ?
      "当前预览已加载对应版本。" : "尚未确认新版本预览已加载。"}</p>}
    {job.task && job.task.goals.length > 0 && !(matched && goalsInProposal) && <details open>
      <summary>本轮目标 · {job.task.goals.length} 项</summary>
      <ol className={styles.goals}>{job.task.goals.map((goal, i) => <li key={i}><span>{goal}</span></li>)}</ol>
      {!!job.task.preserve.length && <p>需要保留 · {job.task.preserve.join("、")}</p>}
    </details>}
    {job.diagnosis && <Diagnosis diagnosis={job.diagnosis}
      showNext={noProposal && !planError && job.diagnosis.next !== job.message}
      locate={job.baseVersionId === version ? locate : undefined} canLocate={canLocate}
      ask={canAsk ? ask : undefined} disabled={askDisabled}/>}
    {!!goals.length && <details>
      <summary>{comparison ? "修改前后" : "原版检查"} · {goals.length} 项
        {comparison && !running && !!missing.length && <span className={styles.notice}> · {missing.length} 项未通过或尚未验证</span>}
      </summary>
      {replayed && <p>最后一轮与第 {replayed.round} 轮代码相同，以下为第 {replayed.round} 轮实测结果。</p>}
      {goals.map(check => {
        if (layoutIssue(check)) return <p key={check.id}>{check.title} · 布局检查无效，需重新测量</p>;
        if (countTargetIssue(check)) return <p key={check.id}>{check.title} · 计数对象无效，需重新检查</p>;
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
    </details>}
    {job.plan && <details>
      <summary>复现步骤 · {job.plan.viewport === "mobile" ? "手机" : "桌面"} · {job.plan.steps.length} 步</summary>
      <ol>{job.plan.steps.map((step, i) => <li key={i}>{stepText(step)}</li>)}</ol>
    </details>}
    {job.attempts.filter(a=>a.checks.length).length>1 && <details>
      <summary>按目标对比各轮候选</summary>
      {job.plan?.checks.filter(c=>c.assert!=="noError").map(c=><div key={c.id}>
        <strong>{c.title}</strong>
        {job.attempts.map(a=>{
          const row=a.checks.find(r=>r.id===c.id);
          return <p key={a.round}>第 {a.round} 轮 · {row ? labels[row.status]+" · "+row.actual : "没有可比结果"}</p>;
        })}
      </div>)}
    </details>}
    {(job.attempts.length > 0 || planError) && <details>
      <summary>处理记录{job.attempts.length > 0 && " · 尝试 " + job.attempts.length + " 轮"}</summary>
      {planError && <p>{job.message}</p>}
      {job.attempts.map(a => <div key={a.round}>
        <strong>第 {a.round} 轮 · {a.result}</strong><p>{a.cause}</p><p>{a.change}</p>
        {a.checks.map(c => <p key={c.id}>{goals.find(g => g.id === c.id)?.title || "检查"} · {labels[c.status]} · {c.actual}</p>)}
        {!!a.evidence?.length && <EvidenceList evidence={a.evidence}/>}
      </div>)}
    </details>}
    <footer>
      {running && <button type="button" disabled={cancelling} onClick={cancel}>{cancelling ? "取消中…" : "取消调试"}</button>}
      {noProposal && (replay ?
        job.plan && !invalidCount && !invalidLayout && job.status !== "cancelled" && <button type="button" disabled={blocked} onClick={replay}>仅复现原计划</button> :
        <button type="button" disabled={blocked} onClick={() => resume("repair")}>继续修复</button>)}
      {current && pending && !matched &&
        <button type="button" onClick={sync}>重新同步</button>}
    </footer>
    {job.finishedAt !== undefined && <MessageFooter text={summary} copyLabel="复制调试报告" statusLabel="结束"
      finishedAt={job.finishedAt} durationMs={job.finishedAt - job.startedAt} usage={job.usage}/>}
  </section>;
}
