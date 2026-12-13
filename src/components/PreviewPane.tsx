"use client";

import { useEffect, useRef, useState } from "react";

export default function PreviewPane({ url, report, onDiagnose }: {
  url: string | null; report: (status: number, reason?: string) => void; onDiagnose: () => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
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
    window.addEventListener("message", onMessage);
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
          <button className={"tab" + (!mobile ? " active" : "")} onClick={() => setMobile(false)}>桌面</button>
          <button className={"tab" + (mobile ? " active" : "")} onClick={() => setMobile(true)}>手机</button>
        </div>
        <span className="url">预览数据 · 与线上分开</span>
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
          className="btn btn-ghost btn-sm"
          onClick={() => {
            setReady(false);
            setError(null);
            setNonce((n) => n + 1);
          }}
          title="重新加载"
        >
          ⟳
        </button>
      </div>

      {src ? (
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
          生成完成后
          <br />
          这里会出现可以真实点击的应用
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
