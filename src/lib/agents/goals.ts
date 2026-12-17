import { z } from "zod";
import { clean } from "../context/policy";
import type { DebugJob } from "../debug/types";
import { liveTarget, selectionTarget, type VisualInput } from "./visual";

// Only the model decides which operation the user asked for. Sizes and object identity
// are resolved by the host from the exact selection presented to that decision.
export const measure = z.object({
  operation: z.enum(["scale", "size", "keep", "none"]),
  width: z.number().positive().max(9999).nullish(), height: z.number().positive().max(9999).nullish(),
  fit: z.boolean().default(false), quote: z.string().trim().max(320).default(""), fitQuote: z.string().trim().max(320).nullish(),
}).strict();
type Task = NonNullable<DebugJob["task"]>;
type Measure = z.infer<typeof measure>;
export class MissingGoal extends Error {
  status = 422;
}
export function freezeGoals(text: string, request: Pick<Task, "goals" | "preserve" | "presentation"> | undefined,
  selected: VisualInput | undefined, operation: Measure | null | undefined, followup: boolean): Task {
  const source = clean(text);
  const cited = (s: string) => s.length > 0 && source.includes(s);
  const goals = [...new Set(request?.goals.filter(cited) ?? [])];
  const preserve = [...new Set(request?.preserve.filter(cited) ?? [])];
  const grounded = goals.length > 0 && goals.length === request?.goals.length &&
    preserve.length === request.preserve.length && !followup && selected?.adoption !== "all";
  const task: Task = { goals: goals.length ? goals : [source], preserve, presentation: request?.presentation,
    grounded, criteria: [...goals.map(quote => ({ type: "goal" as const, quote })),
      ...preserve.map(quote => ({ type: "preserve" as const, quote }))] };
  const element = selected?.selected;
  if (!element && !operation?.fit) return task;
  if (!operation) throw new MissingGoal("没有取得选区的尺寸意图，未启动修改。");
  const { width, height, fit, quote, fitQuote } = operation;
  if (fit && !cited(fitQuote ?? quote)) throw new MissingGoal("整页适配目标没有对应的原话，请确认页面是否允许滚动。");
  const layout: Task["layout"] = { viewport: selected?.selection?.viewport ?? "desktop", fit };
  if (element?.kind === "element") {
    const w = Math.round(element.size.width), h = Math.round(element.size.height);
    layout.baseline = w + "x" + h;
    layout.selected = element.label;
    const live = liveTarget(selected!);
    if (live) layout.live = live;
    layout.target = selectionTarget(selected!) ?? element.target;
    if (operation.operation !== "none") {
      if (!cited(quote)) throw new MissingGoal("无法核实尺寸目标的来源，未启动修改。");
      const keep = operation.operation === "keep";
      if (!keep && (!width || !height)) throw new MissingGoal("需要同时核实选区宽高，未启动修改。");
      const x = keep ? w : Math.round(width! * (operation.operation === "scale" ? w : 1));
      const y = keep ? h : Math.round(height! * (operation.operation === "scale" ? h : 1));
      if (Math.min(x, y) < 1 || Math.max(x, y) > 9999) throw new MissingGoal("尺寸超出可测范围。");
      layout.size = x + "x" + y;
      layout.preserveSize = keep;
    }
  } else if (operation.operation === "scale" || operation.operation === "size") {
    if (!selected?.verified || element?.kind!=="region")
      throw new MissingGoal("当前选区没有唯一的元素，请点选要调整的对象。");
    if (!cited(quote)) throw new MissingGoal("请说明选区需要调整的尺寸。");
    layout.selected = "截图选区";
  }
  return { ...task, layout };
}
