import postcss, { type Root } from "postcss";

function parse(text: string): Root {
  return postcss.parse(text, { from: undefined });
}

// 按每个独立区间检查，防止两处互相抵消的花括号错误改变中间整片规则的作用域。
export function cssProblem(original: string, next: string, spans: { start: number; end: number; replace: string }[] = []) {
  if (original === next) return;
  for (const span of spans) {
    const old = original.slice(span.start, span.end).trim();
    const replacement = span.replace.trim();
    if ((old === "}" && !replacement.includes("}")) ||
        (/^[^{}]+\{$/.test(old) && /^[^{}]+\{[^{}]*\}$/.test(replacement))) {
      const line = original.slice(0, span.start).split("\n").length;
      return "src/styles.css 第 " + line + " 行的规则边界被覆盖。请保留原选择器和花括号，只替换声明或追加完整规则。";
    }
  }
  try {
    const updated = parse(next);
    const nesting = (root: Root) => {
      const nested = new Set<string>();
      root.walkRules(rule => {
        if (rule.parent?.type === "rule") nested.add(rule.parent.selector + "\n" + rule.selector);
      });
      return nested;
    };
    const prior = nesting(parse(original));
    if ([...nesting(updated)].some(pair => !prior.has(pair)))
      return "src/styles.css 出现新的嵌套规则。请使用独立的完整选择器，检查相邻规则的结束花括号。";
    if (updated.nodes.some(node => node.type === "decl"))
      return "src/styles.css 中的声明位于选择器以外，请将其放入完整规则。";
  } catch (error) {
    const line = (error as { line?: number }).line;
    return "src/styles.css " + (Number.isInteger(line) ? "第 " + line + " 行" : "") + "规则不完整，请检查声明和花括号。";
  }
}

export type PaintTarget = { selector: string; background: boolean; border: boolean; text: boolean };

// 只匹配源码中可核对的简单规则，不将模型的选择器或任意字符串交给浏览器执行。
export function paintTargets(delta: string): PaintTarget[] {
  const targets = new Map<string, PaintTarget>();
  parse(delta).walkRules(rule => {
    if (rule.parent?.type !== "root") return;
    for (const selector of rule.selectors) {
      if (selector.length > 120 || !selector.split(/\s+/).every(part =>
        part && /^(?:[a-z][\w-]*)?(?:[.#][\w-]+)*$/i.test(part))) continue;
      const item = targets.get(selector) ?? { selector, background: false, border: false, text: false };
      for (const node of rule.nodes) {
        if (node.type !== "decl") continue;
        const key = node.prop.toLowerCase();
        if (key === "background-color" || key === "background") item.background = true;
        if (/^border(?:-width|-color|-style)?$/.test(key)) item.border = true;
        if (key === "color") item.text = true;
      }
      if (item.background || item.border || item.text) targets.set(selector, item);
    }
  });
  return [...targets.values()].slice(0, 12);
}
