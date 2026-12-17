import { expressionEvidence } from "./expression";
import type { ComponentFact as Control } from "../context/components";
import type { ProjectContext } from "../context/project";
import { clean, usableAnswer } from "../context/policy";

export { clean, usableAnswer };

// Only compare evidence against the current, redacted input to the model.
type Sources = {
  question: string; component: string; styles: string;
  previous?: Array<{ question: string; answer: string; verified?: boolean }>;
  memory: Pick<ProjectContext, "components" | "originalRequest" | "changes" | "constraints" | "plan">;
};
type Subject = "concept" | "page" | "behavior" | "live" | "history";
type Match = {
  via: "exact" | "normalized" | "control" | "history";
  value: string;
  logic: boolean;
  control?: Control;
  rejectedDecision?: boolean;
};

const concept = /分别代表|分别表示|代表什么|是什么含义|什么意[思义]|什么意思|作用|含义|区别|用途|概念|什么是|解释一下/;
const runtime = /(?:现在|目前|当前|此刻|刚才).{0,12}(?:还剩|剩余|填了|填写的|输入了|输入的|选中|正在|第几|显示的是|读数|运行到|实际值)|(?:还剩|剩余).{0,6}(?:多少|几分钟|几秒)|[我你]刚.{0,8}(?:输入|点击|选了)|(?:正在运行|已运行|已暂停|已完成了|还剩)\s*\d/;
const behavior = /(?:每|第)(?:完成|隔|经过|满)?\s*[几多零一二两三四五六七八九十百\d]+\s*(?:次|轮|回|个周期)|自动|触发|条件|会不会|是否会|点击后|保存到|刷新后|切换到|何时|什么时候|多久后/;
const historical = /最初|最早|最开始|原始需求|以前要求|当初|历史需求|原来.{0,8}(?:方案|计划|选择)|(?:之前|上次|刚才|计划|方案|Plan).{0,8}(?:要求|讨论|决定|选择|选了|说过|约定|改了|验收|目标|功能|需求|排除)/i;

function subject(question: string): Subject {
  if (runtime.test(question)) return "live";
  if (historical.test(question)) return "history";
  if (behavior.test(question)) return "behavior";
  return concept.test(question) ? "concept" : "page";
}

function normalize(value: string) {
  return value.normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\x60‘’“”"]/g, "'")
    .replace(/(\buseState|\buseRef)\s*<[^<>\n;]{1,100}>\s*(?=\()/g, "$1")
    .replace(/\s+/g, " ").replace(/\s*([{}()\[\].,;:=<>!?&|%*/+-])\s*/g, "$1")
    .replace(/;$/, "").trim();
}

function caption(value: string) {
  return normalize(value).replace(/[\s\uFE0F\p{Extended_Pictographic}]/gu, "").replace(/:$/, "");
}

function label(value: string) {
  return caption(value).replace(/\([^()]{1,12}\)$/, "");
}

function unit(value: string) {
  return value.toLowerCase().replace(/^(?:min|minutes?|分)$/, "分钟").replace(/^(?:s|sec|seconds?)$/, "秒");
}

function matchesField(c: Control, key: keyof Control, expected: string) {
  const actual = c[key];
  if (typeof actual !== "string") return false;
  const value = normalize(expected);
  if (normalize(actual) === value) return true;
  if (key === "section") return !!caption(actual) && caption(actual) === caption(value);
  if (key === "binding") return actual === value.replace(/^(?:(?:value|checked)=)?\{([\w$]+)\}$/, "$1");
  const suffix = caption(c.label).match(/\(([^()]{1,12})\)$/)?.[1];
  if (key === "label") {
    const requested = caption(value).match(/\(([^()]{1,12})\)$/)?.[1];
    return !!label(actual) && label(actual) === label(value) &&
      (!requested || (!!suffix && unit(requested) === unit(suffix)));
  }
  if (key === "initial") {
    const parts = /^(-?\d+(?:\.\d+)?)\s*(\p{L}+)?$/u.exec(value);
    return !!parts && parts[1] === actual && (!parts[2] || (!!suffix && unit(parts[2]) === unit(suffix)));
  }
  return false;
}

function mentions(text: string, control: Control) {
  const key = label(control.label);
  return key.length > 1 && normalize(text).replace(/\s/g, "").includes(key);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function resolveControl(ref: Record<string, unknown>, controls: Control[]) {
  if (typeof ref.label !== "string" && typeof ref.binding !== "string") return;
  const matches = controls.filter(c =>
    (["label", "section", "binding", "type", "initial"] as const).every(key => {
      if (ref[key] === undefined) return true;
      return ["string", "number", "boolean"].includes(typeof ref[key]) && matchesField(c, key, String(ref[key]));
    }));
  if (matches.length === 1) return matches[0];
}

// Token edges keep a short quote such as "delay = 2" from matching "delay = 25".
function contains(source: string, fragment: string) {
  for (let i = source.indexOf(fragment); i >= 0; i = source.indexOf(fragment, i + 1)) {
    if (/^[\w$]/.test(fragment) && /[\w$]/.test(source[i - 1] || "")) continue;
    if (/[\w$]$/.test(fragment) && /[\w$]/.test(source[i + fragment.length] || "")) continue;
    return true;
  }
  return false;
}

function resolver(ctx: Sources) {
  let expression: ReturnType<typeof expressionEvidence> | undefined;
  const files = { component: ctx.component, styles: ctx.styles };
  const code = { component: normalize(files.component), styles: normalize(files.styles) };
  const memory = ctx.memory;
  return function locate(input: unknown): Match | undefined {
    const ref = record(input);
    const quote = typeof input === "string" ? input : ref.quote;
    if (ref.source === "control" || ref.source === "memory.components" ||
        (ref.source === undefined && (ref.label || ref.binding || ref.control))) {
      const fields = { ...record(ref.control), ...ref };
      const control = resolveControl(fields.label || fields.binding ? fields :
        { ...fields, label: typeof ref.control === "string" ? ref.control : quote }, memory.components);
      if (!control) return;
      return { via: "control", value: [control.label, control.initial].join(" "), logic: false, control };
    }
    if (typeof quote !== "string" || quote.length > 1600 || /\[(已隐藏|地址|凭据|中间部分已省略)\]/.test(quote)) return;
    const raw = quote.trim().replace(/^\x60{3}(?:tsx|jsx|css)?\s*|\s*\x60{3}$/gi, "").trim();
    const value = normalize(raw);
    if (typeof input === "string" && value.length >= 2) {
      const c = resolveControl({ label: value }, memory.components);
      if (c) return { via: "control", value: [c.label, c.initial].join(" "), logic: false, control: c };
    }
    if (ref.source === "history") {
      const plan = memory.plan;
      const sources = [memory.originalRequest, ...memory.changes.map(c => c.request), ...memory.constraints,
        ...(plan ? [plan.goal, ...plan.features, ...plan.acceptanceCriteria, ...plan.decisions.map(d => d.answer)] : [])];
      const matches = (s: string) => normalize(s) === value || (value.length >= 3 && contains(normalize(s), value));
      if (value && sources.some(matches)) return { via: "history", value, logic: false,
        rejectedDecision: plan?.decisions.some(d => d.status === "rejected" && matches(d.answer)) };
      return;
    }
    if (value.length < 3 || !/\p{L}/u.test(value)) return;
    for (const file of ["component", "styles"] as const) {
      if (ref.source !== undefined && ref.source !== file) continue;
      const via = contains(files[file], raw) ? "exact" : contains(code[file], value) ? "normalized" : null;
      if (!via) continue;
      const logic = file === "component" &&
        (expression ??= expressionEvidence(ctx.component, normalize))(value);
      return { via, value, logic };
    }
  };
}

function references(evidence: unknown, locate: ReturnType<typeof resolver>) {
  const list = Array.isArray(evidence) ? evidence : [evidence];
  if (list.length > 12) return [undefined];
  return list.flatMap(item => {
    const hit = locate(item);
    // Keep real JS spreads and punctuation intact. Older responses joined separate quotes in one string.
    if (hit || typeof item !== "string" || item.length > 4000) return [hit];
    const pieces = item.split(/\s*(?:…+|\.{3,}|[；、]|;\s*(?=(?:const|let|return|if)\b))\s*/).filter(Boolean);
    return pieces.length > 1 && pieces.length <= 16 ? pieces.map(locate) : [undefined];
  });
}

function fieldFacts(controls: Control[], question: string, output: string[]) {
  return controls.filter(c => !/^(?:h[1-6]|legend|p)$/.test(c.type) && mentions(question, c) &&
    !output.some(line => mentions(line, c))).slice(0, 8).map(c =>
    (c.section ? c.section + "中的" : "") + "「" + c.label + "」" +
    (c.initial ? "初始值为 " + c.initial : "可在页面上找到") + "。");
}

// Only accept a list of unambiguous fields and a meaning question. An extra condition,
// an unknown section, or even one changed field must disable reuse.
function meaningFields(question: string, controls: Control[]) {
  const match = /^(?:请问)?(.+?)(?:分别|各自)?(?:代表什么|表示什么|是什么意思|是什么含义|的含义是什么)[?。]?$/
    .exec(caption(question).replace(/[「」『』']/g, ""));
  if (!match) return;
  let list = match[1];
  const section = /^(.+?)(?:中的|里的|下的|里面的)(.+)$/.exec(list);
  if (section) list = section[2];
  const names = list.split(/、|,|以及|和|与|及/);
  if (names.length < 2 || names.length > 8) return;
  const found = new Set<Control>();
  for (const name of names) {
    const control = resolveControl({ label: name }, controls);
    if (!control || found.has(control) || /^(?:h[1-6]|legend|p)$/.test(control.type) ||
        (section && caption(control.section ?? "") !== section[1])) return;
    found.add(control);
  }
  return found;
}

function previousExplanation(ctx: Sources) {
  const fields = meaningFields(ctx.question, ctx.memory.components);
  if (!fields) return;
  // Only questionContext.previous is scoped to this exact version. memory.recent can span versions.
  return ctx.previous?.findLast(turn => {
    if (turn.verified !== true || !usableAnswer(turn.answer) || turn.answer.includes("按一般含义")) return false;
    const prior = meaningFields(turn.question, ctx.memory.components);
    return prior?.size === fields.size && [...fields].every(c => prior.has(c) &&
      turn.answer.split(/[。\n；]/).some(line => mentions(line, c) && /代表|表示|指的是|是指|用于|用来|意味着|是.{2,}/.test(line)));
  })?.answer;
}

function numbers(value: string) {
  const digits = "零一二三四五六七八九";
  const numeric = value.normalize("NFKC").replace(/[零一二两三四五六七八九十百]+(?=\s*(?:轮|次|个周期|分钟|秒))/g, (word, offset, line) => {
    const term = word.replace("两", "二");
    if (term === "一" && /^[轮次]/.test(line[offset + 1])) return word;
    if (term.length === 1 && digits.includes(term)) return String(digits.indexOf(term));
    const parts = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(term);
    return parts ? String(10 * digits.indexOf(parts[1] || "一") + digits.indexOf(parts[2] || "零")) : word;
  });
  return numeric.match(/(?<![\w$.])-?\d+(?:\.\d+)?(?![\w$])/g) ?? [];
}

function consistent(text: string, matches: Match[], controls: Control[]) {
  const claimed = numbers(text);
  const values = matches.flatMap(m => numbers(m.value));
  if (claimed.some(n => !values.includes(n))) return false;
  const named = controls.filter(c => mentions(text, c) && !/^(?:h[1-6]|legend|p)$/.test(c.type));
  if (matches.every(m => m.control) && named.some(c => !matches.some(m => m.control === c))) return false;
  // Numbers found somewhere in a combined quote do not justify swapping two fields' defaults.
  if (!/默认|初始|初值/.test(text) || !claimed.length || matches.some(m => m.via === "history")) return true;
  const fields = named.filter(c => c.initial && numbers(c.initial).length);
  if (fields.length !== claimed.length) return true;
  const normalized = normalize(text).replace(/\s/g, "");
  fields.sort((a, b) => normalized.indexOf(label(a.label)) - normalized.indexOf(label(b.label)));
  return fields.every((field, index) => Number(field.initial) === Number(claimed[index]));
}

export function assessAnswer(raw: unknown, ctx: Sources, selected?: Subject) {
  const response = record(raw);
  const claims = Array.isArray(response.claims) ? response.claims : [response];
  if (!claims.length || claims.length > 12) throw new Error("invalid answer shape");
  // Only legacy direct callers lack a model-selected evidence scope.
  const mode = selected ?? subject(ctx.question);
  const stats = { mode, claims: claims.length, accepted: 0, rejected: 0, exact: 0, normalized: 0,
    control: 0, history: 0, unmatched: 0, fieldFacts: 0, reused: false };
  const locate = resolver(ctx);
  const output: string[] = [];
  const gaps = new Set<string>();
  let parsed = 0;
  for (const item of claims) {
    const claim = record(item);
    const value = claim.text ?? claim.answer;
    if (typeof value !== "string" || !value.trim() || value.length > 1800) {
      stats.rejected++;
      continue;
    }
    parsed++;
    const text = clean(value).trim();
    const pieces = references(claim.evidence, locate);
    const matches = pieces.filter((m): m is Match => !!m);
    for (const hit of matches) stats[hit.via]++;
    stats.unmatched += pieces.length - matches.length;
    const explanation = mode === "concept" && (claim.kind === "concept" || !claim.kind) &&
      /是指|指的?是|用于|表示|通常|一般|意味着|代表|用来|是.{1,36}(?:时间|时长|过程|间隔|阶段)/.test(text) &&
      !/当前|默认|已经|实际|页面|输入框|支持|保存|实现|自动|触发|数值|设为|绑定|启用|提供|按钮|同步|\d/.test(text) && !numbers(text).length;
    const needsLogic = mode === "behavior" || claim.kind === "behavior" ||
      (!selected && (behavior.test(text) || /支持|上传|保存到|同步|启用|绑定了|会把|会在|会将|运行时|导出|联动|跳转/.test(text)));
    const history = mode === "history" && claim.kind === "history" && matches.every(m => m.via === "history") &&
      (!matches.some(m => m.rejectedDecision) || /不|未|排除|拒绝|取消|无需|禁止|去掉|否决/.test(text)) &&
      !/已经实现|当前(?:已|可以|支持)|现已|已生效|验证通过/.test(text);
    const supported = matches.length && matches.length === pieces.length && consistent(text, matches, ctx.memory.components) &&
      (history || (claim.kind !== "history" && matches.every(m => m.via !== "history") &&
        (!needsLogic || matches.some(m => m.logic))));
    if (mode === "live" || runtime.test(text) || (claim.kind !== undefined &&
        !["page", "concept", "behavior", "history"].includes(String(claim.kind))) || !usableAnswer(text) ||
        (!supported && !(explanation && !needsLogic))) {
      if (!matches.length || matches.length !== pieces.length) gaps.add("引用缺失或与本轮提供的原文不符");
      else if (needsLogic && !matches.some(m => m.logic)) gaps.add("请引用完整的计算或操作表达式，单个名称和界面文字无法验证行为");
      else if (!consistent(text, matches, ctx.memory.components)) gaps.add("结论中的数字或字段与引用不一致，区分例子与代码常量");
      else gaps.add("请区分实现、历史和当前运行状态");
      stats.rejected++;
      continue;
    }
    output.push(history ? "此前的需求记录中，" + text : !supported ? "按一般含义，" + text : text);
    stats.accepted++;
  }
  if (!parsed) throw new Error("invalid answer text");
  if (mode === "concept" && !stats.accepted) {
    const prior = previousExplanation(ctx);
    if (prior) {
      stats.reused = true;
      return { text: "本次未能重新核实，以下引用当前版本中已核实的回答。\n" + clean(prior),
        memoryEligible: false, stats, gaps: [...gaps] };
    }
  }
  if (mode === "page" || mode === "concept") {
    const facts = fieldFacts(ctx.memory.components, ctx.question, output);
    stats.fieldFacts = facts.length;
    if (facts.length) output.push(...facts);
  }
  if (mode === "live") {
    output.push("当前源码能说明初始设置，无法读取你此刻的输入或运行状态。请在预览中查看，或说明当前显示的内容。");
  } else if (stats.rejected) {
    output.push(output.length ? "其余内容缺少可核实的依据，请在预览中确认。" :
      mode === "history" ? "现有项目记录不足以确认这项历史约定，请补充当时的需求或版本。" :
      "当前草稿的依据不足以确认这一行为。请说明触发操作，或在预览中核对结果。");
  }
  const text = clean(output.join("\n"));
  if (!text || text.length > 3600) throw new Error("invalid answer size");
  return { text, memoryEligible: !stats.rejected && !stats.unmatched && stats.accepted > 0, stats, gaps: [...gaps] };
}
