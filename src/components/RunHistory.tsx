"use client";

import { appPath } from "@/lib/app-path";
import { useEffect, useState } from "react";
import type { ChatLine, Run, RunEvent } from "@/lib/types";
import { Icon } from "./StudioIcons";
import { RunningTime } from "./MessageFooter";

export interface VersionLite {
  id: string;
  label: string;
  createdAt: number;
  fileCount: number;
  runId?: string;
}

export const STATUS: Record<string, string> = {
  queued: "排队中", planning: "理解需求", scaffolding: "整理结构", implementing: "生成文件",
  verifying: "编译校验", repairing: "修复中", ready: "已就绪", failed: "生成失败",
  cancelled: "已取消", deployed: "已发布",
};

// Only an entirely untagged transcript can use the old text and order heuristic.
// In a tagged transcript, untagged pairs are questions or clarifications.
function legacyResults(messages: ChatLine[], runs: Run[]) {
  const pairs = new Map<number, Run>();
  let cursor = 0;
  for (const task of runs) {
    if (!task.finishedAt) continue;
    const answer = task.summary || task.error || (task.status === "cancelled" ? "已取消，草稿保持不变。" : "");
    const pos = messages.findIndex((line, i) => i >= cursor && line.role === "ai" &&
      messages[i - 1]?.role === "me" && messages[i - 1].text === task.prompt &&
      (answer ? line.text === answer : !!line.source));
    if (pos < 0) continue;
    pairs.set(pos, task);
    cursor = pos + 1;
  }
  return pairs;
}

export function linkResults(messages: ChatLine[], runs: Run[], versions: VersionLite[]) {
  const result = new Map<number, { task: Run; version?: VersionLite; index: number }>();
  const byRun = new Map(runs.map(task => [task.id, task]));
  const byVersion = new Map(versions.map((v, i) => [v.id, i]));
  const produced = new Map<string, number>();
  versions.forEach((v, i) => { if (v.runId) produced.set(v.runId, i); });
  const legacy = messages.some(line => line.runId || line.versionId) ? null : legacyResults(messages, runs);
  const seen = new Set<string>();

  messages.forEach((line, position) => {
    if (line.role !== "ai") return;
    const task = line.runId ? byRun.get(line.runId) : legacy?.get(position);
    if (!task || seen.has(task.id)) return;
    seen.add(task.id);
    let index = -1;
    if ((task.status === "ready" || task.status === "deployed") && !task.unchanged) {
      const candidate = line.versionId ? byVersion.get(line.versionId) : produced.get(task.id);
      if (candidate !== undefined && (!versions[candidate].runId || versions[candidate].runId === task.id)) {
        index = candidate;
      } else if (legacy && !produced.size) {
        // Legacy compact responses omitted the version's runId as well.
        const base = task.baseVersionId ? byVersion.get(task.baseVersionId) : versions.length;
        if (base && base > 0) index = base - 1;
      }
    }
    result.set(position, { task, version: versions[index], index });
  });
  return result;
}

export function RequestFeedback({ text, detail }: { text: string; detail?: string }) {
  return <div className="request-feedback">
    <span role="status"><i className="spinner"/>{text}</span>
    <RunningTime/>
    {detail && <small>{detail}</small>}
  </div>;
}

type Step = { title: string; note?: string; files?: string[]; error?: boolean };
function stepsOf(events: RunEvent[], run: Run, web: boolean) {
  const rows: Step[] = [];
  const files = new Set<string>();
  const seen = new Set<number>();
  for (const { seq, type, data } of events) {
    if (seen.has(seq)) continue;
    seen.add(seq);
    switch (type) {
      case "run.status": {
        const status = String(data.status);
        if (["planning", "scaffolding", "implementing", "verifying", "repairing"].includes(status)) {
          rows.push({ title: run.mode === "restore" ? "检查历史版本" : STATUS[status] });
        }
        break;
      }
      case "assistant.reply":
        rows.push({ title: data.source === "llm" ? (web ? "AI 生成 · " : "模型规划 · ") + run.model :
          "历史本地版本" });
        break;
      case "file.updated": files.add(String(data.path)); break;
      case "build.passed":
        rows.push({ title: run.mode === "restore" ? "历史产物校验通过" : "构建产物已生成",
          note: data.ms + " ms · " + Math.round(Number(data.bytes) / 1024) + " KB" });
        break;
      case "preview.ready": rows.push({ title: "预览已更新" }); break;
      case "run.done":
        if (data.unchanged) rows.push({ title: "没有变化，保留原版" });
        else if (data.status !== "ready") rows.push({ title: String(data.error || "任务已取消"), error: true });
        break;
    }
  }
  if (files.size) {
    const step = rows.find(row => row.title === "生成文件");
    if (step) { step.title = "生成 " + files.size + " 个文件"; step.files = [...files]; }
  }
  return rows;
}

export function TaskSteps({ task, events, running = false, expanded = false, web = false }: {
  web?: boolean; task: Run; events?: RunEvent[]; running?: boolean; expanded?: boolean;
}) {
  const [open, setOpen] = useState(expanded);
  const [past, setPast] = useState<RunEvent[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open || events || past || running) return;
    const abort = new AbortController();
    setFailed(false);
    // Completed tasks replay a finite SSE stream. Do not subscribe every old
    // turn when opening a long project.
    void fetch(appPath("/api/runs/" + task.id + "/stream"), { signal: abort.signal, cache: "no-store" })
      .then(async r => {
        if (!r.ok) throw Error();
        const history: RunEvent[] = (await r.text()).split("\n")
          .filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
        if (!history.some(e => e.type === "run.done")) throw Error();
        if (!abort.signal.aborted) setPast(history);
      }).catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [open, task.id, events, past, running, retry]);
  const steps = stepsOf(events ?? past ?? [], task, web);
  const passed = (events ?? past)?.some(e => e.type === "build.passed");
  return <div className="task-steps">
    <button className="step-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      {running ? <i className="spinner"/> : <Icon name={task.status === "ready" ? "check" : "history"} size={15}/>}
      {running ? STATUS[task.status] : steps.length ? steps.length + " 个步骤" : "查看执行过程"}
      {passed && task.mode !== "restore" && <span>编译通过</span>}
      <Icon name="down" size={14}/>
      {running && <RunningTime task={task}/>}
    </button>
    {open && <div className="step-list">
      {steps.map((step, i) => <div className={step.error ? "step danger" : "step"} key={i}>
        {step.files ? <details><summary>{step.title}</summary>{step.files.map(path => <div className="mono" key={path}>{path}</div>)}</details> :
          <>{step.title} {step.note && <small>{step.note}</small>}</>}
      </div>)}
      {!steps.length && (failed ? <button className="plain-btn" onClick={() => setRetry(retry + 1)}>加载失败，重试</button> : "正在读取执行记录…")}
    </div>}
  </div>;
}

export function VersionCard({ number, current, live, version, inspect, compare, history }: {
  number: number; current: boolean; live: boolean; version: VersionLite; inspect: () => void; compare?: () => void; history: () => void;
}) {
  return <div className="version-card" data-version-id={version.id}>
    <button onClick={compare ?? inspect}>
      <span><Icon name="layers" size={16}/>版本 V{number}{current && <small>当前草稿</small>}{live && <small>线上</small>}</span>
      <strong>{version.label}</strong>
      <span>{version.fileCount} 个文件 · {compare ? "与草稿对比" : current ? "查看预览" : "只读预览"}<Icon name="arrow" size={14}/></span>
    </button>
    {!current && compare && <button className="card-preview" aria-label={"只读预览 V" + number}
      onClick={inspect}><Icon name="eye" size={14}/>只读预览</button>}
    <button className="icon-btn" title="查看版本历史" aria-label={"查看 V" + number + " 的版本历史"} onClick={history}><Icon name="history" size={16}/></button>
  </div>;
}
