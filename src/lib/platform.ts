// ─────────────────────────────────────────────────────────────
// 平台固定文件（不是模型生成的）：运行时壳、数据 SDK、设计系统
// 这些文件让"生成的代码"保持极窄的自由度 —— 这是能跑通的关键。
// ─────────────────────────────────────────────────────────────

export const MAIN_TSX = `import React from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
`;

export const DB_TS = `// Atoms 运行时数据 SDK（平台注入，生成物请勿修改）
export interface AtomsRuntime {
  projectId: string;
  apiBase: string;
  token: string | null;
}

declare global {
  interface Window {
    __ATOMS__?: AtomsRuntime;
  }
}

function runtime(): AtomsRuntime {
  const r = window.__ATOMS__;
  if (!r) throw new Error("Atoms 运行时未初始化");
  return r;
}

async function request<T>(
  method: string,
  collection: string,
  body?: unknown,
  id?: string
): Promise<T> {
  const r = runtime();
  const qs = id ? "?id=" + encodeURIComponent(id) : "";
  const report = (status: number, reason?: string) => {
    if (window.parent !== window) window.parent.postMessage({ type: "atoms:request-error", status, reason }, "*");
  };
  const res = await fetch(r.apiBase + "/api/runtime/" + r.projectId + "/" + collection + qs, {
    method,
    credentials: "omit",
    headers: { "content-type": "application/json", "x-app-token": r.token || "" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch((error) => { report(-1); throw error; });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) report(res.status, json.reason);
  if (!res.ok) throw new Error(json.error || "请求失败 " + res.status);
  return json as T;
}

export const db = {
  list: <T = Record<string, unknown>>(collection: string) =>
    request<{ data: T[] }>("GET", collection).then((r) => r.data),
  create: <T = Record<string, unknown>>(collection: string, data: unknown) =>
    request<{ data: T }>("POST", collection, data).then((r) => r.data),
  update: (collection: string, id: string, data: unknown) =>
    request("PATCH", collection, data, id),
  remove: (collection: string, id: string) =>
    request<{ ok: true }>("DELETE", collection, undefined, id),
};
`;

export const STYLES_CSS = `:root {
  --accent: #6d5efc;
  --accent-soft: #efeaff;
  --bg: #f6f7f9;
  --panel: #ffffff;
  --line: #e7e8ee;
  --text: #15161a;
  --muted: #6b6f7b;
  --danger: #e5484d;
  --radius: 12px;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  background: var(--bg);
  color: var(--text);
  -webkit-font-smoothing: antialiased;
  font-size: 14px;
}
button, input, select, textarea { font: inherit; color: inherit; }
.app { display: flex; min-height: 100vh; }

/* 侧边栏 */
.sidebar {
  width: 232px; flex: 0 0 232px; background: var(--panel);
  border-right: 1px solid var(--line); padding: 20px 14px; display: flex; flex-direction: column;
}
.brand { display: flex; align-items: center; gap: 10px; padding: 4px 8px 20px; }
.brand-mark {
  width: 32px; height: 32px; border-radius: 9px; background: var(--accent);
  color: #fff; display: grid; place-items: center; font-weight: 700; font-size: 15px;
}
.brand-name { font-weight: 650; font-size: 14.5px; letter-spacing: -0.01em; }
.brand-sub { font-size: 11.5px; color: var(--muted); margin-top: 1px; }
.nav { display: flex; flex-direction: column; gap: 2px; }
.nav-item {
  display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-radius: 9px;
  color: var(--muted); cursor: pointer; border: none; background: none; text-align: left; width: 100%;
  transition: background 0.12s, color 0.12s; font-size: 13.5px;
}
.nav-item:hover { background: #f4f4f8; color: var(--text); }
.nav-item.active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.nav-icon { width: 16px; text-align: center; opacity: 0.9; }
.sidebar-foot { margin-top: auto; font-size: 11.5px; color: #a1a5b0; padding: 12px 10px 0; }

/* 主区 */
.main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.topbar {
  height: 62px; border-bottom: 1px solid var(--line); background: var(--panel);
  display: flex; align-items: center; justify-content: space-between; padding: 0 24px; gap: 16px;
}
.page-title { font-size: 16px; font-weight: 650; letter-spacing: -0.01em; }
.page-sub { font-size: 12.5px; color: var(--muted); margin-top: 2px; }
.content { padding: 24px; flex: 1; max-width: 1180px; width: 100%; }

/* 卡片与网格 */
.grid { display: grid; gap: 14px; }
.grid-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
@media (max-width: 980px) { .grid-4, .grid-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 640px) { .grid-4, .grid-3, .grid-2 { grid-template-columns: 1fr; } }

.card {
  background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 18px;
}
.card-tight { padding: 0; overflow: hidden; }
.stat-label { font-size: 12.5px; color: var(--muted); }
.stat-value { font-size: 26px; font-weight: 680; margin-top: 8px; letter-spacing: -0.02em; }
.stat-delta { font-size: 12px; margin-top: 6px; color: #3f9d6d; }
.section-head { display: flex; align-items: center; justify-content: space-between; margin: 26px 0 12px; }
.section-title { font-size: 14px; font-weight: 650; }

/* 按钮 */
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 34px; padding: 0 14px; border-radius: 9px; border: 1px solid var(--line);
  background: var(--panel); cursor: pointer; font-size: 13px; font-weight: 500;
  transition: all 0.12s; white-space: nowrap;
}
.btn:hover { background: #f6f6fa; }
.btn:disabled { opacity: 0.55; cursor: not-allowed; }
.btn-primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.btn-primary:hover { filter: brightness(1.07); background: var(--accent); }
.btn-danger { color: var(--danger); border-color: #f6d9da; background: #fdf2f2; }
.btn-ghost { border-color: transparent; background: transparent; color: var(--muted); }
.btn-sm { height: 28px; padding: 0 10px; font-size: 12.5px; }

/* 表格 */
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th {
  text-align: left; font-size: 12px; font-weight: 600; color: var(--muted);
  padding: 11px 18px; background: #fafafc; border-bottom: 1px solid var(--line);
  white-space: nowrap;
}
td { padding: 13px 18px; border-bottom: 1px solid #f1f1f6; font-size: 13.5px; }
/* 窄屏（预览区只有 600~900px）时收紧表格，避免单元格被压成两行 */
td { max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 900px) {
  th { padding: 9px 12px; }
  td { padding: 11px 12px; max-width: 150px; font-size: 13px; }
}
tbody tr:last-child td { border-bottom: none; }
tbody tr:hover { background: #fbfbfe; }
.td-muted { color: var(--muted); }

/* 徽标 */
.badge {
  display: inline-flex; align-items: center; height: 21px; padding: 0 8px;
  border-radius: 6px; font-size: 11.5px; font-weight: 550;
  background: var(--accent-soft); color: var(--accent);
}
.badge-gray { background: #f1f2f6; color: var(--muted); }

/* 表单 */
.form { display: grid; gap: 14px; }
.form-row { display: grid; gap: 6px; }
.form-label { font-size: 12.5px; font-weight: 550; color: #3d4149; }
.input, .select, .textarea {
  width: 100%; height: 36px; padding: 0 11px; border: 1px solid var(--line);
  border-radius: 9px; background: #fff; outline: none; transition: border 0.12s, box-shadow 0.12s;
}
.textarea { height: auto; padding: 9px 11px; min-height: 74px; resize: vertical; }
.input:focus, .select:focus, .textarea:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent);
}
.form-actions { display: flex; gap: 8px; justify-content: flex-end; }

/* 空状态 / 加载 */
.empty { text-align: center; padding: 44px 20px; color: var(--muted); }
.empty-icon { font-size: 26px; opacity: 0.4; margin-bottom: 8px; }
.empty-title { font-weight: 600; color: var(--text); margin-bottom: 4px; font-size: 13.5px; }
.center { display: grid; place-items: center; min-height: 60vh; }
.spinner {
  width: 22px; height: 22px; border: 2px solid var(--line); border-top-color: var(--accent);
  border-radius: 50%; animation: spin 0.7s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.err {
  background: #fdf2f2; border: 1px solid #f6d9da; color: var(--danger);
  padding: 10px 12px; border-radius: 9px; font-size: 12.5px;
}
.muted { color: var(--muted); }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }

/* 预览容器可能只有 600~900px 宽，做一层自适应 */
@media (max-width: 900px) {
  .sidebar { width: 196px; flex-basis: 196px; padding: 16px 10px; }
  .brand-sub { display: none; }
  .content { padding: 16px; }
  .topbar { padding: 0 16px; }
}
.content, .form, .grid, .form-row, .input, .select, .textarea { min-width: 0; }
.form { scroll-margin-top: 16px; }
.row-actions { display: flex; gap: 6px; }
.page-sub, .brand-name, .section-title, .stat-label { overflow-wrap: anywhere; }
.form-label:has(+ :required)::after { content: " *"; color: var(--danger); }
.empty .btn { margin-top: 12px; }
.record-table th:last-child, .record-table td:last-child { position: sticky; right: 0; background: white; box-shadow: -1px 0 var(--line); }
@media (max-width: 720px) {
  .app { display: block; }
  .sidebar { width: 100%; padding: 10px 14px; border: 0; border-bottom: 1px solid var(--line); }
  .sidebar-foot, .brand-sub, .nav-icon { display: none; }
  .brand { padding: 0 0 10px; }
  .brand-mark { flex: 0 0 28px; height: 28px; }
  .nav { flex-direction: row; flex-wrap: wrap; gap: 4px; }
  .nav-item { width: auto; max-width: 100%; overflow-wrap: anywhere; }
  .topbar { min-height: 60px; height: auto; padding-block: 10px; }
  .topbar .badge { flex-shrink: 0; }
  .content { padding: 14px; }
  .grid:not(.form .grid) { grid-template-columns: repeat(2, minmax(0,1fr)); gap: 10px; }
  .card:not(.card-tight) { padding: 14px; }
  .grid .card:first-child:nth-last-child(odd) { grid-column: 1 / -1; }
  .section-head { gap: 8px; flex-wrap: wrap; }
  .record-table thead { display: none; }
  .record-table tr { display: block; border-bottom: 1px solid var(--line); padding: 10px 14px; }
  .record-table td { display: flex; gap: 10px; max-width: none; padding: 6px 0; white-space: normal; overflow-wrap: anywhere; border: 0; }
  .record-table td[data-label]::before { content: attr(data-label); color: var(--muted); flex: 0 0 32%; }
  .record-table td:last-child { position: static; box-shadow: none; justify-content: flex-end; }
  .record-table .badge { height: auto; min-height: 21px; }
}
`;
