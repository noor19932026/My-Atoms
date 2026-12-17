import { decode } from "@jridgewell/sourcemap-codec";
import type { OutputFile } from "esbuild";
import { redactLog, type RuntimeFrame, type LogEntry } from "./preview-log";

// 行、列在映射内部均从 0 开始。仅保留项目源码坐标，不保留依赖、磁盘路径或源码正文。
type Segment = [number] | [number, number, number, number];
export type PreviewMap = { files: string[]; lines: Record<number, Segment[]> };

export function previewMap(outputs: OutputFile[] = []): PreviewMap | undefined {
  const file = outputs.find(f => f.path.endsWith(".js.map"));
  if (!file) return;
  try {
    const raw: { sources: string[]; mappings: string } = JSON.parse(file.text);
    const paths = raw.sources.map(s => s.replace(/^(?:atoms-web:|\.\.\/)/, ""));
    const files = paths.filter(p => /^src\/(?:[\w-]+\/)*[\w.-]+\.tsx?$/.test(p));
    const ids = paths.map(p => files.indexOf(p));
    const lines: PreviewMap["lines"] = {};
    decode(raw.mappings).forEach((row, line) => {
      const kept: Segment[] = [];
      for (const point of row) {
        if (point.length !== 1 && ids[point[1]] >= 0) {
          kept.push([point[0], ids[point[1]], point[2], point[3]]);
        } else if (kept.length && kept.at(-1)?.length !== 1) {
          // 标记区间终点，后续的 React 内部栈帧不能算到上一个应用函数上。
          kept.push([point[0]]);
        }
      }
      if (kept.length) lines[line] = kept;
    });
    return { files, lines };
  } catch { return; } // 诊断元数据不可用时保留可执行的产物。
}

// Injected before user code in editable draft previews only. Keep this function self-contained.
function livePicker() {
  if (parent === window) return;
  const tags = new Set(("main section article header footer nav aside div form label h1 h2 h3 h4 h5 h6 " +
    "p span button a input textarea select canvas img output ul ol li table tr td th svg dialog").split(" "));
  const hash = (s:string) => {
    let n=2166136261;
    for(let i=0;i<s.length;i++) n=Math.imul(n^s.charCodeAt(i),16777619);
    return "e"+(n>>>0).toString(16).padStart(8,"0");
  };
  const excluded='script,style,template,input[type=password],input[type=file],[data-private],[data-sensitive],[data-mask]';
  function describe(el:Element) {
    const r=el.getBoundingClientRect();
    const tag=tags.has(el.localName)?el.localName:"other";
    const keys=[el.localName,...Array.from(el.classList).slice(0,20).map(c=>"."+c)];
    if (el.id) keys.push("#"+el.id);
    return {tag,keys:keys.filter(k=>k.length<=120).map(hash),width:Math.round(r.width),height:Math.round(r.height),
      x:Math.round(r.x),y:Math.round(r.y),font:Math.round(parseFloat(getComputedStyle(el).fontSize)||0),
      dialog:el.matches("dialog,[role=dialog],[aria-modal=true]"),
      order:Array.from(el.parentElement?.children??[]).indexOf(el)+1};
  }
  let token="", chosen:Element[]=[];
  const trail:ReturnType<typeof describe>[]=[];
  let marked:HTMLElement|SVGElement|undefined;
  let prior:string[][]=[];
  function highlight(el?:Element) {
    if (el===marked) return;
    if (marked) for(const [key,value,priority] of prior) marked.style.setProperty(key,value,priority);
    marked=el instanceof HTMLElement || el instanceof SVGElement ? el : undefined;
    if (!marked) return;
    const style=marked.style;
    prior=["outline","outline-offset"].map(k=>[k,style.getPropertyValue(k),style.getPropertyPriority(k)]);
    style.setProperty("outline","3px solid #5364ff","important");
    style.setProperty("outline-offset","-3px","important");
  }
  function send(type:string, extra={}) { parent.postMessage({type:"atoms:live:"+type,token,...extra},"*"); }
  function clearSelection() { highlight(); chosen=[]; }
  function stop() { clearSelection(); token=""; }
  function lost() { clearSelection(); send("lost"); }
  window.addEventListener("message",e=>{
    const d=e.data;
    if (e.source!==parent || d?.type!=="atoms:live" || !/^[a-zA-Z0-9_-]{12,80}$/.test(d.token)) return;
    if (d.action==="start") { stop();token=d.token;send("ready"); }
    else if (token && token===d.token) {
      if (d.action==="end") stop();
      else if (d.action==="focus" && Number.isInteger(d.index)) highlight(chosen[d.index]);
      else if (d.action==="read" && Number.isInteger(d.index)) {
        const el=chosen[d.index];
        if (!el?.isConnected || !el.getClientRects().length || el.closest(excluded)) { lost(); return; }
        const nodes=chosen.slice(0,d.index+1);
        if (nodes.some((n,i)=>i && n.parentElement!==nodes[i-1])) { lost(); return; }
        send("read",{nodes:nodes.map(describe),trail,width:innerWidth,height:innerHeight});
      }
    }
  });
  const target=(e:Event)=>{
    const n=e.composedPath()[0];
    if (!(n instanceof Element) || n.closest(excluded) || n===document.body || n===document.documentElement) return;
    return n.closest("svg") ?? n;
  };
  window.addEventListener("keydown",e=>{
    if (token && e.key==="Escape") { e.stopImmediatePropagation();e.preventDefault();send("exit");stop(); }
  },true);
  for(const type of ["pointermove","pointerdown","pointerup","mousedown","mouseup","click","dblclick","submit","contextmenu","touchstart","touchend"]) {
    window.addEventListener(type,e=>{
      if (!e.isTrusted) return;
      if (!token && type!=="click") return;
      const el=target(e);
      if (!token) {
        if (type==="click" && el) {
          const button=el.closest("button,a,[role=button],[role=tab],summary");
          if (button && !button.closest(excluded)) { trail.push(describe(button));if(trail.length>4) trail.shift(); }
        }
        return;
      }
      e.stopImmediatePropagation();
      if (type==="pointermove") { if (!chosen.length) highlight(el); return; }
      if (type!=="touchstart" && type!=="touchend") e.preventDefault();
      if (type!=="click") return;
      if (!el) { lost(); return; }
      const path:Element[]=[];
      for(let p:Element|null=el;p && p!==document.body && p!==document.documentElement && path.length<16;p=p.parentElement)
        path.unshift(p);
      chosen=path;
      const outer=el.closest("button,a,label");
      const index=outer && path.includes(outer)?path.indexOf(outer):path.length-1;
      highlight(path[index]);
      send("selected",{nodes:path.map(describe),index});
    },{capture:true,passive:false});
  }
}

export const pickerScript = () => "(" + livePicker.toString() + ")();\n";

// 仅用于已授权的当前草稿。函数会原样内联到沙箱，不捕获服务端的闭包或数据。
function monitor(map: PreviewMap | null, offset: number, clean: typeof redactLog) {
  if (parent === window) return;
  // 仅响应作者预览的单次检查。只读取几何和枚举状态，不访问页面文本、属性值或表单内容。
  window.addEventListener("message", event => {
    const data = event.data;
    if (event.source !== parent || data?.type !== "atoms:inspect" || typeof data.id !== "string" ||
        !/^[a-z0-9-]{1,64}$/i.test(data.id)) return;
    const root = document.getElementById("root");
    if (!root || !innerWidth || !innerHeight) return;
    const interactive = 'button,input:not([type="password"]):not([type="file"]),textarea,select,a,canvas';
    const selector = interactive + ",svg,form,h1,h2,h3,img,table,output,p";
    const visible = Array.from(root.querySelectorAll(selector)).slice(0, 600).filter(el => {
      const rect = el.getBoundingClientRect();
      return rect.width && rect.height && getComputedStyle(el).visibility === "visible";
    });
    const types = visible.map(el => el.localName);
    let selected;
    if ([data.x, data.y].every(n => typeof n === "number" && n >= 0 && n < 1)) {
      const target = document.elementFromPoint(data.x * innerWidth, data.y * innerHeight);
      const el = target?.closest(interactive) ?? target?.closest(selector);
      if (el && visible.includes(el)) {
        const rect = el.getBoundingClientRect();
        selected = { tag: el.localName, order: visible.filter(n => n.localName === el.localName).indexOf(el) + 1,
          disabled: el.matches(":disabled"), width: Math.round(rect.width), height: Math.round(rect.height) };
      }
    }
    parent.postMessage({ type: "atoms:inspection", id: data.id, types, selected, width: innerWidth,
      height: innerHeight, overflow: document.documentElement.scrollWidth > innerWidth + 1,
      disabled: visible.filter(el => el.matches(":disabled")).length }, "*");
  });
  const scriptUrl = location.href.split("#")[0] + ":";
  function position(line: number, column: number, name?: string): RuntimeFrame | null {
    const y = line - offset - 1, x = column - 1;
    if (y < 0 || x < 0) return null;
    const row = map?.lines[y];
    if (map && row) {
      let left = 0, right = row.length;
      while (left < right) {
        const mid = (left + right) >>> 1;
        if (row[mid][0] <= x) left = mid + 1;
        else right = mid;
      }
      const segment = row[left - 1];
      if (segment?.length === 4) {
        return { file: map.files[segment[1]], line: segment[2] + 1, column: segment[3] + 1, name };
      }
    }
    return { file: "preview.js", line: y + 1, column, name };
  }
  function trace(error: unknown, event?: ErrorEvent) {
    const frames: RuntimeFrame[] = [];
    const stack = error instanceof Error || error instanceof DOMException ? error.stack : undefined;
    for (const row of (stack || "").slice(0, 12000).split("\n").slice(0, 30)) {
      const start = row.lastIndexOf(scriptUrl);
      if (start < 0) continue;
      const coords = /^(\d+):(\d+)\)?\s*$/.exec(row.slice(start + scriptUrl.length));
      if (!coords) continue;
      const name = row.slice(0, start).trim().replace(/^at\s+/, "").replace(/[\s(@]+$/, "");
      const frame = position(Number(coords[1]), Number(coords[2]), name);
      if (frame) frames.push(frame);
    }
    if (!frames.length && event?.lineno && event.colno) {
      const frame = position(event.lineno, event.colno);
      if (frame) frames.push(frame);
    }
    const source = frames.filter(f => f.file !== "preview.js");
    return (source.length ? source : frames).slice(0, 10);
  }
  // 不序列化对象、DOM 节点、表单或请求正文，也不访问对象的自定义 toString。
  function describe(value: unknown): string {
    if (value instanceof Error || value instanceof DOMException) return value.name + ": " + value.message;
    if (typeof value === "object" && value !== null) return Array.isArray(value) ? "[数组]" : "[对象]";
    return typeof value === "function" ? "[函数]" : String(value);
  }
  let second = 0, count = 0, errors = 0;
  function send(kind: LogEntry["kind"], level: LogEntry["level"], args: unknown[], event?: ErrorEvent) {
    try {
      const now = Math.floor(Date.now() / 1000);
      if (second !== now) { second = now; count = errors = 0; }
      if (kind === "console" ? ++count > 30 : ++errors > 10) return;
      const error = args.find(arg => arg instanceof Error || arg instanceof DOMException) ?? (kind === "console" ? new Error() : null);
      const message = clean(args.slice(0, 8).map(describe).join(" ")) || "（空消息）";
      parent.postMessage({ type: "atoms:log", kind, level, message, frames: trace(error, event) }, "*");
    } catch { /* 非标准异常对象不能影响原应用 */ }
  }
  window.addEventListener("error", e => send("runtime", "error", [e.error ?? e.message], e));
  window.addEventListener("unhandledrejection", e => send("rejection", "error", [e.reason]));
  window.addEventListener("atoms:uncaught", e => send("runtime", "error", [(e as CustomEvent).detail]));
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[level];
    console[level] = (...args: unknown[]) => {
      send("console", level, args);
      original.apply(console, args);
    };
  }
}

// 内联脚本的位置相对整页。计算时包含样式和引导脚本的实际行数，产物须另起一行。
export function previewMonitor(map: PreviewMap | undefined, before: string, after: string, picker = false) {
  const start = (picker ? pickerScript() : "") + "(" + monitor.toString() + ")(" + JSON.stringify(map ?? null).replaceAll("<", "\\u003c") + ",";
  const end = "," + redactLog.toString() + ");";
  const offset = (before + start + end + after).split(/\r\n?|\n/).length - 1;
  return start + offset + end;
}
