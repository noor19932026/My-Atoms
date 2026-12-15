import type { BuildArtifact } from "../builder";
import type { Spec } from "../types";
import { paintTargets } from "../web/css-patch";
import { inspectPaint, type PreviewElement } from "./debug";
import type { Observation } from "../debug/types";

// 与隔离页相同的单向标识，只用于比对当前候选声明的标签、类和 ID，不执行 CSS 查询。
function key(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return "e" + (hash >>> 0).toString(16).padStart(8, "0");
}

function select(items: PreviewElement[], selector: string) {
  const index = new Map(items.map(row => [row.ref, row]));
  const groups = selector.split(/\s+/).reverse().map(s => s.split(/(?=[.#])/).map(key));
  return items.filter(row => {
    if (!row.visible || !row.inView || !row.width || !row.height) return false;
    let node: PreviewElement | undefined = row;
    for (const [i, keys] of groups.entries()) {
      while (node && !keys.every(k => node?.paintKeys?.includes(k))) {
        if (!i) return false;
        node = index.get(node.parent ?? "");
      }
      if (!node) return false;
      node = index.get(node.parent ?? "");
    }
    return true;
  });
}

type Sample = { spec: Spec; artifact: BuildArtifact };
type Metric = "backgroundContrast" | "backgroundLuminance" | "contrast" | "borderWidth" | "borderContrast";
function minimum(rows: PreviewElement[], metric: Metric) {
  const values = rows.map(row => row[metric]);
  if (!values.length || values.some(v => v === undefined)) return;
  return Math.min(...values as number[]);
}

// 原版和候选按相同操作进入界面。按同一组元素统计，允许随机内容出现在不同位置。
export async function checkPaint(before: Sample, after: Sample, prompt: string, open: string[], signal?: AbortSignal) {
  const css = after.spec.web?.css;
  const prior = before.spec.web?.css;
  if (!css || prior === undefined || !css.startsWith(prior)) return [];
  const targets = paintTargets(css.slice(prior.length));
  const rows: Observation[] = [];
  const clearer = /太浅|太淡|看不清|不清楚|更清晰|更明显|加强对比|提高对比|增大对比|调高.{0,4}对比/.test(prompt);
  const outline = /(?:加|增|添|补|需要|画|显示|提供|设置|带有).{0,8}(?:边框|边线|描边)/.test(prompt) &&
    !/不要|取消|删除|移除|去掉|不需要|无边框/.test(prompt);
  const add = (expected: string, status: Observation["status"], actual: string) => {
    rows.push({ id: "paint_" + rows.length, expected, status, actual, detail: "隔离浏览器按同一路径读取计算样式。" });
  };
  if (outline && !targets.some(t => t.border) && !/\b(?:outline|border|box-shadow)\s*:/i.test(css.slice(prior.length)))
    add("边框", "failed", "增量未包含要求的边框样式。");
  if (clearer && /背景|底色/.test(prompt) && !targets.some(t => t.background) &&
      !/background|--[\w-]+\s*:|(?:^|\s)color\s*:/i.test(css.slice(prior.length)))
    add("背景", "failed", "增量没有调整背景或配色。");
  if (!targets.length) return rows;
  const viewport = /手机|移动端|窄屏/.test(prompt) ? "mobile" : "desktop";
  let path = open;
  let original = await inspectPaint({ ...before, signal }, path, viewport);
  signal?.throwIfAborted();
  // 模型可能遗漏步骤。仅在无网络、无业务库的 Web 副本内尝试可见按钮，每次都从干净页面开始。
  // 只有实测命中更多原始目标才采纳该路径，候选不得自行更换路径。
  const hits = (elements?: PreviewElement[]) => targets.filter(t => select(elements ?? [], t.selector).length).length;
  if (hits(original) < targets.length && before.artifact.web && after.artifact.web) {
    const initial = open.length ? await inspectPaint({ ...before, signal }, [], viewport) : original;
    if (hits(initial) > hits(original)) { path = []; original = initial; }
    const buttons = initial?.filter(row => row.visible && row.inView && !row.disabled && row.target?.startsWith("@button:")) ?? [];
    for (const button of buttons.slice(0, 3)) {
      if (hits(original) === targets.length) break;
      signal?.throwIfAborted();
      const trial = [button.target!];
      const found = await inspectPaint({ ...before, signal }, trial, viewport);
      if (hits(found) > hits(original)) { path = trial; original = found; }
    }
  }
  const candidate = await inspectPaint({ ...after, signal }, path, viewport);
  signal?.throwIfAborted();
  for (const target of targets) {
    const { selector } = target;
    const a = select(original ?? [], selector);
    const b = select(candidate ?? [], selector);
    if (!a.length || a.length !== b.length) {
      add(selector, "needs_review", "没有取得两版可比的可见元素，请核对进入目标页面的步骤。");
      continue;
    }
    const label = "「" + selector + "」" + (b.length > 1 ? "（" + b.length + " 个）" : "");
    if (target.background || target.text) {
      const background = target.background && /背景|底色/.test(prompt) && !/文字.{0,5}对比/.test(prompt);
      const metric = background || !target.text ? "backgroundContrast" : "contrast";
      const old = minimum(a, metric), value = minimum(b, metric);
      const name = label + (metric === "contrast" ? "文字" : "背景与父背景") + "最低对比度";
      if (old === undefined || value === undefined) add(name, "needs_review", "非纯色或缺少可比的测量值");
      else {
        const unchanged = metric === "backgroundContrast" && minimum(a, "backgroundLuminance") === minimum(b, "backgroundLuminance");
        // 对“看不清”这种主观反馈采用产品默认值，不挪用文字标准。用户指定颜色或比例时交给独立复核。
        const exact = /#[a-f\d]{3,8}\b|rgba?\(|对比度.{0,6}\d/i.test(prompt);
        const low = clearer && background && !exact && value < 2;
        const state = clearer && !exact ? (value > old && !low ? "passed" : "failed") :
          unchanged || value === old ? "needs_review" : "passed";
        add(name, state, old + " → " + value + (low ? "，仍低于背景清晰度默认目标 2，请加大与周围底色的明暗差" :
          state === "failed" ? "，对比度没有提高" : ""));
      }
    }
    if (target.border) {
      const old = minimum(a, "borderWidth"), value = minimum(b, "borderWidth"), contrast = minimum(b, "borderContrast");
      const name = label + "四边最小宽度";
      if (old === undefined || value === undefined || contrast === undefined) add(name, "needs_review", "边框无法可靠测量");
      else {
        const merged = outline && b.some(r => r.borderInnerContrast === 1) &&
          !/同色|颜色一致|相同颜色|#[a-f\d]{3,8}\b|rgba?\(/i.test(prompt);
        add(name, outline && (!value || contrast <= 1 || merged) ? "failed" : "passed",
          old + " → " + value + " px，边框与外侧背景最低对比度 " + contrast +
          (merged ? "，边框与相接的填色相同，请使用不同的边框颜色或留出内间距" : ""));
      }
    }
  }
  return rows;
}

export function paintSummary(rows: Observation[]) {
  return rows.map(r => (r.expected + " " + r.actual).replace(/。$/, "")).join("。").slice(0, 360);
}
