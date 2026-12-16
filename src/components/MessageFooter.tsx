"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { Run } from "@/lib/types";
import type { TurnUsage } from "@/lib/usage-types";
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

const stages = new Map(Object.entries({
  TASK: "任务判断", INTENT: "意图理解", PLAN: "需求规划", ITERATION: "修改讨论",
  WEB_GENERATE: "生成页面", WEB_EDIT: "修改页面", REPAIR: "修复", QUESTION: "项目答疑",
  DIAGNOSIS: "故障分析", DIAGNOSTICS: "运行诊断", ACCEPTANCE: "验收", VISION: "视觉分析",
  DEVELOPMENT: "应用开发", DEFAULT: "默认阶段",
}));
const number = new Intl.NumberFormat("zh-CN");

function Tokens({ name, value, missing }: { name: string; value: number | null; missing: number }) {
  return <div className={styles.tokens}>
    <dt>{name} Token</dt>
    <dd>{value == null ? "未返回" : (missing ? "已知 " : "") + number.format(value)}</dd>
    {missing > 0 && <dd className={styles.missing}>缺少 {missing} 次记录</dd>}
  </div>;
}

export function TurnUsageDetails({ usage }: { usage?: TurnUsage }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) panel.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  // Older turns may only have a model name, a reserved call count or a duration.
  if (!usage || !Number.isSafeInteger(usage.requests) || usage.requests < 0) return null;
  const { requests, inputTokens, outputTokens, missingInput, missingOutput } = usage;
  const label = "LLM " + requests + " 次";
  return <>
    <button type="button" className={styles.usage} data-turn-usage={requests} aria-expanded={open}
      aria-controls={open ? id : undefined} aria-label={label + (open ? "，收起用量明细" : "，查看用量明细")}
      onClick={() => setOpen(value => !value)}>
      {label}<Icon name={open ? "up" : "down"} size={12}/>
    </button>
    {open && <div ref={panel} id={id} role="region" aria-label="LLM 用量明细" className={styles.details}
      data-turn-usage-details="" data-input-tokens={inputTokens ?? "unknown"} data-output-tokens={outputTokens ?? "unknown"}
      data-missing-input={missingInput} data-missing-output={missingOutput}>
      <strong>{requests ? "本轮实际请求 " + requests + " 次" : "本轮未发起模型请求"}</strong>
      <dl>
        <Tokens name="输入" value={inputTokens} missing={missingInput}/>
        <Tokens name="输出" value={outputTokens} missing={missingOutput}/>
      </dl>
      {!!usage.stages.length && <dl className={styles.stages}>
        {usage.stages.map(({ stage, requests: count }) => <div key={stage} data-usage-stage={stage} data-requests={count}>
          <dt>{stages.get(stage) ?? "其他阶段"} <span>{stage}</span></dt>
          <dd>{count} 次</dd>
        </div>)}
      </dl>}
    </div>}
  </>;
}

export function MessageFooter({ text, task, finishedAt, durationMs, copyLabel = "复制回复", statusLabel, usage }: {
  text: string; task?: Run; finishedAt?: number; durationMs?: number; copyLabel?: string;
  statusLabel?: string; usage?: TurnUsage;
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
    <TurnUsageDetails usage={usage ?? task?.usage}/>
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
