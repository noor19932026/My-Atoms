"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./StudioIcons";

export default function PreviewPane({ url, report, onDiagnose }: {
  url: string | null; report: (status: number, reason?: string) => void; onDiagnose: () => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 沙箱 iframe 是跨源的，父页面不能调 contentWindow.location.reload()；
  // 用改变 src 的方式触发重载，同时兼作缓存穿透。
  const [mobile, setMobile] = useState(false);
  const [nonce, setNonce] = useState(0);
  const src = url ? `${url}${url.includes("?") ? "&" : "?"}r=${nonce}` : null;

  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (!ref.current || e.source !== ref.current.contentWindow) return;
      const d = e.data;
      if (!d || typeof d !== "object") return;
      if (d.type === "atoms:ready") setReady(true);
      if (d.type === "atoms:error" || d.type === "atoms:request-error") {
        setError(d.type === "atoms:error" ? "脚本运行异常" : "数据请求失败");
        report(d.type === "atoms:error" ? 0 : d.status, d.reason);
      }
    }
    // A restored preview can finish before hydration. Install the bridge first.
    window.addEventListener("message", onMessage);
    setListening(true);
    return () => window.removeEventListener("message", onMessage);
  }, [report]);

  useEffect(() => {
    setReady(false);
    setError(null);
  }, [url]);

  return (
    <div className="frame-wrap">
      <div className="browser">
        <div className="tabs">
          <button className={"tab" + (!mobile ? " active" : "")} aria-pressed={!mobile} onClick={() => setMobile(false)}><Icon name="desktop" size={15}/>桌面</button>
          <button className={"tab" + (mobile ? " active" : "")} aria-pressed={mobile} onClick={() => setMobile(true)}><Icon name="phone" size={15}/>手机</button>
        </div>
        <span className="url">预览数据与线上分开</span>
        {error ? (
          <button className="btn btn-sm badge-red" onClick={onDiagnose}>查看诊断</button>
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
            sandbox="allow-scripts allow-forms allow-modals"
            referrerPolicy="no-referrer"
            title="应用预览"
          />
        </div>
      ) : (
        <div className="preview-empty">
          <Icon name="layers" size={36}/><strong>等待应用预览</strong>
          <span>构建通过后，应用会显示在这里。</span>
        </div>
      )}

      {error ? (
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
          {error}
        </div>
      ) : null}
    </div>
  );
}
