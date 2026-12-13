import type { Field, Spec, Version } from "./types";

export type Change = {
  area: string;
  label: string;
  before?: string;
  after?: string;
  risk?: { collection: string; field?: string; check: "missing" | "filled" | "all" | "options"; options?: string[] };
};

export type Review = { changes: Change[]; unchanged: string[] };
export type Impact = { index: number; count: number; manual: number; sample: number };
export type Proposal = Review & {
  id: string;
  prompt: string;
  baseVersionId: string;
  model: string;
  source: "rules" | "llm";
  createdAt: number;
  impacts: Impact[] | null;
};
export type Candidate = Proposal & { spec: Spec; fingerprint: string };
export type FileChange = { path: string; kind: "新增" | "移除" | "修改"; added: number; removed: number; lines: string[] };
export type Comparison = Review & { files: FileChange[] };

const types = { text: "文本", textarea: "长文本", date: "日期", number: "数字", select: "单选", boolean: "是非" };
function describe(f: Field) {
  return [types[f.type], f.required ? "必填" : "选填", f.options?.join("、")].filter(Boolean).join(" · ");
}

export function compareSpecs(before: Spec, after: Spec): Review {
  const changes: Change[] = [];
  const unchanged: string[] = [];
  function change(area: string, label: string, a?: string, b?: string, risk?: Change["risk"]) {
    if (a !== b) changes.push({ area, label, before: a, after: b, risk });
  }
  change("应用", "名称", before.appName, after.appName);
  change("应用", "简介", before.tagline, after.tagline);
  change("应用", "主题色", before.accent, after.accent);
  const pages = new Set([...before.pages, ...after.pages].map(p => p.id));
  for (const id of pages) {
    const a = before.pages.find(p => p.id === id);
    const b = after.pages.find(p => p.id === id);
    change("页面", a?.title || b!.title, a?.title, b?.title);
  }
  const names = new Set([...before.collections, ...after.collections].map(c => c.name));
  for (const name of names) {
    const a = before.collections.find(c => c.name === name);
    const b = after.collections.find(c => c.name === name);
    const area = b?.label || a!.label;
    if (!a || !b) {
      const list = (fields: Field[]) => fields.map(f => f.label + "（" + describe(f) + "）").join("、");
      change(area, "模块", a && list(a.fields), b && list(b.fields), a ? { collection: name, check: "all" } : undefined);
      continue;
    }
    const start = changes.length;
    change(area, "模块名称", a.label, b.label);
    const keys = new Set([...a.fields, ...b.fields].map(f => f.name));
    for (const key of keys) {
      const old = a.fields.find(f => f.name === key);
      const next = b.fields.find(f => f.name === key);
      const label = next?.label || old!.label;
      const ref = { collection: name, field: key };
      if (!old || !next) {
        change(area, label, old && describe(old), next && describe(next),
          old ? { ...ref, check: "filled" } : next?.required ? { ...ref, check: "missing" } : undefined);
        continue;
      }
      change(area, "字段名称", old.label, next.label);
      change(area, label + " · 类型", types[old.type], types[next.type], { ...ref, check: "filled" });
      change(area, label + " · 约束", old.required ? "必填" : "选填", next.required ? "必填" : "选填",
        next.required ? { ...ref, check: "missing" } : undefined);
      const reduced = old.options?.some(o => !next.options?.includes(o));
      change(area, label + " · 选项", old.options?.join("、") || "无", next.options?.join("、") || "无",
        reduced ? { ...ref, check: "options", options: next.options || [] } : undefined);
    }
    if (start === changes.length) {
      change(area, "字段顺序", a.fields.map(f => f.label).join("、"), b.fields.map(f => f.label).join("、"));
      if (start === changes.length) unchanged.push(area);
    }
  }
  if (before.pages.length === after.pages.length && before.pages.every(p => after.pages.some(b => b.id === p.id))) {
    change("页面", "导航顺序", before.pages.map(p => p.id).join(" · "), after.pages.map(p => p.id).join(" · "));
  }
  return { changes, unchanged };
}

// 文件只来自两个已提交快照。限制比较范围，避免长文件占用过多内存。
function fileChange(path: string, old?: string, next?: string): FileChange {
  const a = old?.split("\n") || [];
  const b = next?.split("\n") || [];
  const lines: string[] = [];
  let added = 0, removed = 0;
  const push = (prefix: string, n: number, value: string) => {
    if (prefix === "+") added++; else removed++;
    if (lines.length < 80) lines.push(prefix + " " + String(n + 1).padStart(3) + "  " + value.slice(0, 240));
  };
  // 模板源码通常只有几百行，用最长公共子序列跳过未变化的代码。
  const table = a.length * b.length <= 500_000 && a.length + b.length <= 5000
    ? Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1)) : null;
  if (table) {
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        table[i][j] = a[i] === b[j] ? 1 + table[i + 1][j + 1] : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }
  }
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
    else if (j === b.length || (i < a.length && (!table || table[i + 1][j] >= table[i][j + 1]))) {
      push("-", i, a[i]); i++;
    } else { push("+", j, b[j]); j++; }
  }
  return { path, kind: old === undefined ? "新增" : next === undefined ? "移除" : "修改", added, removed, lines };
}

export function compareVersions(a: Version, b: Version): Comparison {
  const paths = Array.from(new Set([...Object.keys(a.files), ...Object.keys(b.files)])).sort();
  return {
    ...compareSpecs(a.spec, b.spec),
    files: paths.filter(p => a.files[p] !== b.files[p]).map(p => fileChange(p, a.files[p], b.files[p])),
  };
}
