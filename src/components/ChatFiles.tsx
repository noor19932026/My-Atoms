"use client";

import { useEffect, useRef, useState } from "react";
import type { ClipboardEvent, DragEvent } from "react";
import "./chat-files.css";
import { requestId } from "./design/client";
import StudioDialog from "./StudioDialog";
import WebResearch from "./WebResearch";

type Item = { name: string; image?: string; text?: string };
type Group = { items: Item[]; key: string };
const empty: Group = { items: [], key: "" };
const bytes = 1024 * 1024;
const hint = "3 张 PNG / JPG / WebP（每张 ≤ 8 MiB、2400 万像素）和 1 份 UTF-8 MD / TXT（≤ 24 KiB、8000 字符）";

// Explicit re-use within one open tab only. Never put user files in localStorage or a chat log.
const recent = new Map<string, Group>();
function remember(scope: string, group: Group) {
  if (!group.items.length) return;
  recent.delete(scope);
  recent.set(scope, group);
  if (recent.size > 4) recent.delete(recent.keys().next().value!);
  setTimeout(() => { if (recent.get(scope)?.key === group.key) recent.delete(scope); }, 30 * 60_000);
}

async function prepare(file: File): Promise<Item> {
  const name = file.name || "截图";
  if (!file.size) throw Error("不能添加空文件。");
  if (/\.(txt|md|markdown)$/i.test(name)) {
    if (file.size > 24576) throw Error("文档超过 24 KiB，请摘取相关段落。");
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
    catch { throw Error("请将文档另存为 UTF-8 纯文本。"); }
    if (!text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/.test(text)) throw Error("文档为空或包含非文本内容。");
    if ([...text].length > 8000) throw Error("文档超过 8000 字符，请精简后再添加。");
    return { name, text };
  }
  if (file.size > 8 * bytes) throw Error("单张图片不能超过 8 MiB。");
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const magic = String.fromCharCode(...head);
  if (!(magic.startsWith("\x89PNG\r\n\x1a\n") || magic.startsWith("\xff\xd8\xff") ||
      (magic.startsWith("RIFF") && magic.slice(8) === "WEBP"))) throw Error("仅支持 PNG、JPEG、WebP、Markdown 和 TXT。");
  const bitmap = await createImageBitmap(file).catch(() => { throw Error("图片损坏或无法解码。"); });
  try {
    const { width, height } = bitmap;
    if (width * height > 24_000_000) throw Error("图片超过 2400 万像素，请裁剪或缩小后添加。");
    const scale = Math.min(1, 1600 / Math.max(width, height), Math.sqrt(1_600_000 / (width * height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("当前浏览器无法处理图片。");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.78, 0.6]) {
      const image = canvas.toDataURL("image/jpeg", quality);
      if (image.length <= 1_500_000 && image.startsWith("data:image/jpeg;base64,")) return { name, image };
    }
    throw Error("压缩后图片仍过大，请裁剪后重试。");
  } finally { bitmap.close(); }
}

export function useChatFiles(scope: string, carry = false) {
  const [group, setGroup] = useState(empty);
  const [last, setLast] = useState(empty);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const generation = useRef(0);
  const busy = useRef(false);
  const current = useRef(scope);
  const active = current.current === scope ? group : empty;
  useEffect(() => {
    current.current = scope;
    const saved = recent.get(scope) ?? empty;
    setLast(saved);
    setGroup(carry ? saved : empty);
    setError("");
    setPending(false);
    busy.current = false;
    return () => { generation.current++; };
  }, [scope, carry]);
  function change(items: Item[]) {
    setError("");
    setGroup(items.length ? { items, key: requestId() } : empty);
  }
  async function add(files: () => Promise<File[]>) {
    if (busy.current) return;
    const id = generation.current;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const batch = await files();
      if (!batch.length) return;
      const docs = batch.filter(f => /\.(txt|md|markdown)$/i.test(f.name)).length;
      if (docs + active.items.filter(i => i.text).length > 1) throw Error("每条消息只允许 1 份 Markdown 或 TXT。");
      if (batch.length - docs + active.items.filter(i => i.image).length > 3) throw Error("每条消息最多添加 3 张图片。");
      const items = [...active.items];
      for (const file of batch) items.push(await prepare(file));
      if (generation.current === id) change(items);
    } catch (e) {
      if (generation.current === id) setError(e instanceof Error ? e.message : "读取附件失败。");
    } finally {
      if (generation.current === id) { busy.current = false; setPending(false); }
    }
  }
  function handlers(locked: boolean) {
    return {
      onDragOver(e: DragEvent) { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); },
      onDrop(e: DragEvent) {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files);
        if (!locked) void add(async () => files);
      },
      onPaste(e: ClipboardEvent) {
        if (!e.clipboardData.files.length) return;
        e.preventDefault();
        const files = Array.from(e.clipboardData.files);
        if (!locked) void add(async () => files);
      },
    };
  }
  const payload = active.items.length ? { images: active.items.flatMap(i => i.image ? [i.image] : []),
    document: active.items.find(i => i.text)?.text, consent: true } : undefined;
  function sent(destination = scope, keep = false) {
    remember(destination, active);
    if (scope === destination && active.items.length) setLast(active);
    if (!keep) change([]);
  }
  return { scope, active, last, pending, error, add, change, handlers, payload, sent, reuse: () => change(last.items) };
}

export function ChatFiles({ files, disabled, preview }: { files: ReturnType<typeof useChatFiles>; disabled: boolean;
  preview?: { url: string; versionId: string } }) {
  const input = useRef<HTMLInputElement>(null);
  const [help, setHelp] = useState(false);
  const [selected, select] = useState<Item>();
  const locked = disabled || files.pending;
  const items = files.active.items;
  async function capture() {
    if (!preview) return [];
    const query = new URLSearchParams({ versionId: preview.versionId, viewport: "desktop" });
    const result = await fetch(preview.url + "?" + query, { cache: "no-store" });
    const shot = await result.json();
    if (!result.ok || shot.versionId !== preview.versionId || !shot.image?.startsWith("data:image/png;base64,"))
      throw Error("当前草稿截图暂不可用，请刷新预览。");
    return [new File([await (await fetch(shot.image)).blob()], "草稿首屏.png", { type: "image/png" })];
  }
  return <section className="chat-files" aria-label="会话附件">
    <input hidden ref={input} type="file" multiple aria-label="选择图片或文档"
      accept="image/jpeg,image/png,image/webp,.md,.markdown,.txt" disabled={locked}
      onChange={e => { const batch = Array.from(e.target.files ?? []); e.target.value = ""; void files.add(async () => batch); }}/>
    <button type="button" disabled={locked} title={hint} onClick={() => input.current?.click()}>
      <svg height="15" width="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M20 11 11 20a6 6 0 0 1-8-9l9-9a4.2 4.2 0 1 1 6 6l-9 9a2.2 2.2 0 0 1-3-3l8-8"/></svg>
      {files.pending ? "处理中…" : "添加附件"}</button>
    <WebResearch key={files.scope} disabled={locked} attach={files.add}/>
    {preview && <button type="button" disabled={locked} onClick={() => void files.add(capture)}>附上草稿首屏</button>}
    {!items.length && !!files.last.items.length && <button type="button" disabled={locked} onClick={files.reuse}>引用上次附件</button>}
    <button type="button" aria-expanded={help} onClick={() => setHelp(!help)}>上传限制</button>
    {help && <small>{hint}。支持粘贴、拖入。图片压缩至长边 1600 像素以内，长截图请分段。仅发送所选附件。</small>}
    {!!items.length && <div className="file-strip">{items.map((i, n) =>
      <span key={n} title={i.name}><button type="button" aria-label={"查看 " + i.name} onClick={() => select(i)}>
        {i.image ? <img src={i.image} alt={i.name}/> : <b>文</b>}
        <em>{i.name}</em></button><button type="button" disabled={locked} aria-label={"移除 " + i.name}
          onClick={() => files.change(items.filter((_, index) => n !== index))}>×</button></span>)}</div>}
    {!!items.length && <small>提交会把所选图文发送给模型。请移除敏感信息，刷新后需重选。</small>}
    {selected && items.includes(selected) && <StudioDialog title={selected.name} close={() => select(undefined)}>
      {selected.image ? <img className="chat-file-view" alt={selected.name} src={selected.image}/> :
        <pre className="chat-file-view">{selected.text}</pre>}
    </StudioDialog>}
    {files.error && <small role="alert">{files.error}</small>}
  </section>;
}
