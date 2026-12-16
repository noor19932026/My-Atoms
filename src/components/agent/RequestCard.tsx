"use client";

import { TurnUsageDetails } from "../MessageFooter";
import { useEffect, useRef } from "react";
import { Icon } from "../StudioIcons";
import { useAgentRequest } from "./useAgentRequest";
import styles from "./RequestCard.module.css";

const labels = {
  sending: "提交中", received: "已受理", understood: "已理解", evidence_ready: "已取得记录",
  candidate_ready: "已取得记录", verification_updated: "已更新记录",
  syncing: "同步进度", stopping: "正在停止", paused: "等待同步", rejected: "未能确认受理",
  completed: "查证结果", waiting_for_user: "需要补充", cancelled: "已停止", blocked: "暂时受阻", failed: "未能完成",
};

export default function RequestCard({ projectId, versionId, version, open, change, reproduce }: {
  projectId: string; versionId: string; version: number; open: boolean; change: (value: boolean) => void;
  reproduce?: () => void;
}) {
  const { draft, edit, progress, pending, send, stop, resume } = useAgentRequest(projectId, versionId, open);
  const input = useRef<HTMLTextAreaElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const phase = progress?.phase;
  const result = progress?.result;
  const failed = phase === "failed" || phase === "blocked" || phase === "rejected" || phase === "paused";
  const tooLong = draft.trim().length > 4000;
  const showReproduction = reproduce && progress && (
    (phase === "blocked" && progress.code === "tool_unavailable" && progress.actions?.includes("retry")) ||
    (phase === "completed" && progress.actions?.includes("reply") && progress.resultRef &&
      progress.resultRef !== versionId && !!result?.evidence.length)
  );

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useEffect(() => {
    if (open && phase) feedback.current?.scrollIntoView({ block: "nearest" });
  }, [open, phase]);

  if (!open) return (
    <button type="button" className={styles.entry} onClick={() => change(true)}
      aria-label="查上次任务" title="根据已有任务记录回答，不修改草稿">
      <Icon name="history" size={15}/>查上次任务
      <span>{pending ? "追问进行中" : "只读"}</span>
    </button>
  );

  return (
    <section className={styles.panel} aria-label="上次任务查证">
      <header>
        <strong><Icon name="history" size={16}/>查上次任务</strong>
        <button type="button" className="plain-btn" onClick={() => change(false)}>
          返回对话<Icon name="next" size={14}/>
        </button>
      </header>
      <div className={styles.feed}>
        {!progress && <div className={styles.intro}>
          <span className="bot"><Icon name="search" size={16}/></span>
          <strong>上次修改停在哪一步？</strong>
          <p>可以询问失败原因、已完成的步骤或草稿是否有变化。我会核对已有记录，缺少依据时会说明。</p>
        </div>}
        {progress?.question && <div className="msg msg-me"><div className="bubble">{progress.question}</div></div>}
        {progress && <div className={styles.reply} role={failed ? "alert" : "status"}
          data-agent-phase={progress.phase} ref={feedback}>
          <div className={styles.status}>
            {pending && phase !== "paused" && <i className="spinner" aria-hidden="true"/>}
            {progress.accepted && phase !== "received" && <span>已受理</span>}
            <strong>{labels[progress.phase]}</strong>
          </div>
          {progress.understanding && progress.understanding !== progress.summary &&
            <small data-agent-understood>{progress.understanding}</small>}
          {(!result || failed) && <p>{progress.summary}</p>}
          {result && <p data-agent-answer>{result.text}</p>}
          {!!result?.options?.length && <div className={styles.options}>
            {result.options.map((option, index) => <button type="button" key={index}
              onClick={() => { edit(option); input.current?.focus(); }}>{option}</button>)}
          </div>}
          {result && (progress.resultRef || !!result.evidence.length) && <details className={styles.sources} data-agent-evidence>
            <summary>草稿 V{version} · {result.evidence.length ? `查看 ${result.evidence.length} 条证据` : "查看引用记录"}</summary>
            {progress.resultRef && <span>{progress.resultRef === versionId ? "版本" : "任务"} {progress.resultRef}</span>}
            {result.evidence.map(id => <span key={id}>[证据 {id}]</span>)}
          </details>}
          {progress.usage && <TurnUsageDetails usage={progress.usage}/>}
          {showReproduction && <>
            <small>需要检查实际操作时，可切换到仅复现。补充操作步骤并点击「发送」后才会开始。</small>
            <button type="button" className="btn btn-sm" onClick={reproduce}>转到仅复现</button>
          </>}
          {phase === "paused" && <button type="button" className="btn btn-sm" onClick={resume}>同步进度</button>}
        </div>}
      </div>
      <div className={styles.compose}>
        {!pending && <textarea aria-label="只读追问" ref={input} value={draft}
          placeholder="询问上次任务的处理结果…" rows={3}
          onChange={e => edit(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}/>}
        {tooLong && <small role="alert">超过 4000 字，请缩短后再发送。原文已保留。</small>}
        <div className={styles.actions}>
          <span><Icon name="shield" size={14}/>只读，不会修改草稿 V{version}</span>
          {pending ? progress?.cancellable && <button type="button" className="btn btn-sm"
            disabled={phase === "stopping"} onClick={stop}>停止追问</button> :
            <button type="button" className="btn btn-primary btn-sm" disabled={!draft.trim() || tooLong}
              onClick={send}>发送追问<Icon name="send" size={14}/></button>}
        </div>
      </div>
    </section>
  );
}
