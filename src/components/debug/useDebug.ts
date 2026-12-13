"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { DebugJob } from "@/lib/debug/types";

export type Mode = "auto" | "repair" | "reproduce";
export function active(job?: DebugJob) {
  return !!job && ["queued", "planning", "reproducing", "repairing", "checking"].includes(job.status);
}

export function useDebug(projectUrl: string, version: string | undefined, refresh: () => Promise<void>) {
  const url = projectUrl + "/debug";
  const [job, setJob] = useState<DebugJob>();
  const [issue, setIssue] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [retry, setRetry] = useState(0);
  const epoch = useRef(0);
  const locked = useRef(false);
  const request = useRef<{ key: string; id: string } | undefined>(undefined);
  const current = useRef<DebugJob | undefined>(undefined);
  const lastProject = useRef(projectUrl);
  const receive = useCallback((next: DebugJob | null) => {
    epoch.current++;
    current.current = next ?? undefined;
    setJob(current.current);
    setIssue("");
  }, []);

  const sync = useCallback(() => {
    epoch.current++;
    setRetry(value => value + 1);
  }, []);

  useEffect(() => {
    if (lastProject.current !== projectUrl) {
      lastProject.current = projectUrl;
      request.current = undefined;
      receive(null);
    }
    if (!version) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let controller: AbortController;
    const poll = async () => {
      if (locked.current) return;
      const ticket = ++epoch.current;
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      const previous = current.current;
      const id = active(previous) && previous?.baseVersionId === version ? previous.id : undefined;
      try {
        const response = await fetch(id ? url + "/" + encodeURIComponent(id) : url,
          { cache: "no-store", signal: controller.signal });
        if (ticket !== epoch.current || stopped) return;
        if (!response.ok) {
          if (response.status === 404 && !previous) return;
          throw Error();
        }
        const data = await response.json();
        if (ticket !== epoch.current || stopped) return;
        const next: DebugJob | null = data.debugJob;
        if (next === undefined || (id && next?.id !== id)) throw Error();
        const changed = previous?.id !== next?.id || previous?.status !== next?.status;
        current.current = next ?? undefined;
        setJob(current.current);
        setIssue("");
        if (changed && next && !active(next)) await refresh();
        if (!stopped && ticket === epoch.current && active(next ?? undefined)) timer = setTimeout(poll, 1250);
      } catch {
        if (!stopped && ticket === epoch.current) {
          setIssue("调试进度暂时无法同步，请重新读取。");
          if (active(current.current)) timer = setTimeout(poll, 4000);
        }
      } finally { clearTimeout(timeout); }
    };
    void poll();
    const focus = () => {
      if (!active(current.current) && !locked.current) sync();
    };
    window.addEventListener("focus", focus);
    return () => {
      window.removeEventListener("focus", focus);
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [projectUrl, url, version, refresh, retry, sync, receive]);

  const cancel = async () => {
    if (!job || !active(job) || locked.current) return;
    const ticket = ++epoch.current;
    locked.current = true;
    setCancelling(true);
    try {
      const res = await fetch(url + "/" + encodeURIComponent(job.id) + "/cancel", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json();
      if (!res.ok || data.debugJob?.id !== job.id) throw Error();
      if (ticket === epoch.current) receive(data.debugJob);
    } catch {
      if (ticket === epoch.current) setIssue("未确认取消结果，请同步后查看。");
    } finally {
      locked.current = false;
      setCancelling(false);
      sync();
    }
  };

  // Reuse the key only after a network failure on the exact same message and baseline.
  function payload(mode: Mode, prompt: string, issueId?: string) {
    const key = JSON.stringify([url, version, mode, prompt, issueId]);
    if (request.current?.key !== key) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
      request.current = { key, id };
    }
    const common = { requestId: request.current.id, baseVersionId: version };
    return mode === "auto" ? { ...common, debug: true } : { ...common, mode, issueId };
  }

  return { job, issue, cancelling, cancel, sync, payload, busy: active(job) && job?.baseVersionId === version,
    accepted(next?: DebugJob) {
      request.current = undefined;
      if (next) {
        receive(next);
        sync();
        if (!active(next)) void refresh().catch(() => setIssue("请重新同步调试结果。"));
      }
    } };
}
