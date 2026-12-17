import type { DebugJob } from "./types";

export type LayoutGoal = NonNullable<NonNullable<DebugJob["task"]>["layout"]>;

// A grounded turn with no layout requirement must not re-interpret the original text.
export function layoutGoal(task?: DebugJob["task"]): LayoutGoal | undefined {
  return task?.layout ?? (task?.grounded ? { viewport: "desktop", fit: false } : undefined);
}

export function layoutTarget(layout: LayoutGoal) {
  return layout.target ?? (layout.selected === "画布" ? "@canvas" : undefined);
}

export function layoutGuide(layout?: LayoutGoal) {
  if (!layout) return "";
  return [
    "目标以 task.layout 为准。不得根据截图或原话重复换算尺寸、追加禁滚动要求。保留原有必检行为。",
    layout.live && "按实时 DOM 线索核实目标。若 needsEntry 为真，请先通过安全操作进入目标页面或弹窗再检查，不能用首屏同名元素代替，无法复现标为待验证。不要执行真实写入。",
    layout.selected==="截图选区" && "选框是定位线索，须先根据当前实现核实目标及基准尺寸。无法独立测量时标为待试用，不声称精确达标。",
    (layout.size || layout.fit) && "使用 " + layout.viewport + " 视口的 layout 实测，不用文字、源码或其他视口的数值代替。",
    layout.size && "对 " + (layoutTarget(layout) ?? layout.selected ?? "目标元素") +
      " 验证 CSS 显示尺寸 size=" + layout.size + (layout.preserveSize ? "，这是保留项。" : "。"),
    layout.fit && "整页必须在 @page 用同一个 layout 的 fitX fitY 实测两个方向。",
    layout.fit === false && "不要对整页施加纵向滚动限制。",
  ].filter(Boolean).join("");
}

// The marker is a historical envelope, not a classifier for current requests.
export function visualRequest(prompt: string, layout?: LayoutGoal) {
  const marker = /(?:^|\n)请结合以下(?:视觉|布局)检查建议调整界面，以我的要求为准。\r?\n(草稿 V\d+ (桌面|手机)(?:首屏|实时预览) [^\n]+)/.exec(prompt);
  if (layout) return {
    request: marker ? prompt.slice(0, marker.index).trim() : prompt,
    scope: marker?.[1].trim(), ...layout,
  };
  // Compatibility for old jobs without a stored model decision.
  if (!marker) return;
  const request = prompt.slice(0, marker.index).trim();
  if (!request || /(?:按|采纳|应用|执行|落实).{0,10}(?:建议|全部|所有)/.test(request)) return;
  const scope = marker[1].trim();
  const selection = / · ([^ ·]+) · (\d+) × (\d+) px，左上角 \((-?\d+), (-?\d+)\)/.exec(scope);
  const viewport: "mobile" | "desktop" = marker[2] === "手机" ? "mobile" : "desktop";
  const explicit = /(?:放大到|放大至|缩小到|缩小至|改为|改成|设为|设置成|变成|调整为|调整到|变为)\s*([1-9]\d{0,3})\s*[×xX]\s*([1-9]\d{0,3})\s*(?:px|像素)/.exec(request);
  const twice = request.split(/[，,。；;\n]/).some(clause =>
    /(?:放大到|放大至|改为|改成|设为|设置成|变成|调整为|调整到|变为)(?:现在|当前|原来|原始)?的?\s*(?:两|二|2)\s*倍/.test(clause) &&
    !/字号|字体|宽度|高度|仅宽|仅高|只改宽|只改高|倍速|分辨率|不要|别改/.test(clause));
  const size = selection && selection[1] !== "选区" && !/不要.{0,6}(?:放大|缩小|改为)|别改/.test(request)
    ? explicit ? [Number(explicit[1]), Number(explicit[2])] :
      twice ? [Number(selection[2]) * 2, Number(selection[3]) * 2] : undefined
    : undefined;
  return { request, scope, viewport, size: size?.every(n => n > 0 && n < 10000) ? size.join("x") : undefined,
    selected: selection?.[1] };
}
