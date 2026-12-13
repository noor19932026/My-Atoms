"use client";

import { useMemo, useState } from "react";
import type { RuntimeFrame, RuntimeLog } from "@/lib/preview-log";
import RepairDialog from "./RepairDialog";
import { Icon } from "./StudioIcons";
import styles from "./RuntimeLogPanel.module.css";

export type RepairControls = {
  blocked?: string;
  busy: boolean;
  submit: (log: RuntimeLog) => Promise<void>;
};

const labels = { all: "全部", error: "错误", warn: "警告", info: "信息" };
type Filter = keyof typeof labels;
const kinds = { console: "控制台", runtime: "脚本异常", rejection: "未处理的异步错误", request: "数据请求", ready: "预览就绪" };
const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

function category(log: RuntimeLog) {
  return log.level === "error" || log.level === "warn" ? log.level : "info";
}

type Source = Map<string, string[]>;
type Locate = (frame: RuntimeFrame) => void;

function sourceLine(files: Source, frame: RuntimeFrame) {
  if (!frame.file.startsWith("src/") || !Number.isSafeInteger(frame.line) || frame.line < 1 ||
      !Number.isSafeInteger(frame.column) || frame.column < 1) return;
  return files.get(frame.file)?.[frame.line - 1];
}

function Position({ frame, available, onLocate }: { frame: RuntimeFrame; available: boolean; onLocate: Locate }) {
  const position = [frame.file, frame.line, frame.column].join(":");
  return available
    ? <button type="button" className={styles.locate} title="定位源码" onClick={() => onLocate(frame)}>
        <span>{position}</span><Icon name="arrow" size={13}/>
      </button>
    : <span className={styles.unmapped}>{position} · {frame.file === "preview.js" ? "编译位置" : "源码不可用"}</span>;
}

// 超长单行仅截取报错列附近的一段，完整文件由代码页展示。
function excerpt(line: string, column: number) {
  const start = Math.max(0, Math.min(column - 65, line.length - 180));
  return (start > 0 ? "…" : "") + line.slice(start, start + 180) + (line.length > start + 180 ? "…" : "");
}

function Entry({ log, source, onLocate, onRepair }: {
  log: RuntimeLog;
  source: Source;
  onLocate: Locate;
  onRepair: (log: RuntimeLog) => void;
}) {
  const level = category(log);
  const first = log.frames.find(frame => sourceLine(source, frame) !== undefined) ?? log.frames[0];
  return <li className={styles.entry} data-level={level}>
    <div className={styles.meta}>
      <strong>{labels[level]}</strong>
      <time>{clock.format(log.ts)}</time>
      <span>{kinds[log.kind]}</span>
      {first && <Position frame={first} available={sourceLine(source, first) !== undefined} onLocate={onLocate}/>}
      {level === "error" && <button type="button" className={styles.repair} aria-haspopup="dialog"
        onClick={() => onRepair(log)}>
        <Icon name="spark" size={14}/>让 AI 修复
      </button>}
    </div>
    <div className={styles.message}>{log.message}</div>
    {log.frames.length > 0 && <details className={styles.stack}>
      <summary>调用栈 · {log.frames.length} 帧</summary>
      <ol>
        {log.frames.map((frame, i) => {
          const line = sourceLine(source, frame);
          return <li key={i}>
            <div className={styles.meta}>
              <span>{i + 1}.</span>
              <Position frame={frame} available={line !== undefined} onLocate={onLocate}/>
              {frame.name && frame.name.length > 2 && <span>{frame.name}</span>}
            </div>
            {line !== undefined && <code>{excerpt(line, frame.column) || "（空行）"}</code>}
          </li>;
        })}
      </ol>
    </details>}
  </li>;
}

export default function RuntimeLogPanel({ logs, files, version, onClearLogs, onLocate, repair }: {
  logs: RuntimeLog[];
  files: Record<string, string>;
  version: number;
  repair: RepairControls;
  onClearLogs: () => void;
  onLocate: Locate;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<RuntimeLog | null>(null);
  const source = useMemo(() => new Map(Object.entries(files).map(([file, content]) =>
    [file, content.split(/\r?\n/)])), [files]);
  const recent = logs.slice(0, 100);
  const counts = { all: recent.length, error: 0, warn: 0, info: 0 };
  for (const log of recent) counts[category(log)]++;
  const visible = filter === "all" ? recent : recent.filter(log => category(log) === filter);

  return <section className={styles.panel} aria-label="运行日志">
    <div className={styles.heading}>
      <h3><Icon name="pulse" size={16}/>运行日志</h3>
      <button type="button" className={styles.clear} disabled={!recent.length}
        onClick={() => { setFilter("all"); onClearLogs(); }}>清空日志</button>
    </div>
    <div className={styles.note}>{version ? "草稿 V" + version : "当前草稿"} · 本标签页保留最近 100 条。日志默认仅本地查看，确认后才向 AI 发送选中的错误。</div>
    {recent.length > 0 && <div className={styles.filters} role="group" aria-label="按日志级别筛选">
      {(["all", "error", "warn", "info"] as const).map(key =>
        <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
          {labels[key]} <span>{counts[key]}</span>
        </button>)}
    </div>}
    {visible.length ? <ol className={styles.list} key={filter} tabIndex={0} aria-label="运行日志列表">
      {visible.map(log => <Entry key={log.id} log={log} source={source} onLocate={onLocate} onRepair={setSelected}/>)}
    </ol> : <div className={styles.empty}>
      {recent.length ? "暂无" + labels[filter] + "日志" : "暂无运行日志。请回到预览中重现问题，再查看这里。"}
    </div>}
    {selected && <RepairDialog log={selected} source={files["src/App.tsx"]} version={version}
      repair={repair} close={() => setSelected(null)}/>}
  </section>;
}
