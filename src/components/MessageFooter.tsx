"use client";

import { useEffect, useRef, useState } from "react";
import type { Run } from "@/lib/types";
import { completionTime, formatDuration, runDuration } from "@/lib/turn-time";
import StudioDialog from "./StudioDialog";
import { Icon } from "./StudioIcons";
import styles from "./MessageFooter.module.css";

export function CopyMessage({ text, label, compact = false }: {
  text: string; label: string; compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!manual) return;
    // 等对话框真正打开后再选中内容，避免焦点落在关闭按钮上。
    field.current?.focus();
    field.current?.select();
  }, [manual]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setManual(true);
    }
  }

  const name = copied ? "已复制" : label;
  return <>
    <button type="button" className={styles.copy} title={name} aria-label={name}
      data-copied={copied} onClick={() => void copy()}>
      <Icon name={copied ? "check" : "copy"} size={14}/>
      {!compact && <span aria-live="polite">{copied ? "已复制" : "复制"}</span>}
    </button>
    {manual && <StudioDialog title="手动复制" close={() => setManual(false)}>
      <p>浏览器未允许自动复制，请复制下方选中的文字。</p>
      <textarea ref={field} className={styles.manual} aria-label="待复制内容" readOnly value={text}
        onFocus={e => e.currentTarget.select()}/>
    </StudioDialog>}
  </>;
}

export function UserMessage({ text, className = "bubble" }: { text: string; className?: string }) {
  return <div className={styles.prompt}>
    <CopyMessage compact text={text} label="复制我的消息"/>
    <div className={className}>{text}</div>
  </div>;
}

export function MessageFooter({ text, task, finishedAt, durationMs, copyLabel = "复制回复", statusLabel }: {
  text: string; task?: Run; finishedAt?: number; durationMs?: number; copyLabel?: string;
  statusLabel?: string;
}) {
  const end = task?.finishedAt ?? finishedAt;
  const timestamp = end !== undefined ? completionTime(end) : undefined;
  const duration = task ? runDuration(task) : durationMs;
  const partial = task?.mode === "iterate" && task.preparationMs === undefined;
  const status = task?.status === "failed" ? "失败" : task?.status === "cancelled" ? "取消" : "完成";
  return <div className={styles.footer} data-turn-footer="">
    {duration != null && Number.isFinite(duration) && duration >= 0 &&
      <span className={styles.elapsed} data-duration-ms={duration}
        title={partial ? "历史记录只保存了构建阶段的时间" : task?.preparationMs != null ? "含方案处理和构建，不含等待确认的时间" : undefined}>
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5"/><path d="M8 4v4l2.5 1.5"/>
        </svg>
        {partial ? "构建耗时" : "总耗时"} {formatDuration(duration)}
      </span>}
    {timestamp && end !== undefined && <time dateTime={new Date(end).toISOString()} title="北京时间">{timestamp} {statusLabel ?? status}</time>}
    <CopyMessage text={text} label={copyLabel}/>
  </div>;
}

export function RunningTime({ task }: { task?: Run }) {
  const [duration, setDuration] = useState<number>();
  useEffect(() => {
    const start = Date.now();
    const tick = () => {
      const now = Date.now();
      setDuration(task ? runDuration(task, now) : Math.max(0, now - start));
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [task?.id, task?.startedAt, task?.preparationMs]);
  return <time className={styles.running} aria-hidden="true">
    已用时 {duration == null ? "0 秒" : formatDuration(duration)}
  </time>;
}
