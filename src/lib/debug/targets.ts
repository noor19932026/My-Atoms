import type { Check } from "./types";

// 与浏览器 locate() 一致。页面根节点和按序号定位的控件都不是元素集合。
export function countTargetIssue(check: Pick<Check, "assert" | "target" | "expected">) {
  if (check.assert !== "count") return;
  if (check.target === "@page")
    return "计数目标只指向页面根节点。网格用 grid 同时测量可见单元格数量、排列和尺寸。其他数量请指定实际重复的元素";
  if (/^@(button|input):\d+$/.test(check.target) && Number(check.expected) > 1)
    return "按序号选择的控件最多只有一个。请指定实际重复的元素";
}
