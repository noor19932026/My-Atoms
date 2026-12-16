import { tool, toolCall, toolResult } from "./contracts";
import type { DecisionInput, ToolCall } from "./contracts";
import type { ReadOnlyContext } from "./runtime";
import { executeReadOnlyTool, readOnlyTools } from "./tools";

// S1 has no generic executor. Registrations and object types come from the host.
const targets = new Map<string, "task" | "draft">([
  ["task.result", "task"], ["version.summary", "draft"], ["build.location", "task"],
]);
const registered = readOnlyTools.map(entry => tool.parse(entry));
if (registered.length !== targets.size || new Set(registered.map(t => t.id)).size !== targets.size ||
    registered.some(t => !targets.has(t.id) || t.effect !== "read" || t.resource !== "local")) {
  throw new Error("只读工具的注册与权限声明不一致");
}

export function catalog(hasTask: boolean): DecisionInput["capabilities"] {
  return registered.filter(t => (hasTask || targets.get(t.id) === "draft") &&
      (t.id !== "build.location" || process.env.ATOMS_DISABLE_DIAGNOSTICS !== "1"))
    .map(({ id, purpose }) => ({ id, purpose }));
}

export function resolveReadTarget(capability: string, ref: string, task: string | undefined, draft: string,
  earlier?: ReadonlyMap<string, string>) {
  const target = targets.get(capability);
  if (target === "task" && ref !== target) return earlier?.get(ref);
  if (target !== ref) return;
  return target === "task" ? task : draft;
}

export function queryFacts(ctx: ReadOnlyContext, args: Omit<ToolCall, "deadlineAt">) {
  const entry = registered.find(t => t.id === args.capability);
  if (!entry || !targets.has(entry.id)) throw new Error("未登记查询");
  const call = toolCall.parse({ ...args, deadlineAt: Math.min(ctx.deadlineAt, Date.now() + entry.timeoutMs) });
  ctx.signal.throwIfAborted();
  if (Date.now() >= call.deadlineAt) throw new Error("查证已超时");
  const out = toolResult.parse(executeReadOnlyTool(ctx.scope, ctx.baseVersionId, call));
  if (out.ref !== call.ref || out.capability !== call.capability || out.scope.base !== ctx.baseVersionId ||
      Date.now() > call.deadlineAt) throw new Error("工具返回范围不符或已经过期");
  return out;
}
