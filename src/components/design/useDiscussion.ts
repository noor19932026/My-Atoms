"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useChatFiles } from "../ChatFiles";
import { activeRevision, currentDiscussion, designRequest, DesignError, discussionUrl, rememberDiscussion,
  requestId, type Discussion } from "./client";

type Action = "messages" | "plan" | "cancel" | "confirm";
type Command = { action: Action; message?: string; expectedRevision: number; requestId: string; filesKey: string };
type Result = { session: Discussion; project?: Discussion["project"] };
type Issue = { text: string; reload?: boolean; command?: Command };

export function useDiscussion(modelEnabled: boolean) {
  const router = useRouter();
  const [session, setSession] = useState<Discussion>();
  const uploads = useChatFiles("design:" + (session?.id ?? ""), true);
  const [failedAction, setFailedAction] = useState<"messages" | "plan">();
  const [busy, setBusy] = useState<Action | "load" | "opening" | null>("load");
  const [issue, setIssue] = useState<Issue>();
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState("");
  const active = useRef<AbortController | null>(null);
  const waitingForAnswer = busy === "messages" || busy === "plan";

  const load = useCallback(async (id: string) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy("load");
    setSession(undefined);
    setIssue(undefined);
    setSending("");
    try {
      if (!id) return;
      const result = await designRequest<Result>(discussionUrl(id), undefined, controller.signal);
      if (!controller.signal.aborted) {
        setSession(result.session);
        if (result.session.pendingMessage) setReply(current => current || result.session.pendingMessage || "");
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof DesignError && e.status === 404) {
        rememberDiscussion("");
        setIssue({ text: "讨论不存在或当前工作区无权访问。" });
      } else setIssue({ text: (e as Error).message, reload: true });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(null);
      }
    }
  }, []);

  useEffect(() => {
    const restore = () => void load(currentDiscussion());
    restore();
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) restore(); };
    window.addEventListener("pageshow", onShow);
    return () => {
      active.current?.abort();
      active.current = null;
      window.removeEventListener("pageshow", onShow);
    };
  }, [load]);

  function open(id: string) {
    if (active.current) return;
    if (id !== currentDiscussion()) {
      setReply("");
      setFailedAction(undefined);
    }
    rememberDiscussion(id);
    void load(id);
  }

  function leave() {
    rememberDiscussion("");
    active.current?.abort();
    router.replace("/");
  }

  async function run(command: Command) {
    if (!session || active.current || session.status === "cancelled" || session.status === "handed_off") return;
    const { action, filesKey, ...body } = command;
    if (action !== "cancel" && (uploads.pending || filesKey !== uploads.active.key)) return;
    if (action !== "cancel" && !modelEnabled) return;
    if (action === "confirm" && (session.status !== "pending_confirmation" || !activeRevision(session)
      || failedAction || reply.trim())) return;
    if (action === "plan" && (session.pendingMessage || failedAction === "messages" || reply.trim())) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(action);
    setIssue(undefined);
    setSending(command.message || "");
    const path = discussionUrl(session.id);
    let navigating = false;
    try {
      const result = await designRequest<Result>(path + "/" + action,
        { ...body, attachments: action === "cancel" ? undefined : uploads.payload }, controller.signal);
      if (controller.signal.aborted) return;
      setSession(result.session);
      if (action === "messages" || action === "plan") uploads.sent(undefined, true);
      setFailedAction(undefined);
      if (action === "messages" || action === "cancel") setReply(result.session.pendingMessage ?? "");
      if (action === "confirm") {
        const project = result.project ?? result.session.project;
        if (!project?.slug) {
          setIssue({ text: "尚未取得项目地址，请重新同步讨论。", reload: true });
          return;
        }
        navigating = true;
        uploads.sent("project:" + project.slug);
        rememberDiscussion("");
        setBusy("opening");
        router.replace("/w/" + encodeURIComponent(project.slug));
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      const error = e as DesignError;
      if (action === "messages" || action === "plan") {
        setFailedAction(action);
        if (command.message) setReply(command.message);
      }
      if (error.status === 404) {
        rememberDiscussion("");
        setSession(undefined);
        setReply("");
        setIssue({ text: "讨论不存在或当前工作区无权访问。" });
      } else if (error.status === 409) {
        // Never replay an edit or confirmation against a revision the author has not reviewed.
        try {
          const latest = await designRequest<Result>(path, undefined, controller.signal);
          if (!controller.signal.aborted) {
            setSession(latest.session);
            if (latest.session.pendingMessage) setReply(current => current || latest.session.pendingMessage || "");
            setIssue({ text: error.message + " 已同步，请核对最新内容。" });
          }
        } catch {
          if (!controller.signal.aborted) setIssue({ text: "讨论状态已变化，请重新同步。", reload: true });
        }
      } else {
        const retryable = !error.status || error.status === 429 || error.status >= 500;
        setIssue({ text: error.message, command: retryable ? command : undefined });
      }
    } finally {
      if (active.current === controller && !navigating) {
        active.current = null;
        setBusy(null);
        setSending("");
      }
    }
  }

  function submit(action: Action, text?: string) {
    if (!session || issue?.reload) return;
    if (action === "cancel" && waitingForAnswer) {
      active.current?.abort();
      active.current = null;
    } else if (busy || active.current) return;
    const message = text?.trim();
    if (action === "messages" && (!message || message.length > 4000)) return;
    const last = issue?.command;
    // Retrying the same operation has the same identity, including after a lost response.
    const filesKey = uploads.active.key;
    if (last && last.filesKey === filesKey && last.action === action && last.message === message && last.expectedRevision === session.revision) {
      void run(last);
      return;
    }
    void run({ action, filesKey, expectedRevision: session.revision, requestId: requestId(), ...(message ? { message } : {}) });
  }

  function retry() {
    if (issue?.reload) void load(currentDiscussion());
    else if (issue?.command) {
      if (issue.command.filesKey === uploads.active.key) void run(issue.command);
      else submit(issue.command.action, issue.command.message);
    }
  }

  function updateReply(text: string) {
    if (issue?.command) setIssue(undefined);
    setReply(text);
  }

  return { uploads, session, busy, issue, reply, setReply: updateReply, sending, open, leave, submit, retry, waitingForAnswer, failedAction };
}
