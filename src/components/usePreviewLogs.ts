"use client";

import { useCallback, useEffect, useState } from "react";
import { readLog, type LogEntry, type RuntimeLog } from "@/lib/preview-log";

const limit = 100;
let sequence = 0;

function restore(key: string): RuntimeLog[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || "[]");
    if (!Array.isArray(saved)) return [];
    return saved.slice(0, limit).flatMap((item, i) => {
      const entry = readLog(item);
      if (!entry || !Number.isSafeInteger(item.ts) || item.ts <= 0 || item.ts > 8.64e15) return [];
      return [{ ...entry, ts: item.ts, id: "saved-" + i }];
    });
  } catch { return []; }
}

// 仅存当前标签页，版本切换时不允许短暂显示或写入之前的列表。
export function usePreviewLogs(scope: string | undefined) {
  const key = scope ? "atoms.preview.logs:" + scope : "";
  const [state, setState] = useState<{ key: string; entries: RuntimeLog[] }>({ key: "", entries: [] });
  useEffect(() => {
    setState({ key, entries: key ? restore(key) : [] });
  }, [key]);
  useEffect(() => {
    if (!key || state.key !== key) return;
    try {
      if (state.entries.length) sessionStorage.setItem(key, JSON.stringify(state.entries));
      else sessionStorage.removeItem(key);
    } catch { /* 禁用存储或空间不足时仅在内存查看 */ }
  }, [state, key]);
  const addLog = useCallback((entry: LogEntry) => {
    const log = { ...entry, id: "event-" + ++sequence, ts: Date.now() };
    setState(current => !key || current.key !== key ? current :
      { key, entries: [log, ...current.entries.slice(0, limit - 1)] });
  }, [key]);
  const clearLogs = useCallback(() => setState({ key, entries: [] }), [key]);
  return { logs: key === state.key ? state.entries : [], addLog, clearLogs };
}
