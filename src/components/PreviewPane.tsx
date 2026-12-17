"use client";

import { useEffect, useRef, useState } from "react";
import { readLog, type LogEntry } from "@/lib/preview-log";
import { Icon } from "./StudioIcons";
import LivePicker, { type PickerOptions } from "./LivePicker";
import ProjectInsights, { type InsightOptions } from "./ProjectInsights";

export default function PreviewPane({ url, report, onLog, onDiagnose, webLabel, progress, failure, retry, insights, onLoaded, candidate, sync, picker }: {
  picker?: PickerOptions;
  onLoaded?: (version?: string) => void;
  candidate?: boolean;
  sync?: () => Promise<void>;
  insights?: InsightOptions;
  webLabel?: string; progress?: string; failure?: string; retry?: () => void;
  url: string | null; report?: (status: number, reason?: string) => void; onDiagnose?: () => void;
  onLog?: (entry: LogEntry) => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timeout, setTimeoutText] = useState("");
  const problem = error || (!ready && timeout);
  // 沙箱 iframe 是跨源的，父页面不能调 contentWindow.location.reload()；
  // 用改变 src 的方式触发重载，同时兼作缓存穿透。
  const [mobile, setMobile] = useState(false);
  const [nonce, setNonce] = useState(0);
  const src = url ? `${url}${url.includes("?") ? "&" : "?"}r=${nonce}` : null;

  useEffect(() => {
    let second = 0, count = 0;
    const reported = new Map<string, number>();
    function onMessage(e: MessageEvent) {
      if (!ref.current || e.source !== ref.current.contentWindow) return;
      const d = e.data;
      if (!d || typeof d !== "object") return;
      const now = Date.now();
      if (now - second >= 1000) { second = now; count = 0; }
      if (d.type === "atoms:log" && onLog && ++count <= 50) {
        const entry = readLog(d);
        if (!entry || entry.kind === "ready" || entry.kind === "request") return;
        onLog(entry);
        if (entry.kind !== "console") setError(entry.message);
      }
      if (d.type === "atoms:ready" && ++count <= 50) {
        setReady(true);
        onLog?.({ kind: "ready", level: "info", message: "应用已加载", frames: [] });
      }
      if (d.type === "atoms:error" || d.type === "atoms:request-error") {
        const status = d.type === "atoms:error" ? 0 : d.status;
        if (!Number.isInteger(status) || status < -1 || status > 599) return;
        if (status === 0) {
          setError(current => current || "脚本运行异常");
        } else {
          const message = status < 0 ? "数据请求未收到响应" : "数据请求失败 · HTTP " + status;
          setError(message);
          if (++count <= 50) onLog?.({ kind: "request", level: "error", message, frames: [] });
        }
        const reason = status === 400 && ["length", "required", "number", "date", "option"].includes(d.reason)
          ? d.reason : undefined;
        const key = status + "/" + (reason || "");
        if (now - (reported.get(key) || 0) < 5000) return;
        reported.set(key, now);
        report?.(status, reason);
      }
    }
    // A restored preview can finish before hydration. Install the bridge first.
    window.addEventListener("message", onMessage);
    setListening(true);
    return () => window.removeEventListener("message", onMessage);
  }, [report, onLog, src]);

  useEffect(() => {
    setReady(false);
    setError(null);
  }, [url]);

  useEffect(() => {
    setTimeoutText("");
    if ((!candidate && !sync) || !src || !listening || ready || error) return;
    // 过期版本会返回 404，跨源 iframe 的 load 事件无法说明应用已启动。
    let current = true;
    const timer = setTimeout(() => {
      setTimeoutText(candidate ? "未收到修改预览的启动信号，请重新加载或返回工作台同步方案。" :
        "预览尚未就绪，请尝试重新加载。");
      if (sync) void sync().catch(() => {
        if (current) setTimeoutText("暂时无法同步最新草稿，请检查连接后重新加载。");
      });
    }, 20000);
    return () => { current = false; clearTimeout(timer); };
  }, [candidate, src, listening, ready, error, sync]);

  useEffect(() => {
    if (!src || !ready || error || ref.current?.getAttribute("src") !== src) return;
    onLoaded?.(new URL(src, window.location.href).searchParams.get("v") || undefined);
    return () => onLoaded?.(undefined);
  }, [src, ready, error, onLoaded]);

  return (
    <div className="frame-wrap">
      <div className="browser">
        <div className="tabs">
          <button className={"tab" + (!mobile ? " active" : "")} aria-pressed={!mobile} onClick={() => setMobile(false)}><Icon name="desktop" size={15}/>桌面</button>
          <button className={"tab" + (mobile ? " active" : "")} aria-pressed={mobile} onClick={() => setMobile(true)}><Icon name="phone" size={15}/>手机</button>
        </div>
        <span className="url" title={webLabel}>{webLabel || (candidate ? "只读预览" : url ? "预览数据与线上分开" : "")}</span>
        {picker && ready && !problem && <LivePicker key={"picker:" + src + String(mobile)} options={picker} frame={ref} mobile={mobile}/>}
        {insights && <ProjectInsights key={src + String(mobile)} options={insights} frame={ref} ready={ready}/>}
        {problem ? (
          error && onDiagnose ? <button className="btn btn-sm badge-red" onClick={onDiagnose}>查看诊断</button> :
            <span className="badge badge-red">预览异常</span>
        ) : ready ? (
          <span className="badge badge-green">
            <span className="dot" />
            已就绪
          </span>
        ) : url ? (
          <span className="badge">
            <span className="spinner" style={{ width: 9, height: 9 }} />
            加载
          </span>
        ) : null}
        <button
          className="icon-btn" disabled={!src} aria-label="重新加载"
          onClick={() => {
            setReady(false);
            setError(null);
            setNonce((n) => n + 1);
          }}
          title="重新加载"
        >
          <Icon name="refresh" size={16}/>
        </button>
      </div>

      {src && listening ? (
        <div className={"frame" + (mobile ? " mobile" : "")}>
          <iframe
            key={src}
            ref={ref}
            src={src}
            sandbox={webLabel || candidate ? "allow-scripts" : "allow-scripts allow-forms allow-modals"}
            referrerPolicy="no-referrer"
            title={candidate ? "修改预览" : "应用预览"}
          />
        </div>
      ) : (
        <div className="preview-empty">
          {failure ? <><Icon name="history" size={30}/><strong>还没有可用的版本</strong>
            <span>{failure}</span>
            <button className="btn" onClick={retry}>重新编辑需求</button></> :
            <><Icon name="layers" size={36}/><strong>{progress || "等待应用预览"}</strong>
              {progress && <div className="build-track" aria-hidden="true"/>}
              <span>构建通过后，应用会显示在这里。</span></>}
        </div>
      )}

      {problem ? (
        <div
          className="mono"
          style={{
            padding: "8px 12px",
            borderTop: "1px solid var(--line)",
            color: "var(--red)",
            fontSize: 11.5,
            maxHeight: 92,
            overflow: "auto",
          }}
        >
          {problem}
        </div>
      ) : null}
    </div>
  );
}
