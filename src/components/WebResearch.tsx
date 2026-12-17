"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { appPath } from "@/lib/app-path";
import StudioDialog from "./StudioDialog";
import "./web-research.css";

const modes = { auto: "自动判断", search: "联网搜索", read: "读取网页", screen: "截图分析", off: "关闭联网" };
type Mode = keyof typeof modes;
type Result = {
  mode: Exclude<Mode, "auto" | "off">; time: number; ms: number; answer: string;
  searches: number; reads: number; input: number | null; output: number | null; cost: number | null;
  images?: string[]; views?: string[]; skipped?: number; sources: string[];
  captureMs?: number; visionMs?: number;
};

function split(text: string) {
  const url = text.match(/https?:\/\/[^\s，。！？；、<>「」"）]+/i)?.[0] ?? "";
  return { url, query: text.replace(url, "").trim() };
}

export default function WebResearch({ disabled, attach }: {
  disabled: boolean; attach: (files: () => Promise<File[]>) => Promise<void>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const current = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("auto");
  const [viewport, setViewport] = useState("desktop");
  const [query, setQuery] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<string[]>([]);
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  useEffect(() => () => current.current?.abort(), []);

  const action = mode !== "auto" ? mode : !url.trim() ? "search" :
    /^(?:请)?(?:读取|阅读|总结|提取|概括)/.test(query.trim()) ? "read" :
    /截图|视觉|配色|布局|设计风格|界面|排版/.test(query) ? "screen" : "read";
  function show() {
    if (!result) {
      const composer = button.current?.closest(".chat-box, .composer-box, form");
      const fields = split(composer?.querySelector("textarea")?.value ?? "");
      setUrl(fields.url);
      setQuery(fields.query);
    }
    setOpen(true);
  }
  function stop() {
    current.current?.abort();
    current.current = null;
    setBusy(false);
    setProgress([]);
  }
  function reset() {
    setResult(undefined);
    setError("");
    setProgress([]);
  }
  async function run() {
    if (current.current || action === "off") return;
    reset();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    const started = performance.now();
    try {
      const response = await fetch(appPath("/api/research"), {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: action, viewport, query: query.trim(), url: action === "search" ? undefined : url.trim() }),
      });
      if (!response.ok) throw Error((await response.json()).error);
      if (!response.body) throw Error("未收到调研结果");
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "", done = false;
      while (!done) {
        const chunk = await reader.read();
        if (chunk.done) throw Error("连接中断，未收到完整结果。");
        buffer += chunk.value;
        const lines = buffer.split("\n");
        buffer = lines.pop()!;
        for (const line of lines) {
          if (controller.signal.aborted) return;
          const event = JSON.parse(line);
          if (event.error) throw Error(event.error);
          if (event.step) setProgress(list => [...list, event.step]);
          if (event.result) { setResult(event.result); done = true; }
        }
      }
    } catch (e) {
      if (!controller.signal.aborted) setError((e instanceof Error ? e.message : "调研失败") +
        " · " + ((performance.now() - started) / 1000).toFixed(1) + " 秒");
    } finally {
      if (current.current === controller) { current.current = null; setBusy(false); }
    }
  }
  function useResult(r: Result, includeImages: boolean) {
    const report = [modes[r.mode], new Date(r.time).toLocaleString(), query, r.answer, "来源", ...r.sources].join("\n");
    void attach(async () => {
      const files = [new File([report], "联网调研.md", { type: "text/markdown" })];
      if (includeImages) for (const [i, image] of (r.images ?? []).entries()) {
        const blob = await (await fetch(image)).blob();
        files.push(new File([blob], r.views?.[i] === "desktop" ? "桌面首屏.jpg" : "手机首屏.jpg", { type: blob.type }));
      }
      return files;
    });
    setOpen(false);
  }
  return <>
    <button type="button" ref={button} disabled={disabled} onClick={show} aria-haspopup="dialog">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true">
        <circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>
      </svg>联网调研
    </button>
    {open && createPortal(<StudioDialog title="联网调研" close={() => { stop(); setOpen(false); }}>
      <div className="research-pane">
        <label>调研方式
          <select value={mode} disabled={busy} onChange={e => { reset(); setMode(e.target.value as Mode); }}>
            {Object.entries(modes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {action !== "off" && <>
          {mode !== "search" && <label>公开网址
            <input placeholder="https://…" disabled={busy} value={url} maxLength={2048}
              onChange={e => { reset(); setUrl(e.target.value); }}/>
          </label>}
          <label>{action === "search" ? "搜索问题" : "关注点（可选）"}
            <textarea rows={3} disabled={busy} value={query} placeholder="输入关键词，或粘贴网址并描述想了解的内容"
              onChange={e => {
                reset();
                const next = split(e.target.value);
                if (mode !== "search" && next.url && !url) { setUrl(next.url); setQuery(next.query); }
                else setQuery(e.target.value);
              }}/>
          </label>
          {action === "screen" && <label>截图范围
            <select value={viewport} disabled={busy} onChange={e => { reset(); setViewport(e.target.value); }}>
              <option value="desktop">桌面首屏</option><option value="mobile">手机首屏</option><option value="both">桌面和手机首屏</option>
            </select>
          </label>}
          <small>仅在点击下方按钮后联网。问题、网址或截图会发给百炼，请勿输入私密信息。{action === "screen" && "本地浏览器禁用脚本，动态页面可能不完整。"}</small>
          <div className="research-controls">
            <button type="button" className="btn btn-primary" onClick={busy ? stop : run}
              disabled={!busy && (query.length > 600 || !(action === "search" ? query.trim() : url.trim()))}>
              {busy ? "停止调研" : "开始" + modes[action]}</button>
            {query.length > 600 && <small role="alert">问题请缩短至 600 字内。</small>}
            {result && <button type="button" className="btn" onClick={() => { reset(); setQuery(""); setUrl(""); }}>清空</button>}
          </div>
        </>}
        {action === "off" && <p>已关闭调研。普通发送不会自动访问网页。</p>}
        {busy && <small role="status">{progress.at(-1) || "正在提交调研请求"}…</small>}
        {error && <small role="alert">{error}</small>}
        {result && <article aria-label="联网调研结果">
          <strong>{modes[result.mode]} · {(result.ms / 1000).toFixed(2)} 秒</strong>
          <small>{new Date(result.time).toLocaleString()} · {result.captureMs !== undefined && result.visionMs !== undefined ?
            "本地截图 " + (result.captureMs / 1000).toFixed(2) + " 秒 · 视觉分析 " + (result.visionMs / 1000).toFixed(2) + " 秒" :
            "搜索 " + result.searches + " 次 · 抓取 " + result.reads + " 次"}</small>
          <small>输入 {result.input ?? "未知"} / 输出 {result.output ?? "未知"} Token · {result.cost === null ? "费用未知" : "估算 ¥" + result.cost.toFixed(6)}（未扣免费额度）</small>
          {!!result.skipped && <small>有 {result.skipped} 个资源未能加载，截图可能不完整。</small>}
          <div className="research-shots">{result.images?.map((image, i) =>
            <img key={i} src={image} alt={result.views?.[i] === "desktop" ? "桌面首屏" : "手机首屏"}/>)}</div>
          <p>{result.answer || "未获得可核实的工具结果，无法确认已读取目标页面。请换个问题或网址。"}</p>
          {!!result.sources.length && <strong>工具返回的来源</strong>}
          {result.sources.map((href, i) => <a key={href} href={href} target="_blank" rel="noopener noreferrer">[{i + 1}] {href}</a>)}
          {!!result.answer && <>
            <small>引用占用 1 份文档名额。返回对话后可查看、移除或发送。</small>
            <div className="research-controls">
              <button className="btn btn-primary" type="button" onClick={() => useResult(result, false)}>引用调研结果</button>
              {!!result.images?.length && <button className="btn" type="button" onClick={() => useResult(result, true)}>同时附上截图</button>}
            </div>
          </>}
        </article>}
      </div>
    </StudioDialog>, document.body)}
  </>;
}
