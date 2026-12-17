"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ancestors, atPoint, regionTargets, type NodeBox } from "../lib/visual-target";
import type { VisualContext } from "@/lib/agents/visual";
import type { VisualReport } from "@/lib/visual";
import StudioDialog from "./StudioDialog";
import { Icon } from "./StudioIcons";
import { CopyMessage } from "./MessageFooter";
import styles from "./VisualCheck.module.css";

type Box = { x: number; y: number; width: number; height: number };
type ElementBox = NodeBox & { sourceLine?: number };
type Shot = { versionId: string; captureId: string; width: number; height: number; image: string; elements: ElementBox[]; vision: boolean };
export type VisualAttachment = { scope: string; context: VisualContext };
type Advice = VisualReport & { visualContext?: VisualContext };
type Point = { x: number; y: number };
type Selection = Box | ElementBox;
const defaultPrompt = "检查视觉层级、间距、对齐和可读性。只给出有依据的发现和改进建议。";
const dimensions = (box: Pick<Box, "width" | "height">) => Math.round(box.width) + " × " + Math.round(box.height);
const labels = new Map(Object.entries({
  root: "页面", main: "主体", section: "内容区", article: "文章", header: "页头", footer: "页脚", nav: "导航",
  aside: "侧栏", div: "容器", form: "表单", label: "标签", h1: "主标题", h2: "二级标题", h3: "三级标题",
  p: "段落", span: "文字", button: "按钮", a: "链接", input: "输入框", textarea: "文本框", select: "下拉选项",
  canvas: "画布", img: "图片", output: "结果", ul: "列表", ol: "列表", li: "列表项", table: "表格", tr: "表格行",
  td: "单元格", th: "表头", svg: "图形", dialog: "弹窗",
}));

function describe(box?: Selection) {
  if (!box) return "整个首屏";
  return ("ref" in box ? labels.get(box.tag) ?? "元素" : "选区") + " · " + dimensions(box) + " px，左上角 (" +
    Math.round(box.x) + ", " + Math.round(box.y) + ")";
}

function SelectionArea({ shot, selection, select, disabled }: {
  shot: Shot; selection?: Selection; select: (target?: Selection) => void; disabled: boolean;
}) {
  const drag = useRef<{ id: number; start: Point } | null>(null);
  const [outline, setOutline] = useState<Box>();
  const [hint, setHint] = useState("");
  const active = outline ?? selection;
  const element=selection && "ref" in selection ? selection : undefined;
  const region=selection && !element ? regionTargets(shot.elements,selection) : undefined;
  const choices=element ? ancestors(shot.elements,element) : region?.choices ?? [];
  const suggested=region?.exact ?? region?.common;
  function point(event: PointerEvent) {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(shot.width, Math.round((event.clientX - rect.left) * shot.width / rect.width))),
      y: Math.max(0, Math.min(shot.height, Math.round((event.clientY - rect.top) * shot.height / rect.height))),
    };
  }
  function hit({ x, y }: Point) {
    const hits=atPoint(shot.elements,x,y);
    const first=hits[0];
    if (!first || first.tag==="root") return;
    // A label or icon inside a button should select its interactive parent by default.
    return ancestors(shot.elements,first).findLast(e=>["button","a","label"].includes(e.tag)) ?? first;
  }
  function rectangle(start: Point, end: Point) {
    return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
      width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y) };
  }
  function clear() {
    drag.current = null;
    setOutline(undefined);
  }
  return <>
    <div className={styles.board}>
      <div className={styles.area} style={{ width: "min(100%, " + 54 * shot.width / shot.height + "dvh)" }}
        onPointerDown={event => {
          if (disabled || !event.isPrimary || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, start: point(event) };
          setHint("");
        }}
        onPointerMove={event => {
          if (disabled) return;
          if (drag.current?.id === event.pointerId) setOutline(rectangle(drag.current.start, point(event)));
          else if (!drag.current && event.pointerType === "mouse" && !selection) setOutline(hit(point(event)));
        }}
        onPointerLeave={() => { if (!drag.current) setOutline(undefined); }}
        onLostPointerCapture={clear} onPointerCancel={clear}
        onPointerUp={event => {
          if (disabled || drag.current?.id !== event.pointerId) return;
          const end = point(event);
          const box = rectangle(drag.current.start, end);
          const target = box.width >= 4 && box.height >= 4 ? box : hit(end) ??
            {x:Math.max(0,end.x-20),y:Math.max(0,end.y-20),width:Math.min(40,shot.width-Math.max(0,end.x-20)),height:Math.min(40,shot.height-Math.max(0,end.y-20))};
          clear();
          select(target);
        }}>
        <img src={shot.image} draggable={false} alt="草稿首屏截图"/>
        {active && <i style={{ left: active.x / shot.width * 100 + "%", top: active.y / shot.height * 100 + "%",
          width: active.width / shot.width * 100 + "%", height: active.height / shot.height * 100 + "%" }}/>}
      </div>
    </div>
    <div className={styles.choices}>
      <select aria-label="选择首屏元素" disabled={disabled}
        value={selection && "ref" in selection ? selection.ref : ""}
        onChange={e => { setHint(""); select(shot.elements.find(el => el.ref === e.target.value)); }}>
        <option value="">{selection && !("ref" in selection) ? "已框选区域" : "整个首屏"}</option>
        {shot.elements.map(el => <option key={el.ref} value={el.ref}>{describe(el)}</option>)}
      </select>
      <button className="plain-btn" disabled={disabled || !selection}
        onClick={() => { setHint(""); select(); }}>清除选区</button>
    </div>
    {selection && <div className={styles.path}>
      <small>{element?"元素层级":"截图区域 · 包含 "+(region?.group.length??0)+" 个对象"}</small>
      {suggested && <button type="button" disabled={disabled} onClick={()=>select(suggested)}>
        {region?.exact?"选中匹配元素":"选择共同容器"}</button>}
      {choices.map((e,i)=><button type="button" key={e.ref} disabled={disabled} aria-pressed={element?.ref===e.ref}
        title={describe(e)} onClick={()=>select(e)}>{labels.get(e.tag)??e.tag} {element?"":i+1}
        {e.sourceLine?" · L"+e.sourceLine:""}</button>)}
    </div>}
    <small role="status">{hint || (!shot.elements.length && !selection ? "当前只有截图，可拖动框选需要调整的位置。" : "") || (selection ? describe(selection) : "点选一个元素，或按住拖动框选区域。")}</small>
  </>;
}

async function responseBody(response: Response) {
  const result = await response.json().catch(() => null);
  if (response.status === 409) throw new Error("截图已过期或草稿已变化。请重新截图，或同步工作台后再试。");
  if (!response.ok || !result) throw new Error(typeof result?.error === "string" ? result.error : "未能读取检查结果，请重试。");
  return result;
}

export default function VisualCheck({ pickLive, projectUrl, versionId, version, original, disabled, close, insert, modify }: {
  projectUrl: string; versionId: string; version: number; original: string; disabled?: string;
  pickLive?: (extra: string) => void;
  modify?: (text:string, attachment:VisualAttachment)=>void;
  close: () => void; insert: (text: string, attachment: VisualAttachment) => void;
}) {
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [shot, setShot] = useState<Shot>();
  const [selection, setSelection] = useState<Selection>();
  const [reload, setReload] = useState(0);
  const [image, setImage] = useState("");
  const [layoutOnly, setLayoutOnly] = useState(false);
  const [reading, setReading] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [result, setResult] = useState<Advice>();
  const [adoptAll, setAdoptAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const request = useRef<AbortController | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const url = projectUrl + "/visual";
  const question = [original, prompt].filter(text => text.trim()).join("\n") || defaultPrompt;
  const scope = "草稿 V" + version + " " + (viewport === "desktop" ? "桌面" : "手机") + "首屏 " +
    (shot ? dimensions(shot) : "") + " px · " + describe(selection);
  const reference = result?.visualContext;
  const canAttach = reference && reference.versionId === versionId && reference.viewport === viewport &&
    typeof reference.ref === "string" && /^vis_[a-f0-9]{32}$/.test(reference.ref);
  const hasSuggestions = !!result?.suggestions?.length;
  const waiting = busy || reading;
  const capturing = !shot && !error;

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ versionId, viewport });
    setShot(undefined);
    setError("");
    setExpired(false);
    setSelection(undefined);
    setResult(undefined);
    void fetch(url + "?" + query, { cache: "no-store", signal: controller.signal })
      .then(responseBody).then((data: Shot) => {
        if (data.versionId !== versionId || !data.captureId || !(data.width > 0 && data.height > 0) ||
            !Array.isArray(data.elements) || !data.image?.startsWith("data:image/png;base64,")) {
          throw new Error("截图与当前草稿不一致，请重新获取。");
        }
        if (!controller.signal.aborted) {
          if (!data.vision) setImage("");
          setShot(data);
        }
      }).catch(reason => { if (!controller.signal.aborted) setError(reason.message || "读取草稿首屏失败。"); });
    return () => { controller.abort(); request.current?.abort(); };
  }, [url, versionId, viewport, reload]);

  function attach(upload?: File) {
    if (!upload) return;
    setError("");
    setResult(undefined);
    setImage("");
    if (!["image/png", "image/jpeg"].includes(upload.type) || !upload.size || upload.size > 2 * 1024 * 1024) {
      setError("请选择一张不超过 2 MiB 的 PNG 或 JPEG 图片。");
      return;
    }
    const reader = new FileReader();
    setReading(true);
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        if (img.naturalWidth * img.naturalHeight > 12_000_000) setError("请使用不超过 1200 万像素的截图。");
        else setImage(img.src);
        setReading(false);
      };
      img.onerror = () => { setError("图片无法打开，请更换截图。"); setReading(false); };
      img.src = String(reader.result);
    };
    reader.onerror = () => { setError("读取图片失败，请重试。"); setReading(false); };
    reader.readAsDataURL(upload);
  }

  async function analyze(direct=false) {
    if (!shot || expired || waiting || request.current || question.length > 4000) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setAdoptAll(false);
    setResult(undefined);
    setError("");
    try {
      const target = selection && ("ref" in selection ? { ref: selection.ref } : { region: selection });
      const response = await fetch(url, { method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId, captureId: shot.captureId, viewport, ...target,
          ...(shot.vision && (layoutOnly ? {layoutOnly:true} : { imageConsent: true })), ...(image && shot.vision && { image }), prompt: question }),
      });
      if (response.status === 409) setExpired(true);
      const data = await responseBody(response);
      if (!["vision", "layout"].includes(data.source) || typeof data.text !== "string" || !data.text.trim()) {
        throw new Error("没有获得可用的分析，请稍后重试。");
      }
      if (!controller.signal.aborted) {
        setResult(data);
        if (direct && modify && !disabled && data.visualContext?.versionId===versionId)
          modify(question,{scope,context:{...data.visualContext,adoption:"reference"}});
      }
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "分析失败，请重试。");
    } finally {
      request.current = null;
      setBusy(false);
    }
  }

  return <StudioDialog title={"视觉检查 · 草稿 V" + version} close={close}>
    <div className={styles.panel}>
      <div className={styles.canvas}>
        <div className={styles.choices}>
          <div className="tabs">
            {(["desktop", "mobile"] as const).map(device =>
              <button key={device} className="tab" disabled={waiting || capturing} aria-pressed={viewport === device}
                onClick={() => setViewport(device)}><Icon name={device === "desktop" ? "desktop" : "phone"} size={15}/>
                {device === "desktop" ? "桌面" : "手机"}</button>)}
          </div>
          <button className="plain-btn" disabled={waiting || capturing} onClick={() => setReload(n => n + 1)}>
            <Icon name="refresh" size={15}/>重新截图</button>
        </div>
        {pickLive && <button className="plain-btn" disabled={waiting} onClick={() => pickLive(prompt)}>
          <Icon name="select" size={15}/>在当前预览中点选弹窗或页面元素</button>}
        <small>这里是隔离环境中的草稿首屏，截图 5 分钟内有效。临时操作和业务记录不会带入。</small>
        {shot ? <SelectionArea key={viewport + reload} shot={shot} selection={selection} disabled={waiting || expired}
          select={target => { setSelection(target); setResult(undefined); setError(""); }}/> :
          !error && <div className={styles.loading} role="status"><i className="spinner"/>正在获取首屏…</div>}
      </div>
      <div className={styles.controls}>
        <strong>检查布局与视觉效果</strong>
        {original && <details><summary>已带入项目对话中的文字</summary><p>{original}</p></details>}
        <textarea aria-label="视觉检查要求" value={prompt} disabled={waiting}
          placeholder="例如，标题太拥挤，希望更有层次。留空可检查整体布局。"
          onChange={e => { setPrompt(e.target.value); setResult(undefined); }}/>
        {question.length > 4000 && <small role="alert">原文和补充要求合计超过 4000 字，请精简后再分析。</small>}
        {shot?.vision && <label>
          <input type="checkbox" checked={layoutOnly} disabled={waiting || !!image}
            onChange={e=>{setLayoutOnly(e.target.checked);setResult(undefined);}}/> 仅使用页面结构与测量，不发送图片
        </label>}
        {shot?.vision && !layoutOnly && <>
          <input hidden ref={file} type="file" aria-label="添加参考截图" accept="image/png,image/jpeg" disabled={waiting}
            onChange={e => { attach(e.target.files?.[0]); e.target.value = ""; }}/>
          <div className={styles.choices}>
            {image && <img src={image} alt="参考截图，仅保存在本页"/>}
            <button className="btn btn-sm" disabled={waiting} onClick={() => file.current?.click()}>
              <Icon name="plus" size={14}/>{image ? "更换截图" : "上传参考截图"}</button>
            {image ? <button className="plain-btn" disabled={waiting} onClick={() => {
              setImage(""); setResult(undefined); setError("");
            }}>移除</button> : <small>PNG / JPEG，≤ 2 MiB</small>}
          </div>
          <small>分析或修改时会向视觉模型发送首屏、选区特写、参考图和文字。截图包含敏感信息时请勿发送。</small>
        </>}
        {shot && !shot.vision && <small>未配置视觉模型。可点选或框选首屏检查位置与尺寸，暂不支持上传参考图或判断配色风格。</small>}
        {(expired || error) && <p role="alert">{expired ? "截图已过期或草稿已变化，请重新截图。" : error}</p>}
        <button className="btn btn-primary" disabled={!shot || expired || waiting || question.length > 4000} onClick={() => void analyze()}>
          {busy ? <><i className="spinner"/>正在分析…</> : "分析"}</button>
        {modify && <button className="btn" disabled={!!disabled || !shot || expired || waiting || ![original,prompt].some(s=>s.trim()) || question.length>4000}
          onClick={()=>{
            if (canAttach) modify(question,{scope,context:{...reference,adoption:adoptAll?"all":"reference"}});
            else void analyze(true);
          }}>直接修改</button>}
        {modify && <small>“分析”只查看建议。“直接修改”按你的文字提交，生成的候选仍需确认。</small>}
        {result && <div className={styles.advice} role="status">
          <div className={styles.choices}>
            <strong>{result.source === "vision" ? "视觉建议" : "布局检查"}{result.model && " · " + result.model}</strong>
            <CopyMessage text={result.text} label="复制检查结果"/>
            <button className="btn" disabled={!!disabled || !canAttach} onClick={() => {
              if (!canAttach) return;
              insert(prompt, { scope, context: { ref: reference.ref, versionId, viewport,
                adoption: adoptAll && hasSuggestions ? "all" : "reference" } });
            }}>用于修改</button>
          </div>
          <p tabIndex={0} aria-label="检查详情">{result.observations?.length ? <>
            <b>观察</b>{"\n"}{result.observations.join("\n")}
            {hasSuggestions && <>{"\n\n"}<b>建议</b>{"\n"}{result.suggestions.join("\n")}</>}
          </> : result.text}</p>
          {hasSuggestions && canAttach && !disabled && <label>
            <input type="checkbox" checked={adoptAll} onChange={e => setAdoptAll(e.target.checked)}/> 采纳全部建议
          </label>}
          <small>{disabled || (!canAttach ? "本次结果无法关联当前草稿。请重新分析，或复制结果。" :
            "默认只引用检查结果。你的要求优先，回到对话点击发送后才开始处理。")}</small>
        </div>}
      </div>
    </div>
  </StudioDialog>;
}
