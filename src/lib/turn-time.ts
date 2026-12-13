import type { Run } from "./types";

export function formatDuration(ms: number) {
  if (ms < 1000) return "不足 1 秒";
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return [
    hours ? hours + " 小时" : "",
    minutes ? minutes % 60 + " 分" : "",
    seconds % 60 + " 秒",
  ].filter(Boolean).join(" ");
}

// 只计入系统处理时间，不能把等待确认的间隔算作模型耗时。
export function runDuration(task: Pick<Run, "startedAt" | "finishedAt" | "preparationMs">, now?: number) {
  const end = task.finishedAt ?? now;
  if (end === undefined || !Number.isFinite(task.startedAt) || !Number.isFinite(end) || end < task.startedAt) return;
  return (task.preparationMs ?? 0) + end - task.startedAt;
}

const timestamp = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function completionTime(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0 || !Number.isFinite(new Date(ms).valueOf())) return;
  return timestamp.format(ms);
}
