import type { Field, Spec, Version } from "./types";
import type { ReadonlyData } from "./extensions/contracts";
import type { Conflict } from "./protection-types";

export type Change = {
  area: string;
  label: string;
  before?: string;
  after?: string;
  risk?: { collection: string; field?: string; check: "missing" | "filled" | "all" | "options"; options?: string[] };
};

export type Review = { changes: Change[]; unchanged: string[] };
export type Impact = { index: number; count: number; manual: number; sample: number };
export type RepairReplay = { status: "passed" | "needs_review"; detail: string };
export type ProposalEvidence = {
  state: "checked" | "trial" | "unverified" | "blocked";
  source: "request" | "discussion" | "debug" | "repair";
  goals: string[];
  preserve: string[];
};
export type Proposal = Review & {
  usage?: import("./usage-types").TurnUsage;
  evidence?: ProposalEvidence;
  verification?: import("./debug/delivery").DeliveryReport;
  debugJobId?: string;
  manualReview?: string;
  repair?: { cause: string; verification: string; diff: FileChange; replay?: RepairReplay };
  ruleRevision?: number;
  conflicts?: Conflict[];
  id: string;
  prompt: string;
  baseVersionId: string;
  model: string;
  source: "rules" | "llm";
  createdAt: number;
  preparationMs?: number;
  impacts: Impact[] | null;
};
export type Candidate = Proposal & { spec: Spec; fingerprint: string };
export type FileChange = { path: string; kind: "新增" | "移除" | "修改"; added: number; removed: number; lines: string[] };
export type Comparison = Review & { files: FileChange[] };

const types = { text: "文本", textarea: "长文本", date: "日期", number: "数字", select: "单选", boolean: "是非" };
function describe(f: ReadonlyData<Field>) {
  return [types[f.type], f.required ? "必填" : "选填", f.options?.join("、")].filter(Boolean).join(" · ");
}

// 顺序同时用于 P1 风险指纹与确认卡。内部属性只给检查器，公开 Review 仍沿用原格式。
export type Delta = { attribute: string; collection?: string; field?: string; before?: string; after?: string };

export function describeChanges(before: ReadonlyData<Spec>, after: ReadonlyData<Spec>) {
  const changes: Change[] = [];
  const deltas: Delta[] = [];
  const unchanged: string[] = [];
  function change(area: string, label: string, a?: string, b?: string, risk?: Change["risk"], delta?: Delta) {
    if (a === b) return;
    changes.push({ area, label, before: a, after: b, risk });
    deltas.push({ before: a, after: b, ...(delta ?? { attribute: "display" }) });
  }
  change("应用", "名称", before.appName, after.appName);
  if (before.web && after.web) {
    const files = [
      ["App.tsx", before.web.tsx, after.web.tsx],
      ["styles.css", before.web.css, after.web.css],
    ];
    const touched = files.filter(([, a, b]) => a !== b).map(([name]) => name);
    if (touched.length) {
      changes.push({ area: "源码", label: touched.join("、"), before: "当前草稿", after: after.web.summary });
      deltas.push({ attribute: "source" });
    }
    unchanged.push(...files.filter(([, a, b]) => a === b).map(([name]) => name));
  } else {
    change("应用", "简介", before.tagline, after.tagline);
  }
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
      const list = (fields: ReadonlyData<Field[]>) => fields.map(f => f.label + "（" + describe(f) + "）").join("、");
      change(area, "模块", a && list(a.fields), b && list(b.fields), a ? { collection: name, check: "all" } : undefined,
        { attribute: "collection", collection: name });
      continue;
    }
    const start = changes.length;
    change(area, "模块名称", a.label, b.label, undefined, { attribute: "label", collection: name });
    const keys = new Set([...a.fields, ...b.fields].map(f => f.name));
    for (const key of keys) {
      const old = a.fields.find(f => f.name === key);
      const next = b.fields.find(f => f.name === key);
      const label = next?.label || old!.label;
      const ref = { collection: name, field: key };
      if (!old || !next) {
        change(area, label, old && describe(old), next && describe(next),
          old ? { ...ref, check: "filled" } : next?.required ? { ...ref, check: "missing" } : undefined,
          { ...ref, attribute: "field", after: next && String(!!next.required) });
        continue;
      }
      change(area, "字段名称", old.label, next.label, undefined, { ...ref, attribute: "label" });
      change(area, label + " · 类型", types[old.type], types[next.type], { ...ref, check: "filled" },
        { ...ref, attribute: "type" });
      change(area, label + " · 约束", old.required ? "必填" : "选填", next.required ? "必填" : "选填",
        next.required ? { ...ref, check: "missing" } : undefined,
        { ...ref, attribute: "required", before: String(!!old.required), after: String(!!next.required) });
      const reduced = old.options?.some(o => !next.options?.includes(o));
      change(area, label + " · 选项", old.options?.join("、") || "无", next.options?.join("、") || "无",
        reduced ? { ...ref, check: "options", options: [...(next.options ?? [])] } : undefined,
        { ...ref, attribute: "options", before: JSON.stringify(old.options ?? []), after: JSON.stringify(next.options ?? []) });
    }
    if (start === changes.length) {
      change(area, "字段顺序", a.fields.map(f => f.label).join("、"), b.fields.map(f => f.label).join("、"));
      if (start === changes.length) unchanged.push(area);
    }
  }
  if (before.pages.length === after.pages.length && before.pages.every(p => after.pages.some(b => b.id === p.id))) {
    change("页面", "导航顺序", before.pages.map(p => p.id).join(" · "), after.pages.map(p => p.id).join(" · "));
  }
  return { review: { changes, unchanged }, deltas };
}

export function compareSpecs(before: ReadonlyData<Spec>, after: ReadonlyData<Spec>): Review {
  return describeChanges(before, after).review;
}

// 文件来自已提交快照或服务端编译过的修复候选。限制比较范围，避免长文件占用过多内存。
export function fileChange(path: string, old?: string, next?: string): FileChange {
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

type Comparable = ReadonlyData<Pick<Version, "spec" | "files">>;
export function compareVersions(a: Comparable, b: Comparable): Comparison {
  const paths = Array.from(new Set([...Object.keys(a.files), ...Object.keys(b.files)])).sort();
  return {
    ...compareSpecs(a.spec, b.spec),
    files: paths.filter(p => a.files[p] !== b.files[p]).map(p => fileChange(p, a.files[p], b.files[p])),
  };
}
