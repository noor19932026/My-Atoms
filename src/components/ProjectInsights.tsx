"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { readInspection, type Snapshot } from "@/lib/insights/preview";
import type { Insights } from "@/lib/insights/report";
import { Icon } from "./StudioIcons";
import "./project-insights.css";

const types = new Map(Object.entries({
  button: "按钮", text: "文本框", textarea: "多行文本", select: "下拉选择", checkbox: "复选框",
  radio: "单选框", number: "数字", date: "日期", boolean: "开关", range: "滑块", a: "链接",
  output: "输出", canvas: "画布", p: "段落", h1: "主标题", h2: "二级标题", h3: "三级标题",
}));

export type InsightOptions = {
  url: string; version: string; number: number; enabled: boolean; blocked: boolean;
  remaining: number; insert: (text: string) => void; locate: (file: string, line: number) => void;
};

export default function ProjectInsights({ options, frame, ready }: {
  options: InsightOptions; frame: RefObject<HTMLIFrameElement | null>; ready: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [info, setInfo] = useState<Insights>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState({ query: "" });
  const [section, setSection] = useState("结构");
  const [index, setIndex] = useState(0);
  const ticket = useRef("");
  const timer = useRef(0);
  const { url, version, number, enabled } = options;

  useEffect(() => {
    if (!open) return;
    let ignore = false;
    setError("");
    setInfo(undefined);
    void fetch(url + "/insights", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version, query: search.query }),
    }).then(async response => {
      if (!response.ok) throw new Error(String(response.status));
      const result: Insights = await response.json();
      if (result.version !== version) throw new Error("409");
      if (!ignore) setInfo(result);
    }).catch(reason => {
      if (!ignore) setError(reason.message === "409" ? "草稿已更新，请刷新工作台。" : "无法读取项目资料，请稍后重试。");
    });
    return () => { ignore = true; };
  }, [open, url, version, search]);

  useEffect(() => {
    function receive(e: MessageEvent) {
      if (!ticket.current || e.origin !== "null" || !frame.current || e.source !== frame.current.contentWindow) return;
      const result = readInspection(e.data, ticket.current);
      if (!result) return;
      ticket.current = "";
      window.clearTimeout(timer.current);
      setSnapshot(result);
      setNotice(picking && !result.selected ? "此处没有可定位的组件，请重新选取。" : "");
      setPicking(false);
    }
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      window.clearTimeout(timer.current);
      ticket.current = "";
    };
  }, [frame, picking]);

  function inspect(x?: number, y?: number) {
    if (!ready || !enabled) return;
    const id = crypto.getRandomValues(new Uint32Array(3)).join("-");
    ticket.current = id;
    setSnapshot(undefined);
    setNotice("正在读取预览结构…");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      ticket.current = "";
      setPicking(false);
      setNotice("未收到预览结构，请重载预览后再试。");
    }, 1600);
    frame.current?.contentWindow?.postMessage({ type: "atoms:inspect", id, x, y }, "*");
  }
  function close() {
    ticket.current = "";
    window.clearTimeout(timer.current);
    setOpen(false);
    setPicking(false);
  }
  function actions(target: string) {
    const reference = "当前草稿 V" + number + " 的" + target;
    const ask = "请解释" + reference + "的作用、触发条件和关联逻辑。";
    const edit = "请修改" + reference + "，具体要求是";
    function insert(text: string) {
      close();
      options.insert(text);
    }
    return <div className="pi-actions">
      <button disabled={!info || options.blocked || ask.length > options.remaining} onClick={() => insert(ask)}>提问</button>
      <button disabled={!info || options.blocked || edit.length > options.remaining} onClick={() => insert(edit)}>修改</button>
    </div>;
  }
  const current = info?.modules[index] ?? info?.modules[0];
  const picked = snapshot?.selected;
  const related = picked && info?.modules.flatMap(group => group.components).filter(item =>
    picked.tag === "input" ? /^(text|number|checkbox|radio|date|search|email|tel|range|url)$/.test(item.type) : item.type === picked.tag);
  const match = picked && related?.length === picked.total && related?.[picked.order - 1];
  const clue = match ? "，按结构推测为「" + match.label + "」" + (match.binding ? "，关联 " + match.binding : "") : "";
  const findings = [...(info?.findings ?? [])];
  if (snapshot?.overflow) findings.unshift({ title: "预览存在横向溢出", evidence: snapshot.viewport + " 像素",
    action: "核对容器最小宽度和窄屏排列，确认主要操作可见。" });
  if (snapshot?.disabled) findings.push({ title: "存在禁用的控件", evidence: snapshot.disabled + " 个控件当前不可操作",
    action: "检查操作前提是否清晰，并验证条件满足后能否启用。" });

  return <>
    <button className="pi-toggle" aria-label="项目洞察" title="项目洞察" aria-expanded={open}
      onClick={() => {
        if (open) return close();
        setOpen(true);
        inspect();
      }}><Icon name="layers" size={15}/><span>洞察</span></button>
    {open && picking && <div className="pi-shield" onClick={event => {
      const box = frame.current?.getBoundingClientRect();
      if (!box || !event.isTrusted || event.target !== event.currentTarget) return;
      const x = (event.clientX - box.left) / box.width, y = (event.clientY - box.top) / box.height;
      if (x >= 0 && x < 1 && y >= 0 && y < 1) inspect(x, y);
    }}><button onClick={() => setPicking(false)}>点选预览中的组件 · 取消</button></div>}
    {open && !picking && <aside className="pi-panel" aria-label="项目洞察面板">
      <header><strong>项目洞察 · V{number}</strong><button onClick={close}>关闭</button></header>
      <section className="pi-preview">
        <div className="pi-row"><b>当前预览</b><button disabled={!enabled || !ready} onClick={() => inspect()}>刷新感知</button>
          <button disabled={!enabled || !ready} onClick={() => setPicking(true)}>选取组件</button></div>
        <p role="status">{!enabled ? "预览诊断已关闭，仅展示项目资料。" : !ready ? "等待预览就绪" : notice ||
          (snapshot && snapshot.viewport + " px · " + (snapshot.groups.join(" / ") || "未识别到常用控件"))}</p>
        {snapshot?.selected && <div className="pi-row">
          <b>{snapshot.selected.label} · {snapshot.selected.size} px{snapshot.selected.disabled && " · 已禁用"}{clue}</b>
          {actions("预览中按页面顺序的" + snapshot.selected.label + "（视口 " + snapshot.viewport + "，尺寸 " + snapshot.selected.size + " 像素" + clue + "）")}
        </div>}
      </section>
      <nav>{["结构", "交互路径", "知识检索", "一致性"].map(key => <button key={key} aria-pressed={section === key}
        onClick={() => setSection(key)}>{key}{key === "一致性" && findings.length ? " · " + findings.length : ""}</button>)}</nav>
      {section === "知识检索" && <form onSubmit={e => { e.preventDefault(); setSearch({ query: term.trim() }); }}>
        <input maxLength={80} aria-label="检索项目知识" placeholder="搜索需求、变更、问答或控件" value={term}
          onChange={e => setTerm(e.target.value)}/><button>检索</button></form>}
      {error ? <p role="alert">{error} <button onClick={() => setSearch({ ...search })}>重试</button></p>
        : !info ? <p>读取当前草稿…</p> : <>
        {section === "结构" && <>
          <h3>项目流程图</h3><div className="pi-root">{info.title}</div>
          <div className="pi-branches">{info.modules.map((module, i) =>
            <button key={module.name} aria-pressed={module === current} onClick={() => setIndex(i)}>{module.name} · {module.components.length}</button>)}</div>
          {current ? <><h3>{current.name} · 模块流程图</h3>
            <p>按当前草稿展示控件与绑定关系，点击模块可切换。</p>
            {current.components.map((item, i) => <div className="pi-node" key={i}>
              <div><b>{item.label}</b> <small>{types.get(item.type) ?? item.type}</small>
                {item.binding && <div>→ {item.binding}{item.initial && " · 初始 " + item.initial}</div>}</div>
              {actions("「" + current.name + "」模块中的「" + item.label + "」" + (item.binding ? "（关联 " + item.binding + "）" : ""))}
            </div>)}
            {!current.components.length && <p>该模块没有可识别的控件。</p>}</> : <p>当前草稿暂未识别到模块，可在预览中点选组件。</p>}
        </>}
        {section === "交互路径" && <>
          <h3>操作与状态变化</h3>
          <p>按当前版本源码追踪，最多展示 60 条入口。各分支是可能结果，不保证每次都会执行或保存成功。</p>
          {info.paths.map((flow, i) => <article key={i}>
            <button className="pi-source" title="查看事件所在源码" onClick={() => {
              const [file, line] = flow.source.split(":");
              options.locate(file, Number(line));
            }}>{flow.source} ↗</button>
            <div className="pi-flow"><b>{flow.trigger}</b> → {flow.event} → {flow.handler}</div>
            {flow.effects.map((effect, index) => <div className="pi-effect" key={index}>
              {effect.branch && <small>分支 · </small>}{[...effect.via, effect.target].join(" → ")}{" "}
              <button className="pi-source" title="查看写入所在源码"
                onClick={() => options.locate(flow.source.split(":")[0], effect.line)}>第 {effect.line} 行 ↗</button>
            </div>)}
            {!flow.effects.length && <p>未能静态确认后续写入，请在预览中复测。</p>}
            {actions("「" + flow.trigger + "」的" + flow.event + "逻辑（" + flow.source + "，" + flow.handler + "）")}
          </article>)}
          {!info.paths.length && <p>未识别到可直接追踪的事件，画布内部或动态注册的操作需另行核对。</p>}
        </>}
        {section === "知识检索" && <>
          {info.results.map((row, i) => <article key={i}><small>{row.source}</small><div>{row.text}</div></article>)}
          {!info.results.length && <p>没有匹配的项目记录。</p>}
          {info.truncated && <p>仅显示前 10 条，请使用更具体的关键词。</p>}
        </>}
        {section === "一致性" && <>
          <p>基于当前草稿、保留要求与预览快照，以下提示需人工核对。</p>
          {findings.map((item, i) => <article key={i}><b>{item.title}</b><div>{item.evidence}</div><p>{item.action}</p>
            {actions("「" + item.title + "」涉及的部分（" + item.evidence + "）")}</article>)}
          {!findings.length && <p>有限检查未发现明确冲突。尚未验证完整业务流程。</p>}
        </>}
      </>}
      <footer>{options.blocked ? "当前无法带入对话，请检查模型或待处理任务。" : options.remaining < 180 ? "输入框剩余 " + options.remaining + " 字。" : "仅填入对话框，编辑后手动发送。"}</footer>
    </aside>}
  </>;
}
