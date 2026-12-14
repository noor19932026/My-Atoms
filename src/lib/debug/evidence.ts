import * as store from "../store";
import { previewRequiredHint } from "../diagnosis";
import type { Diagnostic, Project } from "../types";
import type { DebugEvidence } from "./types";

const buildCodes: Partial<Record<Diagnostic["code"], string>> = {
  compile: "基于当前草稿的候选曾编译失败。",
  generation: "基于当前草稿的生成任务曾中断。",
  impact: "基于当前草稿的写入复查未通过。",
  snapshot: "基于当前草稿的恢复尝试中，历史产物未通过校验。",
  timeout: "基于当前草稿的任务曾超时或中断。",
};

function sourcePosition(value: string, files: Record<string, string>) {
  const match = / · (src\/(?:[\w-]+\/)*[\w-]+\.(?:tsx?|css)) 第 ([1-9]\d{0,6}) 行，第 ([1-9]\d{0,6}) 列$/.exec(value);
  if (!match || !Object.hasOwn(files, match[1])) return;
  const [, file, row, col] = match;
  const line = Number(row), column = Number(col);
  const lines = files[file].split("\n");
  if (line <= lines.length && column <= lines[line - 1].length + 1) return { file, line, column };
}

function fromDiagnostic(item: Diagnostic, files: Record<string, string>): DebugEvidence | null {
  if (!/^diag_[a-f0-9]{32}$/.test(item.id)) return null;
  const base = { id: item.id, ts: item.ts };
  if (item.stage === "构建" && buildCodes[item.code]) return {
    ...base, source: "service", code: "build." + item.code, summary: buildCodes[item.code]!,
  };
  if (item.stage !== "预览") return null;
  if (item.code === "runtime" && /^预览(?:窗口报告了运行时异常。|日志报告 · (?:脚本异常|未处理的异步异常|错误级别日志|数据请求异常)(?: · |$))/.test(item.evidence)) {
    return { ...base, source: "preview", code: "preview.runtime", summary: "作者的预览窗口上报运行异常，仍须独立复现。",
      location: sourcePosition(item.evidence, files) };
  }
  if (item.code === "network" && item.evidence === "浏览器未收到服务端响应。") return {
    ...base, source: "preview", code: "preview.no-response", summary: "作者的预览窗口上报未收到响应。",
  };
  const code = /^预览数据请求返回 HTTP (400|401|404|409|413|429|500|502|503|504)$/.exec(item.evidence)?.[1];
  if (!code) return null;
  const required = previewRequiredHint(item);
  return {
    ...base, source: "preview", code: required ? "preview.required-hint" : "preview.http." + code,
    summary: "作者的预览窗口上报 HTTP " + code + (required ? "，提示必填项为空。" : "。"),
  };
}

// 从持久化元数据读取证据，并按作者、项目和当前草稿版本核对。浏览器上报单独标记为线索。
export function projectEvidence(project: Project, owner: string, baseVersionId: string, options?: { since?: number }): DebugEvidence[] {
  if (!owner || !baseVersionId || project.draftVersionId !== baseVersionId ||
      store.ownedProject(owner, project.id)?.draftVersionId !== baseVersionId) return [];
  const version = store.getVersion(project.id, baseVersionId);
  if (!version) return [];
  const now = Date.now();
  const requestedSince = options?.since ?? 0;
  const since = Math.max(version.createdAt, Number.isFinite(requestedSince) ? requestedSince : 0);
  const during = (ts: number) => ts >= since && ts <= now;
  const evidence: DebugEvidence[] = [];
  const seen = new Set<string>();
  for (const item of store.diagnostics(project.id)) {
    if (item.versionId !== baseVersionId || !during(item.ts)) continue;
    const entry = fromDiagnostic(item, version.files);
    if (!entry) continue;
    const key = [entry.code, entry.location?.file, entry.location?.line, entry.location?.column].join(":");
    if (seen.has(key)) continue;
    seen.add(key);
    evidence.push(entry);
    if (evidence.length >= 11) break;
  }

  // 已提交版本的事件只能证明构建阶段通过。丢弃事件中的原始参数、异常和模型文本。
  const run = store.getRun(version.runId);
  if (run?.projectId === project.id && (run.status === "ready" || run.status === "deployed")) {
    const passed = store.getEvents(run.id).find(event => event.type === "build.passed" && during(event.ts));
    if (passed) evidence.push({
      id: "build_" + store.digest(baseVersionId + ":" + passed.seq).slice(0, 24), ts: passed.ts,
      source: "service", code: "build.passed", summary: "当前版本的构建通过。应用行为需另行验证。",
    });
  }
  if (store.ownedProject(owner, project.id)?.draftVersionId !== baseVersionId) return [];
  return evidence.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
}
