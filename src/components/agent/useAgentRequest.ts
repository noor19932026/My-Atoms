"use client";

import { useEffect, useRef, useState } from "react";
import { appPath } from "@/lib/app-path";
import { endEvents, event, protocol, receipt, requestError, snapshot } from "@/lib/agents/contracts";
import type { AgentEvent, AgentRequest, CancelRequest, Snapshot } from "@/lib/agents/contracts";
import { requestId } from "../design/client";

const endpoint = appPath("/api/agent/requests");
type Phase = AgentEvent["kind"] | "sending" | "syncing" | "stopping" | "paused" | "rejected";
type Progress = {
  phase: Phase;
  summary: string;
  question?: string;
  accepted?: boolean;
  understanding?: string;
  usage?: Snapshot["usage"];
  result?: Snapshot["result"];
  resultRef?: string;
  actions?: Snapshot["actions"];
  code?: Snapshot["code"];
  cancellable?: boolean;
};
type Ticket = {
  id: string;
  path: string;
  seq: number;
  revision: number;
  task?: string;
  stream?: EventSource;
  timer?: ReturnType<typeof setTimeout>;
};

function close(ticket?: Ticket) {
  ticket?.stream?.close();
  clearTimeout(ticket?.timer);
}

class Rejection extends Error {}
async function request(path: string, body?: AgentRequest | CancelRequest) {
  const response = await fetch(path, {
    cache: "no-store", signal: AbortSignal.timeout(12000),
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body) } : {}),
  });
  const data: unknown = await response.json();
  if (!response.ok) throw new Rejection(requestError.parse(data).message);
  return data;
}

// Only the server-issued progress reference survives a reload, never the question or evidence.
export function useAgentRequest(projectId: string, versionId: string, open: boolean) {
  const key = endpoint + ":" + projectId + ":" + versionId;
  const [draft, edit] = useState("");
  const [progress, setProgress] = useState<Progress>();
  const active = useRef<Ticket | undefined>(undefined);
  const retry = useRef<AgentRequest | undefined>(undefined);

  function finish(ticket: Ticket, patch: Progress) {
    close(ticket);
    active.current = undefined;
    setProgress(prev => ({ question: prev?.question, accepted: !!ticket.seq, understanding: prev?.understanding, ...patch }));
  }

  function applySnapshot(ticket: Ticket, data: unknown) {
    if (active.current !== ticket) return;
    const value = snapshot.parse(data);
    if (value.requestId !== ticket.id || value.lastSeq < ticket.seq || value.task.revision < ticket.revision ||
        (ticket.task && value.task.taskId !== ticket.task) ||
        (value.task.baseVersionId && value.task.baseVersionId !== versionId)) throw Error();
    ticket.seq = value.lastSeq;
    ticket.task = value.task.taskId;
    ticket.revision = value.task.revision;
    retry.current = undefined;
    if (value.terminal) {
      if (value.terminal === "completed" || value.terminal === "waiting_for_user") edit("");
      finish(ticket, { phase: value.terminal, summary: value.summary, result: value.result,
        usage: value.usage, resultRef: value.resultRef, actions: value.actions, code: value.code });
      return;
    }
    setProgress(prev => ({ ...prev, phase: value.lastSeq === 1 ? "received" : "syncing",
      accepted: true, summary: value.summary, cancellable: value.actions.includes("cancel") }));
    listen(ticket);
  }

  async function sync(ticket: Ticket) {
    if (active.current !== ticket) return;
    close(ticket);
    ticket.stream = undefined;
    try {
      applySnapshot(ticket, await request(ticket.path));
    } catch (error) {
      if (active.current !== ticket) return;
      if (error instanceof Rejection && !ticket.seq) {
        try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
        finish(ticket, { phase: "rejected", summary: error.message });
      } else {
        setProgress(prev => ({ ...prev, phase: "paused", summary: "暂时无法确认结果。请检查连接后同步进度。" }));
      }
    }
  }

  function listen(ticket: Ticket) {
    const stream = new EventSource(ticket.path + "/stream?after=" + ticket.seq);
    ticket.stream = stream;
    const current = () => active.current === ticket && ticket.stream === stream;
    stream.onmessage = message => {
      if (!current()) return;
      try {
        const row = event.parse(JSON.parse(message.data));
        if (row.requestId !== ticket.id || (ticket.task && ticket.task !== row.taskId)) throw Error();
        if (row.seq <= ticket.seq) return;
        if (row.seq !== ticket.seq + 1 || row.revision < ticket.revision) throw Error();
        ticket.seq = row.seq;
        ticket.task = row.taskId;
        ticket.revision = row.revision;
        // Terminal events only announce availability. The snapshot carries the answer and references.
        if (endEvents.some(kind => kind === row.kind)) return void sync(ticket);
        setProgress(prev => ({ ...prev, phase: row.kind, summary: row.summary, resultRef: row.resultRef,
          understanding: row.kind === "understood" ? row.summary : prev?.understanding }));
      } catch {
        void sync(ticket);
      }
    };
    stream.onerror = () => {
      if (!current()) return;
      stream.close();
      ticket.stream = undefined;
      setProgress(prev => ({ ...prev, phase: "syncing", summary: "进度连接中断，正在重新同步…" }));
      ticket.timer = setTimeout(() => void sync(ticket), 1200);
    };
  }

  useEffect(() => {
    if (!open || active.current || progress) return;
    let id: string | null;
    try { id = sessionStorage.getItem(key); } catch { return; }
    if (!id || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) return;
    const ticket = { id, path: endpoint + "/" + id, seq: 0, revision: 1 };
    active.current = ticket;
    setProgress({ phase: "syncing", summary: "正在读取上次追问…" });
    void sync(ticket);
  }, [open, key]);

  useEffect(() => () => {
    close(active.current);
    active.current = undefined;
  }, []);

  async function send() {
    const text = draft.trim();
    if (active.current || !text || text.length > 4000) return;
    // Reuse the key only when the server might already have received this exact submission.
    const id = retry.current?.text === text ? retry.current.requestId : requestId();
    const body: AgentRequest = { protocol, requestId: id, conversationRef: projectId, text,
      view: { kind: "draft", ref: versionId } };
    const ticket = { id, path: endpoint + "/" + id, seq: 0, revision: 1 };
    active.current = ticket;
    setProgress({ phase: "sending", summary: "正在提交追问…", question: text });
    try {
      const ack = receipt.parse(await request(endpoint, body));
      if (active.current !== ticket) return;
      if (ack.requestId !== id || ack.progressPath !== ticket.path) throw Error();
      retry.current = undefined;
      try { sessionStorage.setItem(key, id); } catch { /* Storage is optional. */ }
      ticket.path = ack.progressPath;
      ticket.seq = ack.lastSeq;
      setProgress({ phase: "received", summary: "正在理解你的问题…", question: text, accepted: true, cancellable: true });
      if (ack.lastSeq > 1) await sync(ticket);
      else listen(ticket);
    } catch (error) {
      if (active.current !== ticket) return;
      const rejected = error instanceof Rejection;
      retry.current = rejected ? undefined : body;
      finish(ticket, { phase: "rejected", summary: rejected ? error.message :
        "未收到受理回执。再次发送同一问题将沿用本次请求。" });
    }
  }

  async function stop() {
    const previous = active.current;
    if (!previous?.seq || !progress?.cancellable || progress.phase === "stopping") return;
    // Invalidate the old stream and any earlier GET before the cancel request leaves the client.
    close(previous);
    const ticket = { ...previous, stream: undefined, timer: undefined };
    active.current = ticket;
    setProgress(prev => ({ ...prev, phase: "stopping", summary: "正在确认停止…" }));
    try {
      const body: CancelRequest = { protocol, requestId: requestId(), expectedRevision: ticket.revision };
      applySnapshot(ticket, await request(ticket.path + "/cancel", body));
    } catch {
      if (active.current === ticket) setProgress(prev => ({ ...prev, phase: "paused",
        summary: "未确认停止结果，请同步进度。" }));
    }
  }

  const pending = !!progress && progress.phase !== "rejected" && !endEvents.some(kind => kind === progress.phase);
  function resume() {
    const ticket = active.current;
    if (!ticket || progress?.phase !== "paused") return;
    setProgress(prev => ({ ...prev, phase: "syncing", summary: "正在同步进度…" }));
    void sync(ticket);
  }

  return { draft, edit, progress, pending, send, stop, resume };
}
