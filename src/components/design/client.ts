import { appPath } from "@/lib/app-path";
import type { DesignSession } from "@/lib/design/types";

export type Discussion = DesignSession;

export function activeRevision(session: Discussion) {
  return session.source === "llm" && !session.needsRevision && !session.pendingMessage;
}

export function discussionLabel(session: Discussion) {
  if (session.status === "cancelled" || session.status === "handed_off") return statusNames[session.status];
  if (session.needsRevision || session.pendingMessage) return "待更新";
  return session.source === "rules" ? "需重新整理" : statusNames[session.status];
}

const activeKey = "studio.design.id";
let memoryId = "";

export function rememberDiscussion(id: string) {
  memoryId = id;
  try {
    if (id) sessionStorage.setItem(activeKey, id);
    else sessionStorage.removeItem(activeKey);
  } catch { /* Private browsing may disable storage. */ }
}

export function currentDiscussion() {
  try { return sessionStorage.getItem(activeKey) || ""; }
  catch { return memoryId; }
}

export const designRoot = appPath("/api/design-sessions");
export const discussionUrl = (id: string) => designRoot + "/" + encodeURIComponent(id);

export function requestId() {
  // Non-HTTPS development hosts may lack randomUUID.
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
}

export const statusNames: Record<DesignSession["status"], string> = {
  clarifying: "讨论中",
  pending_confirmation: "待确认",
  handed_off: "已创建项目",
  cancelled: "已取消",
};

export class DesignError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function designRequest<T>(url: string, body?: object, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort);
  const timeout = setTimeout(abort, 120_000);
  try {
    const response = await fetch(url, {
      signal: controller.signal, cache: "no-store",
      ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      throw new DesignError(response.status, data?.error || "讨论服务暂时不可用，请稍后重试。");
    }
    return data;
  } catch (e) {
    if (e instanceof DesignError) throw e;
    throw new DesignError(0, controller.signal.aborted ? "等待响应超时。请重试以获取本次结果。" : "连接中断，请检查网络后重试。");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}
