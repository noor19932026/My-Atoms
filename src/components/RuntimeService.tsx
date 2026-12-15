"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./StudioIcons";

const statuses = { running: "运行中", stale: "版本已变化", stopped: "已停止" };
const actions = { start: "启动", restart: "重启", stop: "停止" };
type State = { status: keyof typeof statuses; startedAt?: number; requests?: number; versionId?: string };

export default function RuntimeService({ projectUrl, versionId, version, disabled, reload }: {
  projectUrl: string; versionId: string; version: number; disabled: boolean; reload: () => void;
}) {
  const [service, setService] = useState<State>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [request, setRequest] = useState<{ action?: keyof typeof actions }>({});
  const afterStart = useRef(reload);
  afterStart.current = reload;
  useEffect(() => {
    const controller = new AbortController();
    const { action } = request;
    setBusy(true);
    setError("");
    void fetch(projectUrl + "/runtime-service", {
      signal: controller.signal, cache: "no-store",
      ...(action && { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, versionId }) }),
    }).then(async response => {
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.service || !Object.hasOwn(statuses, body.service.status)) {
        throw new Error(body?.error || "无法读取状态，请稍后刷新。");
      }
      if (controller.signal.aborted) return;
      const next: State = body.service;
      setService(next);
      if (action && action !== "stop" && next.status === "running" && (!next.versionId || next.versionId === versionId)) {
        afterStart.current();
      }
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason.message || "操作未完成，请刷新状态后重试。");
    }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [request, projectUrl, versionId]);

  const status = service?.status === "running" && service.versionId && service.versionId !== versionId ? "stale" : service?.status;
  return <section className="runtime-service" aria-label="草稿运行环境">
    <div className="chips">
      <strong>运行环境 · 草稿 V{version}</strong>
      <div className="spacer"/>
      <span className={status === "running" ? "badge badge-green" : "badge"} role="status">
        {busy ? "处理中…" : error ? "状态未知" : status ? statuses[status] : "读取中…"}
      </span>
      <button className="icon-btn" aria-label="刷新运行状态" title="刷新运行状态" disabled={busy}
        onClick={() => setRequest({})}><Icon name="refresh" size={15}/></button>
    </div>
    {error ? <p role="alert">{error}</p> : service && status !== "stopped" && <small>
      {status === "stale" ? "请重启以加载当前草稿。" :
        [service.startedAt && "启动于 " + new Date(service.startedAt).toLocaleString("zh-CN"),
          service.requests != null && service.requests + " 次请求"].filter(Boolean).join(" · ")}
    </small>}
    <div className="chips">
      {(Object.keys(actions) as Array<keyof typeof actions>).map(action =>
        <button key={action} type="button" className="btn btn-sm"
          disabled={disabled || busy || !status || !!error || (action === "start" ? status !== "stopped" : status === "stopped")}
          onClick={() => setRequest({ action })}>{actions[action]}</button>)}
    </div>
    <small>启动或重启会重新加载当前预览。停止后仍可使用普通预览，线上版本不受影响。</small>
  </section>;
}
