import type { Check } from "./types";

// 规划、旧计划重放与执行器共享白名单。结构引用只用于测量，不允许作为操作对象。
export const alias = /^@(canvas|page|output|list|row|status|main|header|footer|nav|form|dialog|title|image|(?:input|button):[1-9]\d?)$/;
export const layoutRef = /^@ref:e[0-9a-f]{8}$/;
const metric = /^(?:size=[1-9]\d{0,3}x[1-9]\d{0,3}|(?:width|height|fontSize)=[1-9]\d{0,3}|(?:x|y)=-?(?:0|[1-9]\d{0,3})|gap=(?:0|[1-9]\d{0,3})|row=(?:[2-9]|[12]\d|3[0-2])|fitX|fitY|centerX|centerY|inView|uncovered|equalWidth|equalGap|rowCenter)$/;
const layoutClaim = /无滚动|滚动条|适配首屏|溢出|不裁切|居中|等宽|间距|对齐|遮挡|未被覆盖|尺寸|字号|宽度|高度|颜色|底色|背景色|对比度|#[0-9a-f]{6}|no[-_ ]?scroll|overflow|cent(?:er|re)ed|unobstructed|spacing|aligned/i;

export function validGrid(value = "") {
  const shape = /^(\d{1,2})x(\d{1,2})(?:@[1-9]\d{0,3}x[1-9]\d{0,3})?(?: numbers=([1-9]\d{0,3}))?$/.exec(value);
  if (!shape || ![shape[1], shape[2]].every(n => !n.startsWith("0") && Number(n) <= 32)) return false;
  return !shape[3] || Number(shape[3]) <= Number(shape[1]) * Number(shape[2]);
}

export function weakGridCheck(checks: Check[], check: Check) {
  return check.role === "goal" && check.target === "@page" && ["contains","equals"].includes(check.assert) &&
    /^\d+$/.test(check.expected ?? "") &&
    checks.some(c => c.assert === "grid" && c.after === check.after);
}

export function layoutIssue(check: Pick<Check, "assert" | "target" | "expected" | "title" | "from">) {
  const { assert, target, expected = "", title = "" } = check;
  if (assert === "layout") {
    const tokens = expected.split(" ");
    const keys = new Set(tokens.map(t => t.split("=")[0]));
    if (check.from || tokens.some(t => !metric.test(t)) || keys.size !== tokens.length ||
        (keys.has("size") && (keys.has("width") || keys.has("height"))) ||
        (!keys.has("row") && ["rowCenter", "equalWidth", "equalGap", "gap"].some(k => keys.has(k))))
      return "layout 只接受空格分隔的固定测量项，行间距和对齐需指定 row 数量";
    if ((/居中/.test(title) && !keys.has("centerX") && !keys.has("centerY") && !keys.has("rowCenter")) ||
        (/无滚动条|无溢出/.test(title) && !keys.has("fitX") && !keys.has("fitY")) ||
        (/无遮挡|未被遮挡/.test(title) && !keys.has("uncovered")) ||
        (/等宽/.test(title) && !keys.has("equalWidth")) ||
        (/间距/.test(title) && !keys.has("gap") && !keys.has("equalGap")) ||
        (/字号/.test(title) && !keys.has("fontSize")) ||
        /背景色|对比度|#[0-9a-f]{6}/i.test(title))
      return "layout 的检查标题超出实际测量范围。只描述已测的指标，颜色和对比度另用样式测量";
    return;
  }
  if (layoutRef.test(target) && assert !== "grid") return "结构引用只能用于 layout 或 grid";
  if (assert === "grid" && (/^1x1(?:@| |$)/.test(expected) || /画布|canvas|按钮.*(?:居中|间距|对齐)/i.test(title)))
    return "grid 仅核实重复单元格。请用 layout 定位实际元素或按钮组父容器";
  if (assert === "equals" || assert === "contains" || assert === "visible") {
    const literal = expected && title.includes(expected) && /文字|文案|字样|文本|literal/i.test(title) &&
      !layoutClaim.test(title.replace(expected, ""));
    if (!literal && (layoutClaim.test(title) || (assert === "visible" && /覆盖(?:画布|页面|区域)|完整可见|完全可见/.test(title)) || (target === "@page" &&
        /^(?:no[-_ ]?scroll(?:bars?)?|无滚动条?|不溢出|居中|centered|无遮挡)$/i.test(expected))))
      return "可见文字和元素存在不能证明布局。用 layout 测量实际目标，整页无滚动用 @page 的 fitX fitY";
  }
}

// 与浏览器 locate() 一致。页面根节点和按序号定位的控件都不是元素集合。
export function countTargetIssue(check: Pick<Check, "assert" | "target" | "expected">) {
  if (check.assert !== "count") return;
  if (check.target === "@page")
    return "计数目标只指向页面根节点。网格用 grid 同时测量可见单元格数量、排列和尺寸。其他数量请指定实际重复的元素";
  if (/^@(button|input):\d+$/.test(check.target) && Number(check.expected) > 1)
    return "按序号选择的控件最多只有一个。请指定实际重复的元素";
}
