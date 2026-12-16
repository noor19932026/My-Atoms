import { digest } from "../store";
import { protocol, toolCall, toolResult } from "./contracts";
import type { Tool, ToolCall, ToolResult } from "./contracts";
import type { ReadOnlyContext } from "./runtime";
import { readSource, shortText } from "./sources";

const local = {
  protocol, version: 1, effect: "read", resource: "local", resultSchema: "facts",
  timeoutMs: 3000, cancellable: false, reusable: false,
} as const;
export const readOnlyTools: Tool[] = [
  { ...local, id: "task.result", inputSchema: "taskRef", purpose: "查修改结果、停止原因、运行现象的检查记录或候选是否应用" },
  { ...local, id: "version.summary", inputSchema: "versionRef", purpose: "核对当前草稿版本号、恢复来源和发布状态" },
  { ...local, id: "build.location", inputSchema: "taskRef", purpose: "仅在需要定位编译失败时查询编译器记录的文件名和行列号" },
];

type Fact = Extract<ToolResult, { outcome: "ok" }>["facts"][number];
type Missing = Extract<ToolResult, { outcome: "unavailable" }>["code"];
type DebugSource = Extract<ReturnType<typeof readSource>, { kind: "debug" }>;

const buildErrors = new Map<unknown, string>([
  ["compile", "候选版本编译未通过。"],
  ["generation", "构建阶段的生成任务中断。"],
  ["snapshot", "恢复时无法加载或校验历史快照。"],
  ["impact", "保存前对修改范围的复查未通过。"],
  ["timeout", "生成任务超时或中断。"],
]);

const preparationStages = new Map<unknown, string>([
  ["prepare", "上次修改在方案准备阶段停止，未生成可供确认的新方案。"],
  ["review", "候选方案已生成，但未完成变更审查。"],
  ["save", "上次修改在保存待确认方案时停止。"],
  ["unchanged", "没有检测到可应用的差异，未生成新方案。"],
]);

function observations(source: DebugSource): Omit<Fact, "id">[] {
  const results: Omit<Fact, "id">[] = [];
  // A later attempt supersedes baseline checks. Do not report a previous failure
  // as the cause of a stop during a different attempt.
  for (const row of source.checks) {
    const failed = row.status === "failed";
    if (!failed && row.status !== "needs_review" && row.status !== "skipped") continue;
    const check = source.titles.find(c => typeof row.id === "string" && c.id === row.id);
    if (check?.required === false) continue;
    const name = shortText(check?.title, 80) || shortText(row.expected, 80) || "目标行为";
    const actual = shortText(row.actual, 120);
    const stage = source.round ? "第 " + source.round + " 轮复测" : "原稿检查";
    results.push({ source: "browser", status: failed ? "failed" : "unverified",
      summary: stage + "「" + name + "」" + (failed ? "未通过" : "未能核实") +
        (actual ? (failed ? "，实测为" : "，记录为") + "“" + actual + "”" : "") + "。" });
    if (results.length === 3) break;
  }
  return results;
}

// All references are bound by the host. Even a valid ToolCall cannot widen the
// authenticated project or select an older draft, raw payload, or executable action.
export function executeReadOnlyTool(scope: ReadOnlyContext["scope"], base: string, input: ToolCall): ToolResult {
  const call = toolCall.parse(input);
  const key = { capability: call.capability, ref: call.ref, scope: { base } };
  const unavailable = (code: Missing) => toolResult.parse({
    ...key, outcome: "unavailable", code, retryable: code === "timeout",
  });
  if (call.argsRef || !readOnlyTools.some(item => item.id === call.capability)) return unavailable("unsupported");
  if (Date.now() >= call.deadlineAt) return unavailable("timeout");
  const source = readSource(scope, base, call.ref, call.capability);
  if (Date.now() > call.deadlineAt) return unavailable("timeout");
  if (typeof source === "string") return unavailable(source);

  const facts: Fact[] = [];
  const more: Tool["id"][] = [];
  const add = (from: Fact["source"], status: Fact["status"], summary: string) => {
    const id = "e_" + digest(JSON.stringify([scope.pid, key, from, status, summary])).slice(0, 20);
    if (!facts.some(fact => fact.id === id)) facts.push({ id, source: from, status, summary });
  };
  const draft = "V" + source.n;
  if (call.capability === "build.location") {
    if (source.kind !== "run" || source.status !== "failed" || !source.location) return unavailable("missing");
    add("build", "failed", "编译器报告的位置是候选版本的 " + source.location + "。");
  } else if (source.kind === "version") {
    add("version", "observed", "当前草稿为 " + draft + (source.published ? "，已发布。" : "，该版本尚未发布。"));
    if (source.restored) add("version", "observed", draft + " 恢复自 V" + source.restored + "。");
  } else {
    if (source.kind === "preparation") {
      const stage = preparationStages.get(source.stage);
      if (!stage) return unavailable("missing");
      add("review", source.stage === "unchanged" ? "unchanged" : "failed", stage);
    } else if (source.kind === "debug") {
      const status = source.state === "failed" ? "failed" : source.state === "blocked" ? "unverified" : "observed";
      if (source.message) add("history", status, source.message);
      for (const item of observations(source)) add(item.source, item.status, item.summary);
      if (!facts.length) return unavailable("missing");
    } else if (source.kind === "proposal") {
      const summary = source.status === "pending" ? "候选方案已生成，仍在等待确认，尚未应用到草稿。" :
        source.status === "cancelled" ? "修改方案已取消。" :
        source.status === "accepted" ? "方案已确认，需要查看对应执行记录才能确定处理结果。" : "修改方案已失效。";
      add("review", "observed", summary);
    } else if (source.state === "failed") {
      const reason = buildErrors.get(source.code);
      add(reason ? "build" : "history", "failed", reason ?? "上次任务失败，缺少可以核实具体原因的记录。");
      if (source.location) more.push("build.location");
    } else if (source.state === "delivered") {
      if (source.restored) add("version", "observed", draft + " 恢复自 V" + source.restored + "。");
      else add("build", "passed", "这个版本的构建已通过。此任务没有对应的失败记录，仍需实际操作才能核实运行时表现。");
    } else {
      add("history", "observed", source.state === "cancelled" ? "任务已取消。" : "记录中还没有任务结束结果。");
    }
    add("version", source.state === "delivered" ? "observed" : "unchanged", source.state === "delivered" ?
      "这次任务已保存为当前草稿 " + draft + "。" : "这次任务没有保存新版本，草稿仍是 " + draft + "。");
  }
  return toolResult.parse({ ...key, outcome: "ok", facts, more,
    scope: { base, ...(source.kind === "debug" && source.round && { attempt: source.round }) } });
}
