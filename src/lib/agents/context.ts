import { clean } from "../context/policy";
import { firstTurn } from "./contracts";
import { catalog } from "./registry";
import type { ReadOnlyContext } from "./runtime";
import { readShortContext } from "./sources";

// Short aliases are local to one decision. Never expose a database key as a model-selectable handle.
export function buildReadOnlyTurn(ctx: ReadOnlyContext) {
  const { scope, baseVersionId, request } = ctx;
  const brief = readShortContext(scope, baseVersionId, request.relatedTask);
  const last = brief.lastTask;
  const task = last && (!last.base || last.base === baseVersionId) &&
    (!request.relatedTask || request.relatedTask === last.ref) ? last : undefined;
  // Preserve the related request when several more recent Q&A pairs would displace it.
  const history = [...brief.recent, ...(ctx.recent ?? [])];
  const prior = brief.recent.find(m => m.ref === "prior_request");
  const window = history.slice(-10);
  if (prior && !window.includes(prior)) window[0] = prior;
  const earlier = new Map<string, string>();
  const recent = window
    .map(({ ref, role, text }, i) => {
      const queried = ctx.priorRefs?.[ref];
      const historical = role === "assistant" && !request.relatedTask && queried && queried !== task?.ref;
      const alias = historical ? "prior" + (earlier.size + 1) : "m" + i;
      if (historical) earlier.set(alias, queried);
      return { ref: alias, role, text: clean(text).trim().slice(0, 600) };
    })
    .filter(m => m.text);
  const previous = [...earlier.keys()].join("、");
  const capabilities = catalog(!!task);
  for (const item of capabilities) {
    if (item.id === "version.summary") item.purpose += "，ref=draft";
    else if (item.id === "build.location" && previous && task?.state !== "failed")
      item.purpose += "，当前任务未编译失败，只能核实历史答复 ref=" + previous;
    else item.purpose += "，ref=task" + (previous ? " 或 " + previous : "");
  }
  const input = firstTurn.parse({
    message: { ref: "now", text: clean(request.text).slice(0, 4000) },
    recent,
    state: {
      surface: "workspace", view: { kind: "draft", ref: "draft" },
      ...(task && { lastTask: { ref: "task", state: task.state, base: "draft" } }),
      ...(previous && { summary: "task 代表最新操作。另有历史答复 " + previous + "，查询其所指旧任务时使用答复的 ref。" }),
    },
    capabilities,
  });
  return { input, taskRef: task?.ref, earlier };
}
