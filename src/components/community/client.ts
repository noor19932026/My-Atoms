import { appPath } from "@/lib/app-path";
import { useEffect, useState } from "react";

export { RESOURCE_CATEGORIES as categories } from "@/lib/types";
export type { Resource as SharedWork } from "@/lib/types";

export class RequestError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function communityRequest<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    cache: "no-store", signal,
    ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new RequestError(response.status, data?.error || "社区服务暂时不可用，请稍后重试。");
  }
  return data;
}

export function errorText(error: unknown) {
  return error instanceof RequestError ? error.message : "连接失败，请检查网络后重试。";
}

// Refresh when a visitor returns from another tab. Discard stale responses if
// an author changes publication status during a request.
export function useCommunity<T>(url: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let request: AbortController | undefined;
    async function load() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const result = await communityRequest<T>(url, undefined, controller.signal);
        if (controller.signal.aborted) return;
        setData(result);
        setError("");
      } catch (e) {
        if (controller.signal.aborted) return;
        setData(undefined);
        setError(e instanceof RequestError && e.status === 404 ? "作品已撤下或不存在。" : errorText(e));
      }
    }
    void load();
    window.addEventListener("focus", load);
    window.addEventListener("pageshow", load);
    return () => {
      request?.abort();
      window.removeEventListener("focus", load);
      window.removeEventListener("pageshow", load);
    };
  }, [url, retry]);
  return { data, error, refresh: () => { setError(""); setRetry(n => n + 1); } };
}

export const resourcePath = (id: string) => appPath("/resources/" + encodeURIComponent(id));
export const resourceApi = (id: string) => appPath("/api/resources/" + encodeURIComponent(id));
export const workColor = (accent: string) => /^#[0-9a-f]{6}$/i.test(accent) ? accent : "#5368ed";
