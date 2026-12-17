"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { livePath, liveSelection, type LiveSelection } from "@/lib/live-selection";
import type { VisualAttachment } from "./VisualCheck";
import { Icon } from "./StudioIcons";

export type PickerOptions = {
  versionId: string;
  projectUrl: string;
  start: boolean;
  consume: () => void;
  attach: (selection: VisualAttachment) => void;
};

export default function LivePicker({ frame, mobile, options }: {
  frame: RefObject<HTMLIFrameElement | null>; mobile: boolean; options: PickerOptions;
}) {
  const [active, setActive] = useState(false);
  const [error, setError] = useState("");
  const [nodes, setNodes] = useState<LiveSelection["nodes"]>([]);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const command = useRef<(action: string, index?: number) => void>(() => {});
  const attach = useRef(options.attach);
  const { projectUrl, versionId } = options;

  useEffect(() => {
    attach.current = options.attach;
    if (options.start) {
      options.consume();
      setActive(true);
    }
  }, [options]);

  useEffect(() => {
    const preview = frame.current?.contentWindow;
    if (!active || !preview) return;
    setError("");
    setNodes([]);
    setBusy(false);
    const token = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
    const controller = new AbortController();
    let reading = false, saving = false;
    const fail = (message: string) => {
      reading = false;
      setBusy(false);
      setError(message);
    };
    const timeout = () => fail("预览未响应，请退出后重新加载预览。");
    let timer = window.setTimeout(timeout, 4000);
    const send = (action: string, index?: number) => {
      if (action === "read") {
        reading = true;
        setBusy(true);
        window.clearTimeout(timer);
        timer = window.setTimeout(timeout, 4000);
      }
      preview.postMessage({ type: "atoms:live", action, token, index }, "*");
    };
    command.current = send;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setActive(false);
    };
    async function message(event: MessageEvent) {
      const data = event.data;
      if (event.source !== preview || data?.token !== token || saving) return;
      if (data.type === "atoms:live:exit") return setActive(false);
      if (data.type === "atoms:live:ready" && !reading) window.clearTimeout(timer);
      if (data.type === "atoms:live:lost") {
        window.clearTimeout(timer);
        setNodes([]);
        return fail("此元素不可用，请重新点选。");
      }
      if (data.type === "atoms:live:selected" && !reading) {
        const path = livePath.safeParse(data.nodes);
        if (!path.success || !Number.isInteger(data.index) || !path.data[data.index]) {
          setNodes([]);
          return fail("无法读取此元素，请重新点选。");
        }
        setError("");
        setNodes(path.data);
        setIndex(data.index);
      }
      if (data.type !== "atoms:live:read" || !reading) return;
      window.clearTimeout(timer);
      reading = false;
      const selection = liveSelection.safeParse({
        kind: "live", versionId, viewport: mobile ? "mobile" : "desktop",
        width: data.width, height: data.height, nodes: data.nodes, trail: data.trail,
      });
      if (!selection.success) return fail("元素信息不完整，请重新点选。");
      saving = true;
      try {
        const res = await fetch(projectUrl + "/visual", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(selection.data), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        const result = await res.json();
        if (controller.signal.aborted) return;
        if (!res.ok) return fail(result.error || "无法引用，请重试。");
        setActive(false);
        attach.current(result);
      } catch {
        if (!controller.signal.aborted) fail("未能引用元素，请检查连接后重试。");
      } finally { saving = false; }
    }
    window.addEventListener("message", message);
    window.addEventListener("keydown", escape);
    send("start");
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("message", message);
      window.removeEventListener("keydown", escape);
      send("end");
    };
  }, [active, frame, mobile, versionId, projectUrl]);

  if (!active) return <button className="plain-btn live-start" aria-label="点选元素"
    title="打开页面或弹窗后，点选其中的元素" onClick={() => setActive(true)}>
    <Icon name="select" size={16}/><span>点选元素</span>
  </button>;
  const selected = nodes[index];
  return <div className="live-controls">
    <span role="status">{error || (selected ?
      (nodes.slice(0, index + 1).some(n => n.dialog) ? "弹窗 · " : "") + selected.width + " × " + selected.height :
      "点击预览中的元素，Esc 退出")}</span>
    {selected && <>
      <select aria-label="选择元素层级" value={index} disabled={busy} onChange={e => {
        const next = Number(e.target.value);
        setIndex(next);
        command.current("focus", next);
      }}>
        {nodes.map((node, i) => <option key={i} value={i}>
          {i + 1} · {node.tag} {node.dialog ? "弹窗" : ""} {node.width} × {node.height}
        </option>)}
      </select>
      <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => command.current("read", index)}>
        {busy ? "引用中…" : "引用到对话"}
      </button>
    </>}
    <button className="plain-btn" onClick={() => setActive(false)}>退出点选</button>
  </div>;
}
