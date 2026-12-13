import type { Collection, Spec } from "./types";
import { DB_TS, MAIN_TSX, STYLES_CSS } from "./platform";

// ─────────────────────────────────────────────────────────────
// Engineer 阶段：把 Spec 渲染成真实的多文件 React 项目
// 注意：这里刻意"确定性生成"，而不是让模型自由发挥 ——
// 每次生成后仍需通过实际编译，再提交为可预览版本。
// ─────────────────────────────────────────────────────────────

const pascal = (s: string) =>
  s
    .split(/[_-]/)
    .filter(Boolean)
    .map((x) => x[0].toUpperCase() + x.slice(1))
    .join("");

const q = (s: string) => JSON.stringify(s);

const fieldLiteral = (c: Collection) =>
  c.fields
    .map((f) => {
      const parts = [`name: ${q(f.name)}`, `label: ${q(f.label)}`, `type: ${q(f.type)}`];
      if (f.required) parts.push("required: true");
      if (f.options?.length) parts.push(`options: ${JSON.stringify(f.options)}`);
      return `  { ${parts.join(", ")} },`;
    })
    .join("\n");

function cell(fieldType: string, name: string): string {
  const v = `row.data.${name}`;
  switch (fieldType) {
    case "boolean":
      return `<td><span className={${v} ? "badge" : "badge badge-gray"}>{${v} ? "是" : "否"}</span></td>`;
    case "select":
      return `<td><span className="badge badge-gray">{${v} ?? "—"}</span></td>`;
    default:
      return `<td className="td-muted">{${v} ?? "—"}</td>`;
  }
}

export function generateApp(spec: Spec): Record<string, string> {
  const files: Record<string, string> = {};
  const cols = spec.collections;
  const names = new Set<string>(["Dashboard"]);
  for (const col of cols) {
    const key = pascal(col.name);
    if (!/^[a-z][a-z0-9_]*$/.test(col.name) || names.has(key) ||
        col.fields.some(f => !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(f.name))) {
      throw new Error("无效的集合或字段标识");
    }
    names.add(key);
  }

  // ── 平台固定文件 ──
  files["src/main.tsx"] = MAIN_TSX;
  files["src/db.ts"] = DB_TS;
  files["src/styles.css"] = STYLES_CSS;

  // ── 共享组件 ──
  files["src/components/StatCard.tsx"] = `import React from "react";

export default function StatCard(props: {
  label: string;
  value: number | string;
  hint?: string;
}) {
  return (
    <div className="card">
      <div className="stat-label">{props.label}</div>
      <div className="stat-value">{props.value}</div>
      {props.hint ? <div className="stat-delta">{props.hint}</div> : null}
    </div>
  );
}
`;

  files["src/components/FormField.tsx"] = `import React from "react";

export interface FieldDef {
  name: string;
  label: string;
  type: string;
  required?: boolean;
  options?: string[];
}

export default function FormField(props: {
  field: FieldDef;
  value: any;
  onChange: (v: any) => void;
}) {
  const field = props.field;
  const placeholder = "请输入" + field.label;

  if (field.type === "textarea") {
    return (
      <div className="form-row">
        <label className="form-label" htmlFor={field.name}>{field.label}</label>
        <textarea
          id={field.name} required={field.required}
          className="textarea"
          value={props.value ?? ""}
          placeholder={placeholder}
          onChange={(e) => props.onChange(e.target.value)}
        />
      </div>
    );
  }

  if (field.type === "select") {
    return (
      <div className="form-row">
        <label className="form-label" htmlFor={field.name}>{field.label}</label>
        <select
          id={field.name} required={field.required}
          className="select"
          value={props.value ?? ""}
          onChange={(e) => props.onChange(e.target.value)}
        >
          <option value="">请选择</option>
          {(field.options || []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (field.type === "boolean") {
    return (
      <div className="form-row">
        <label className="form-label" htmlFor={field.name}>{field.label}</label>
        <select
          id={field.name} required={field.required}
          className="select"
          value={props.value ? "1" : "0"}
          onChange={(e) => props.onChange(e.target.value === "1")}
        >
          <option value="0">否</option>
          <option value="1">是</option>
        </select>
      </div>
    );
  }

  return (
    <div className="form-row">
      <label className="form-label" htmlFor={field.name}>{field.label}</label>
      <input
        id={field.name} required={field.required}
        className="input"
        step={field.type === "number" ? "any" : undefined}
        type={field.type === "number" ? "number" : field.type === "date" ? "date" : "text"}
        value={props.value ?? ""}
        placeholder={placeholder}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </div>
  );
}
`;

  files["src/hooks/useCollection.ts"] = `import { useCallback, useEffect, useState } from "react";
import { db } from "../db";

export function useCollection<T = any>(name: string) {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setError(null);
      const rows = await db.list<T>(name);
      setItems(rows);
    } catch (e: any) {
      setError(e.message || "加载失败");
    } finally {
      setLoading(false);
    }
  }, [name]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const create = async (data: unknown) => {
    await db.create(name, data);
    await reload();
  };

  const update = async (id: string, data: unknown) => {
    await db.update(name, id, data);
    await reload();
  };

  const remove = async (id: string) => {
    await db.remove(name, id);
    await reload();
  };

  return { items, loading, error, reload, create, update, remove };
}
`;

  // ── 外壳：导航 + 路由 ──
  const navItems = [
    `  { id: "dashboard", label: "总览", icon: "◫" },`,
    ...cols.map((c) => `  { id: ${q(c.name)}, label: ${q(c.label)}, icon: "▤" },`),
  ].join("\n");

  const pageImports = cols
    .map((c) => `import ${pascal(c.name)}Page from "./pages/${pascal(c.name)}Page";`)
    .join("\n");

  const pageRender = cols
    .map(
      (c) =>
        `        {route === ${q(c.name)} ? <${pascal(c.name)}Page startOpen={startOpen} /> : null}`,
    )
    .join("\n");

  files["src/App.tsx"] = `import React, { useState } from "react";
import Dashboard from "./pages/Dashboard";
${pageImports}

const NAV = [
${navItems}
];

export default function App() {
  const [route, setRoute] = useState("dashboard");
  const [startOpen, setStartOpen] = useState(false);
  const current = NAV.find((n) => n.id === route) || NAV[0];

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">{${q(spec.appName.slice(0, 1))}}</div>
          <div>
            <div className="brand-name">{${q(spec.appName)}}</div>
            <div className="brand-sub">{${q(spec.tagline)}}</div>
          </div>
        </div>
        <nav className="nav">
          {NAV.map((n) => (
            <button
              key={n.id}
              className={"nav-item" + (n.id === route ? " active" : "")}
              aria-current={route === n.id ? "page" : undefined}
              onClick={() => { setStartOpen(false); setRoute(n.id); }}
            >
              <span className="nav-icon">{n.icon}</span>
              <span>{n.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">Generated by Atoms</div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div>
            <div className="page-title">{current.label}</div>
            <div className="page-sub">{${q(spec.tagline)}}</div>
          </div>
          <span className="badge">应用数据</span>
        </header>
        <div className="content">
          {route === "dashboard" ? <Dashboard onCreate={(name) => { setStartOpen(true); setRoute(name); }} /> : null}
${pageRender}
        </div>
      </main>
    </div>
  );
}
`;

  // ── Dashboard ──
  const dashCollections = cols
    .map((c) => `  { name: ${q(c.name)}, label: ${q(c.label)} },`)
    .join("\n");

  files["src/pages/Dashboard.tsx"] = `import React, { useEffect, useState } from "react";
import StatCard from "../components/StatCard";
import { db } from "../db";

const COLLECTIONS = [
${dashCollections}
];

function titleOf(row: any): string {
  const d = row.data || {};
  const preferred = d.title || d.name || d.customer || d.company || d.contact || d.label;
  if (preferred) return String(preferred);
  // 没有约定俗成的名称字段时，取第一个非空值当标题，避免出现「未命名记录」
  for (const k of Object.keys(d)) {
    const v = d[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return "未命名记录";
}

export default function Dashboard({ onCreate }: { onCreate: (name: string) => void }) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [recent, setRecent] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const next: Record<string, number> = {};
        const rows: any[] = [];
        for (const c of COLLECTIONS) {
          const list = await db.list<any>(c.name);
          if (!alive) return;
          next[c.name] = list.length;
          list.slice(0, 4).forEach((r) => rows.push({ row: r, col: c.label }));
        }
        if (!alive) return;
        setCounts(next);
        setRecent(rows.sort((a, b) => b.row.createdAt - a.row.createdAt).slice(0, 6));
      } catch (e: any) {
        if (alive) setError(e.message || "加载失败");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  if (loading) {
    return (
      <div className="center">
        <div className="spinner" />
      </div>
    );
  }

  return (
    <div>
      {error ? <div className="err" style={{ marginBottom: 14 }}>{error}</div> : null}

      <div className="grid grid-${Math.min(4, Math.max(2, cols.length + 1))}">
        <StatCard label="总记录数" value={total} hint="实时统计" />
        {COLLECTIONS.map((c) => (
          <StatCard key={c.name} label={c.label} value={counts[c.name] || 0} />
        ))}
      </div>

      <div className="section-head">
        <div className="section-title">最近动态</div>
        <span className="badge badge-gray">{recent.length} 条</span>
      </div>

      <div className="card card-tight">
        {recent.length === 0 ? (
          <div className="empty">
            <div className="empty-icon">◌</div>
            <div className="empty-title">还没有数据</div>
            <div>选择一个模块录入数据，保存后可以在这里查看。</div>
            <button className="btn btn-primary" onClick={() => onCreate(COLLECTIONS[0].name)}>新增第一条{COLLECTIONS[0].label}</button>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>名称</th>
                  <th>所属</th>
                  <th>创建时间</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((x) => (
                  <tr key={x.row.id}>
                    <td>{titleOf(x.row)}</td>
                    <td><span className="badge badge-gray">{x.col}</span></td>
                    <td className="td-muted">
                      {new Date(x.row.createdAt).toLocaleString("zh-CN")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
`;

  // ── 每个集合一个 CRUD 页面 ──
  for (const c of cols) {
    // 列表里优先展示结构化字段，长文本(备注)放详情/表单里；最多 6 列避免挤压
    const compact = c.fields.filter((f) => f.type !== "textarea");
    const tableCols = (compact.length ? compact : c.fields).slice(0, 6);
    const headers = tableCols.map((x) => `                  <th>{${q(x.label)}}</th>`).join("\n");
    const cells = tableCols.map((x) => `                  ${cell(x.type, x.name).replace("<td", "<td data-label={" + q(x.label) + "}")}`).join("\n");

    files[`src/pages/${pascal(c.name)}Page.tsx`] = `import React, { useState } from "react";
import { useCollection } from "../hooks/useCollection";
import FormField, { FieldDef } from "../components/FormField";

const FIELDS: FieldDef[] = [
${fieldLiteral(c)}
];

function emptyForm(): Record<string, any> {
  const out: Record<string, any> = {};
  FIELDS.forEach((f) => {
    out[f.name] = f.type === "boolean" ? false : "";
  });
  return out;
}

export default function ${pascal(c.name)}Page({ startOpen }: { startOpen: boolean }) {
  const { items, loading, error, create, update, remove } = useCollection<any>(${q(c.name)});
  const [open, setOpen] = useState(startOpen);
  const [editing, setEditing] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const visible = items.filter(row => FIELDS.some(f => String(row.data[f.name] ?? "").toLowerCase().includes(query.trim().toLowerCase())));
  const [form, setForm] = useState<Record<string, any>>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  function showForm(row?: any) {
    setEditing(row?.id ?? null);
    setForm({ ...emptyForm(), ...row?.data });
    setFormError(null);
    setOpen(true);
    requestAnimationFrame(() => document.querySelector(".form")?.scrollIntoView({ block: "nearest" }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      const payload: Record<string, any> = {};
      FIELDS.forEach((f) => {
        const v = form[f.name];
        if (v === "" || v === undefined || v === null) {
          if (editing) payload[f.name] = null;
          return;
        }
        payload[f.name] = f.type === "number" ? Number(v) : v;
      });
      if (editing) await update(editing, payload);
      else await create(payload);
      setQuery("");
      setEditing(null);
      setForm(emptyForm());
      setOpen(false);
    } catch (err: any) {
      setFormError(err.message || "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function del(id: string) {
    if (!window.confirm("确定删除这条记录？删除后无法恢复。")) return;
    setDeleting(id);
    try {
      await remove(id);
      if (editing === id) setOpen(false);
    } catch (err: any) {
      setFormError(err.message || "删除失败");
    } finally {
      setDeleting(null);
    }
  }

  return (
    <div>
      <div className="section-head" style={{ marginTop: 0 }}>
        <div className="section-title">{${q(c.label)}} · 共 {items.length} 条</div>
        <button className="btn btn-primary" disabled={saving} onClick={() => open ? setOpen(false) : showForm()}>
          {open ? "收起表单" : ${q("+ 新增" + c.label)}}
        </button>
      </div>

      {error ? <div className="err" style={{ marginBottom: 12 }}>{error}</div> : null}

      <input className="input" type="search" aria-label="搜索记录" placeholder="搜索记录" value={query} onChange={e => setQuery(e.target.value)} style={{ marginBottom: 12 }} />
      {!open && formError ? <div className="err">{formError}</div> : null}
      {open ? (
        <div className="card" style={{ marginBottom: 16 }}>
          <form className="form" onSubmit={submit}>
            <strong>{editing ? "编辑记录" : "新增记录"}</strong>
            <div className="grid grid-2">
              {FIELDS.map((f) => (
                <FormField
                  key={f.name}
                  field={f}
                  value={form[f.name]}
                  onChange={(v) => setForm((prev) => ({ ...prev, [f.name]: v }))}
                />
              ))}
            </div>
            {formError ? <div className="err">{formError}</div> : null}
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => setOpen(false)}>
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? "保存中…" : "保存"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      <div className="card card-tight">
        {loading ? (
          <div className="center" style={{ minHeight: 220 }}>
            <div className="spinner" />
          </div>
        ) : visible.length === 0 ? (
          <div className="empty">
            <div className="empty-icon">◌</div>
            <div className="empty-title">{query ? "没有匹配的记录" : "暂无" + ${q(c.label)}}</div>
            {query ? <button className="btn" onClick={() => setQuery("")}>清除搜索</button> : null}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="record-table">
              <thead>
                <tr>
${headers}
                  <th>创建时间</th>
                  <th style={{ width: 80 }}></th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row: any) => (
                  <tr key={row.id}>
${cells}
                    <td className="td-muted" data-label="创建时间">
                      {new Date(row.createdAt).toLocaleString("zh-CN")}
                    </td>
                    <td><div className="row-actions">
                      <button className="btn btn-sm" disabled={saving} onClick={() => showForm(row)}>编辑</button>
                      <button
                        className="btn btn-sm btn-danger"
                        disabled={saving || deleting !== null}
                        onClick={() => del(row.id)}
                      >
                        {deleting === row.id ? "…" : "删除"}
                      </button>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
`;
  }

  return files;
}

export function specToManifest(spec: Spec) {
  return spec.collections.map((c) => ({ name: c.name, fields: c.fields.length }));
}
