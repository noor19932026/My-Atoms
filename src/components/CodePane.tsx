"use client";

import { useMemo, useState } from "react";

/** 只读代码视图：目录树 + 内容，让"生成的是真代码"这件事可见 */
export default function CodePane({ files }: { files: Record<string, string> }) {
  const paths = useMemo(() => Object.keys(files).sort(), [files]);
  const [active, setActive] = useState<string>(() => paths.find((p) => p === "src/App.tsx") ?? paths[0] ?? "");

  const current = files[active] ?? "";
  const groups = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const p of paths) {
      const dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "/";
      const list = map.get(dir) ?? [];
      list.push(p);
      map.set(dir, list);
    }
    return Array.from(map.entries());
  }, [paths]);

  const lines = current.split("\n");

  return (
    <div className="code-split">
      <div className="tree">
        {groups.map(([dir, list]) => (
          <div key={dir}>
            <div className="tree-dir mono">{dir}</div>
            {list.map((p) => (
              <button
                key={p}
                className={"tree-item" + (p === active ? " active" : "")}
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
              <div key={i} style={{ display: "flex" }}>
                <span
                  style={{
                    width: 34,
                    flex: "0 0 34px",
                    textAlign: "right",
                    paddingRight: 12,
                    color: "#3b3b4a",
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
  );
}
