"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { RuntimeFrame } from "@/lib/preview-log";
import { Icon } from "./StudioIcons";
import styles from "./RuntimeLogPanel.module.css";

/** 只读代码视图：目录树 + 内容，让"生成的是真代码"这件事可见 */
export default function CodePane({ files, location }: { files: Record<string, string>; location?: RuntimeFrame }) {
  const paths = useMemo(() => Object.keys(files).sort(), [files]);
  const [active, setActive] = useState<string>(() => location && paths.includes(location.file)
    ? location.file : paths.find((p) => p === "src/App.tsx") ?? paths[0] ?? "");
  const highlighted = useRef<HTMLDivElement>(null);

  const [query, setQuery] = useState("");
  const selected = paths.includes(active) ? active : paths[0] || "";
  const current = files[selected] ?? "";
  const groups = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const p of paths) {
      if (!p.toLowerCase().includes(query.trim().toLowerCase())) continue;
      const dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "/";
      const list = map.get(dir) ?? [];
      list.push(p);
      map.set(dir, list);
    }
    return Array.from(map.entries());
  }, [paths, query]);

  const lines = current.split(/\r?\n/);
  const target = location?.file === selected && location.line > 0 && location.line <= lines.length ? location : undefined;
  useEffect(() => {
    if (!target) return;
    highlighted.current?.focus({ preventScroll: true });
    highlighted.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [target?.file, target?.line, target?.column]);

  return <>
    <div className={"code-heading " + styles.codeTitle}>
      <Icon name="code" size={15}/>
      <span title={selected}>{selected || "源代码"}</span>
      {target && ":" + target.line + ":" + target.column} · 只读
    </div>
    <div className="code-split">
      <div className="tree">
        <label className="find"><Icon name="search" size={15}/><input type="search" aria-label="搜索文件" placeholder="搜索文件" value={query} onChange={e => setQuery(e.target.value)}/></label>
        {!groups.length && <p className="muted">没有匹配的文件</p>}
        {groups.map(([dir, list]) => (
          <div key={dir}>
            <div className="tree-dir mono">{dir}</div>
            {list.map((p) => (
              <button
                key={p}
                className={"tree-item" + (p === selected ? " active" : "")}
                onClick={() => setActive(p)}
                title={p}
              >
                <span style={{ opacity: 0.5 }}>·</span>
                {p.slice(p.lastIndexOf("/") + 1)}
              </button>
            ))}
          </div>
        ))}
      </div>

      <div className="code-view">
        {current ? (
          <pre>
            {lines.map((line, i) => (
              <div key={i} style={{ display: "flex" }} data-line={i + 1}
                {...(target?.line === i + 1 && {
                  ref: highlighted, className: styles.target, tabIndex: -1, "aria-current": "location" as const,
                })}>
                <span
                  style={{
                    width: 34,
                    flex: "0 0 34px",
                    textAlign: "right",
                    paddingRight: 12,
                    color: target?.line === i + 1 ? "var(--amber)" : "#939bae",
                    userSelect: "none",
                  }}
                >
                  {i + 1}
                </span>
                <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{line || " "}</span>
              </div>
            ))}
          </pre>
        ) : (
          <div style={{ padding: 20, color: "var(--muted-2)", fontSize: 12.5 }}>
            选择左侧文件查看内容
          </div>
        )}
      </div>
    </div>
  </>;
}
