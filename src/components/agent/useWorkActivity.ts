"use client";

import { useEffect, useRef, useState } from "react";
import { requestId } from "../design/client";
import type { Activity as Task } from "@/lib/agents/activity";
import type { PartialReport } from "@/lib/agents/partial";

export type PartialResult = PartialReport & { ref: string };
type Update = { activity: Task | null; partial?: PartialResult };
export type Ticket = { id: string; current: boolean };

const inFlight = (task?: Task | null) => task?.status === "running" || task?.status === "checking";
const json = (body: object) => ({
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

export function useWorkActivity(url: string, version: string | undefined, release: () => void, refresh: () => Promise<void>) {
  const [task, setTask] = useState<Task>();
  const [partial, setPartial] = useState<PartialResult>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [disconnected, setDisconnected] = useState(false);
  const [answer, setAnswer] = useState("");
  const [input, edit] = useState("");
  const [followId, setFollowId] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const primary = useRef<Ticket | undefined>(undefined);
  const follow = useRef<{ id: string; text: string; parent: string; revision: number } | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  const operation = useRef(0);
  const current = useRef<Task | undefined>(undefined);

  function clearPoll() {
    generation.current++;
    clearTimeout(timer.current);
  }

  // Once an associated message or a cancellation is sent, only the project activity can decide
  // whether the original work continues. Do not abort the original server operation for a question.
  function detach() {
    if (!primary.current) return;
    primary.current.current = false;
    primary.current = undefined;
    release();
  }

  function start(id: string) {
    clearPoll();
    const ticket = { id, current: true };
    primary.current = ticket;
    setAnswer("");
    setNotice("");
    setError("");
    setDisconnected(false);
    setPartial(undefined);
    timer.current = setTimeout(poll, 1000);
    return ticket;
  }

  function done(ticket: Ticket, details?: PartialResult, message?: string) {
    if (ticket !== primary.current) return;
    clearPoll();
    primary.current = undefined;
    current.current = undefined;
    setTask(undefined);
    setError("");
    setDisconnected(false);
    if (details) {
      setNotice(message ?? "有目标未完成，草稿未改变。");
      setPartial(details);
    }
  }

  function receive({ activity, partial: result }: Update) {
    const previous = current.current;
    setDisconnected(false);
    if (activity && activity.baseVersionId !== version) {
      detach();
      current.current = undefined;
      setTask(undefined);
      void refresh().catch(() => setError("草稿已变化，请刷新工作台。"));
      return;
    }
    if (inFlight(activity) && activity) {
      if (previous && activity.revision < previous.revision) {
        timer.current = setTimeout(poll, 1600);
        return;
      }
      if (previous && activity.requestId !== previous.requestId) detach();
      if (activity.requestId === follow.current?.id && activity.revision > follow.current.revision) {
        follow.current = undefined;
        edit("");
        setSubmitting(false);
        setAnswer("");
      }
      current.current = activity;
      setTask(activity);
      timer.current = setTimeout(poll, 1600);
      return;
    }
    // A preceding completed request may still be visible before the new POST reaches the server.
    if (primary.current && !previous && activity?.requestId !== primary.current.id) {
      timer.current = setTimeout(poll, 1600);
      return;
    }
    const watching = !!previous || !!primary.current;
    detach();
    current.current = undefined;
    setTask(undefined);
    setPartial(result);
    if (activity && (watching || result || activity.status === "interrupted"))
      setNotice(activity.summary);
    if (watching) {
      operation.current++;
      setSubmitting(false);
      setStopping(false);
      void refresh().catch(() => setError("工作台同步失败，请刷新查看。"));
    }
  }

  async function poll() {
    clearPoll();
    const token = generation.current;
    try {
      const response = await fetch(url + "/activity", { cache: "no-store", signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw Error();
      const data: Update = await response.json();
      if (generation.current !== token) return;
      receive(data);
    } catch {
      if (generation.current !== token) return;
      if (current.current || primary.current) {
        setDisconnected(true);
        timer.current = setTimeout(poll, 3500);
      }
    }
  }

  useEffect(() => {
    setNotice("");
    setPartial(undefined);
    setAnswer("");
    setError("");
    setTask(undefined);
    setDisconnected(false);
    edit("");
    setStopping(false);
    setSubmitting(false);
    if (version) void poll();
    return () => {
      clearPoll();
      operation.current++;
      current.current = undefined;
      follow.current = undefined;
      detach();
    };
  }, [url, version]);

  async function send() {
    const text = input.trim();
    if (!task || task !== current.current || task.status !== "running" || submitting || stopping ||
        !text || text.length > 4000) return;
    clearPoll();
    detach();
    const token = ++operation.current;
    const parent = { requestId: task.requestId, revision: task.revision };
    if (follow.current?.parent !== task.requestId || follow.current.revision !== task.revision ||
        follow.current.text !== text)
      follow.current = { id: requestId(), text, parent: task.requestId, revision: task.revision };
    const id = follow.current.id;
    setFollowId(id);
    setSubmitting(true);
    setError("");
    timer.current = setTimeout(poll, 1000);
    try {
      const response = await fetch(url + "/runs", json({ requestId: id, prompt: text,
        baseVersionId: task.baseVersionId, parent }));
      const data = await response.json();
      if (operation.current !== token) return;
      if (data.code !== "in_progress") follow.current = undefined;
      if (!response.ok) {
        setError(data.error || "补充未完成，请核对任务进度。");
        if (data.partial) setPartial(data.partial);
      } else {
        edit("");
        setAnswer(data.exchange?.text ?? "");
      }
    } catch {
      if (operation.current === token) setError("没有收到补充结果，正在同步任务。");
    } finally {
      if (operation.current === token) {
        setSubmitting(false);
        setFollowId(undefined);
        void refresh().catch(() => setDisconnected(true));
        void poll();
      }
    }
  }

  async function stop() {
    if (!task || stopping || task !== current.current) return;
    clearPoll();
    detach();
    const token = ++operation.current;
    setStopping(true);
    setSubmitting(false);
    setError("");
    try {
      const response = await fetch(url + "/activity", { ...json({ requestId: task.requestId, revision: task.revision }),
        signal: AbortSignal.timeout(12000) });
      const data = await response.json();
      if (operation.current !== token) return;
      if (!response.ok) throw Error();
      receive(data);
    } catch {
      if (operation.current === token) {
        setError("尚未确认停止结果，正在同步任务。");
        void poll();
      }
    } finally {
      if (operation.current === token) setStopping(false);
    }
  }

  return { task, partial, error, notice, answer, followId: submitting ? followId : undefined, submitting, stopping, disconnected, input, edit, send, stop,
    start, done, sync: poll, clear: () => { setPartial(undefined); setNotice(""); setAnswer(""); setError(""); } };
}
