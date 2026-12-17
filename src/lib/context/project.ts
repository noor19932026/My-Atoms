import { approvedDiscussion } from "../design/store";
import { decisions } from "../design/consistency";
import { redactLog } from "../preview-log";
import { clean as redact, usableAnswer } from "./policy";
import * as store from "../store";
import type { Project, Diagnostic, Exchange } from "../types";
import { componentFacts } from "./components";

function clean(value: string, max = 160) {
  const safe = redact(value);
  if (safe.length <= max) return redactLog(safe);
  // 追加需求通常位于末尾。先脱敏再截取，避免从凭据中间开始。
  const head = Math.floor(max * 0.55);
  return redactLog(safe.slice(0, head) + "…" + safe.slice(head + 1 - max));
}
const compact = (values: string[], count: number) => [...new Set(values.map(s => clean(s, 110)).filter(Boolean))].slice(0, count);

// 只接受服务端鉴权后的 Project，实际内容重新按 slug、项目和草稿绑定，绝不读取调用方传入的候选 spec。
export function currentDraft(project: Project) {
  const saved = store.getProjectBySlug(project.slug);
  const id = project.draftVersionId;
  if (!id || saved?.id !== project.id || saved.draftVersionId !== id) throw new store.StaleReview();
  const version = store.getVersion(saved.id, id);
  const web = version?.spec.web;
  if (!version || (web && (version.files["src/App.tsx"] !== web.tsx || version.files["src/styles.css"] !== web.css)))
    throw new store.StaleReview();
  return { saved, version };
}

function lineage(project: Project) {
  const versions = store.listVersions(project.id);
  const index = new Map(versions.map((v, i) => [v.id, { ...v, number: versions.length - i }]));
  const chain = new Map<string, number>();
  const runs = store.committedRequests(project.id);
  const changes: { version: number; request: string }[] = [];
  let next = project.draftVersionId;
  while (next && !chain.has(next)) {
    const v = index.get(next);
    if (!v) break;
    chain.set(next, v.number);
    const run = runs.get(v.runId);
    if (run && run.mode === "iterate" && run.source !== "snapshot") {
      changes.push({ version: v.number, request: clean(run.prompt, 480) });
    }
    // 恢复版本的父版本是被撤销的草稿，必须跳过。
    next = v.restoredFrom ?? v.parentVersionId;
  }
  return { chain, changes: changes.reverse() };
}

function planMemory(project: Project) {
  const approved = store.hasProjectDiscussion(project.id) && approvedDiscussion(project.id);
  if (!approved) return;
  const { brief, history } = approved;
  const choices = decisions(history).filter(d => d.status !== "superseded" &&
    (d.question || d.turn > 1 || d.status === "rejected"));
  return {
    original: history[0]?.message,
    plan: {
      title: clean(brief.title), goal: clean(brief.goal, 300), audience: clean(brief.audience),
      features: compact(brief.features, 8), design: clean(brief.design),
      constraints: compact(brief.constraints, 8), outOfScope: compact(brief.outOfScope, 6),
      acceptanceCriteria: compact(brief.acceptanceCriteria, 5),
      decisions: choices.slice(-8).map(d => ({ question: clean(d.question ?? "", 90),
        answer: clean(d.answer, 120), status: d.status })),
    },
  };
}

function eligible(note: Exchange) {
  return note.kind === "answer" && note.memoryEligible !== false && typeof note.id === "string" &&
    note.id.startsWith("qa_") && usableAnswer(note.text);
}

// 原始方案保留历史语义，当前约束只收录明确保留/排除的短句。后续对同一项的反向决定覆盖旧约束。
function activeConstraints(initial: string[], requests: string[], rules: string[]) {
  const active = new Map<string, string>();
  function include(line: string, approved: boolean) {
    for (const part of line.split(/[，,。；;\n]/)) {
      const clause = part.trim();
      const match = /^(?:请|必须|继续|仍然|现在|改为|改成|需要|本次|始终|务必|明确)*(不要|不用|不需要|无需|禁止|保留|保持|必须有|删除|移除|取消|去掉|新增|增加|加入|允许|启用|支持|添加)(.+)$/.exec(clause);
      if (!match) {
        if (approved && clause) active.set(clause, clause);
        continue;
      }
      const subject = match[2].replace(/^(?:再|任何|添加|使用|启用|支持|提供|原有的?|新增|保留)+/, "")
        .replace(/[「」“”"\s]|功能$|不变$/g, "");
      if (!subject) continue;
      active.delete(subject);
      if (approved || !/^(新增|增加|加入|允许|启用|支持|添加)$/.test(match[1])) active.set(subject, clause);
    }
  }
  for (const line of initial) include(line, true);
  for (const line of requests) include(line, false);
  return compact([...rules, ...Array.from(active.values()).reverse()], 16);
}

// 同时保留最近的指代和命中主题的较早信息，不将整本聊天记录发给模型。
function relevant<T>(rows: T[], prompt: string, render: (row: T) => string, count: number) {
  if (rows.length <= count) return rows;
  const query = prompt.toLowerCase().replace(/\s+/g, "").slice(0, 160);
  const terms = new Set(query.match(/[\da-z]{2,}/g) ?? []);
  for (let i = 0; i + 1 < query.length; i++) {
    const term = query.slice(i, i + 2);
    if (/^[\p{Script=Han}]{2}$/u.test(term)) terms.add(term);
  }
  const scores = rows.map((row, i) => {
    const text = render(row).toLowerCase();
    const score = i >= rows.length - 2 ? Infinity : [...terms].filter(t => text.includes(t)).length;
    return { row, i, score };
  });
  return scores.sort((a, b) => b.score - a.score || b.i - a.i).slice(0, count)
    .sort((a, b) => a.i - b.i).map(s => s.row);
}

import { memoryHints } from "./memory";

export function projectContext(project: Project, prompt: string) {
  const { saved, version } = currentDraft(project);
  const { chain, changes } = lineage(saved);
  const number = chain.get(version.id);
  if (!number) throw new store.StaleReview();
  const approved = planMemory(saved);
  const originalRequest = clean(approved?.original || saved.prompt, 600);
  const notes = store.listExchanges(saved.id).filter(note => note.baseVersionId && chain.has(note.baseVersionId));
  const recent = notes.filter(eligible).flatMap(note => {
    const n = note.baseVersionId && chain.get(note.baseVersionId);
    return n ? [{ version: n, question: clean(note.prompt, 250), answer: clean(note.text, 350) }] : [];
  });
  const rules = store.protection(saved.id).rules.map(r => r.label);
  const requests = changes.map(c => c.request);
  // 已确认方案可能明确推翻第一句话，最初想法不再作为硬约束。
  if (!approved) requests.unshift(originalRequest);
  // 即使回复没有通过核验，也能从用户问句定位控件。不得把失败回答或未确认方案写入记忆。
  const projectNotes = memoryHints(saved.id,version.id);
  const prior = notes.findLast(note => note.kind === "answer" && typeof note.id === "string" && note.id.startsWith("qa_"))?.prompt ?? "";
  const components = componentFacts(version.spec, prompt + "\n" + prior);
  const references = components.filter(c => {
    const label = c.label.split(/[（(]/)[0].trim();
    return label.length >= 2 && prior.includes(label);
  }).map(c => c.label);
  return {
    version: number, kind: version.spec.web?.kind ?? "data", title: clean(version.spec.appName),
    originalRequest, plan: approved?.plan ?? null, ...(projectNotes && {projectNotes}),
    constraints: activeConstraints(approved?.plan.constraints ?? [], requests, rules),
    lastQuestionControls: compact(references, 12),
    changes: relevant(changes, prompt, r => r.request, 6),
    recent: relevant(recent, prompt, r => r.question + r.answer, 4), components,
  };
}
export type ProjectContext = ReturnType<typeof projectContext>;

// 普通诊断只使用版本归属，不扩大用户已授权的模型发送范围。
export function diagnosticContext(project: Project, item: Diagnostic) {
  const versions = store.listVersions(project.id);
  const index = versions.findIndex(v => v.id === item.versionId);
  const prefix = index < 0 ? "" : "关联 V" + (versions.length - index) + " · ";
  const caution = item.versionId && item.versionId !== project.draftVersionId
    ? "该记录来自历史草稿，请在当前版本复测。" : "";
  return { prefix, caution };
}
