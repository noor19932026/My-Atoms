import type { Project } from "../types";
import { redactLog } from "../preview-log";
import { conflictsFor } from "../modules/rules";
import type { Rule } from "../protection-types";
import { paths, type Interaction } from "./paths";

type Component = { label: string; type: string; binding?: string; initial?: string; section?: string };
type Context = {
  originalRequest: string; components: Component[]; plan?: unknown;
  changes: { version: number; request: string }[];
  recent: { question: string; answer: string; version: number }[];
  constraints: string[];
};
export type Insights = {
  paths: Interaction[];
  version: string; title: string; modules: { name: string; components: Component[] }[];
  findings: { title: string; evidence: string; action: string }[];
  results: { source: string; text: string }[]; truncated: boolean;
};

// 摘录白名单字段，整段含凭据、源码或联系方式时舍弃。
function brief(value: unknown, max = 120) {
  if (typeof value !== "string" || value.length > 4096 ||
      /密码|口令|密钥|凭证|私钥|token|secret|passwd|password|api[\s_-]?key|cookie|authorization|bearer|access[_-]?key|private[_-]?key|-----BEGIN|[A-Za-z0-9_+/=-]{28,}|\x60{3}|<\/?[a-z]+[\s>]|=>|(?:https?|file|blob|data):|[a-z]+:\/\/|[A-Z]:\\|@|\d{10,}/i.test(value)) return "";
  const safe = redactLog(value);
  if (/\[(?:凭据|地址|已隐藏)\]/.test(safe)) return "";
  return safe.replace(/\s+/g, " ").slice(0, max);
}

export function report(project: Project, info: Context, query: string, rules: Rule[] = [], files: Record<string, string> = {}): Insights {
  const spec = project.spec!;
  const modules = new Map<string, Component[]>();
  const findings: Insights["findings"] = [];
  const entries: Insights["results"] = [];
  const add = (source: string, value: unknown) => {
    const text = brief(value, 180);
    if (text && !entries.some(row => row.source === source && row.text === text)) entries.push({ source, text });
  };
  const group = (name: string) => {
    if (!modules.has(name)) modules.set(name, []);
    return modules.get(name)!;
  };
  const warn = (title: string, evidence: string, action: string) => {
    if (findings.length < 10) findings.push({ title, evidence, action });
  };
  add("最初需求", info.originalRequest);
  const plan = info.plan as { brief?: unknown } | null;
  const draft = (plan?.brief ?? plan) as { goal?: string; features?: string[]; acceptanceCriteria?: string[];
    decisions?: { question: string; answer: string; status: string }[] } | null;
  add("确认方案", draft?.goal);
  for (const list of [draft?.features, draft?.acceptanceCriteria])
    if (Array.isArray(list)) for (const item of list.slice(0, 16)) add("方案要点", item);
  if (Array.isArray(draft?.decisions)) for (const item of draft.decisions.slice(-8)) {
    if (item.status === "superseded") continue;
    const question = brief(item.question, 64), answer = brief(item.answer, 100);
    if (answer) add(item.status === "rejected" ? "已排除的选项" : "讨论决策", [question, answer].filter(Boolean).join(" · "));
  }
  for (const item of info.constraints.slice(0, 24)) add("保留要求", item);
  for (const item of info.changes.slice(0, 32))
    if (Number.isSafeInteger(item.version)) add("V" + item.version + " 修改", item.request);
  for (const item of info.recent.slice(0, 8)) {
    if (!Number.isSafeInteger(item.version)) continue;
    add("V" + item.version + " 提问", item.question);
    add("V" + item.version + " 答复", item.answer);
  }
  if (!spec.web) {
    for (const conflict of conflictsFor(spec, rules)) {
      const evidence = brief(conflict.message);
      if (evidence) warn("草稿与字段保护规则冲突", evidence, "请在保护设置中核对字段类型与必填约束。");
    }
    for (const page of spec.pages) {
      const name = brief(page.title, 48);
      if (!name) continue;
      const items = group(name);
      const collection = spec.collections.find(row => row.name === page.collection);
      if (page.collection && !collection) warn("页面未关联有效数据集", name, "检查该页面的保存和读取目标。");
      if (!collection) continue;
      for (const field of collection.fields.slice(0, 40)) {
        const label = brief(field.label, 48);
        if (!label) continue;
        const binding = brief(collection.name + "." + field.name, 72);
        items.push({ label, type: field.type, binding: binding || brief(collection.label, 48) });
        if (field.required && field.type === "select" && !field.options?.length)
          warn("必选字段缺少选项", name + " · " + label, "补充选项并测试提交。");
      }
    }
  }
  for (const row of spec.web ? info.components.slice(0, 100) : []) {
    const label = brief(row.label, 56);
    if (!label) continue;
    const section = brief(row.section, 48) || "主界面";
    const items = group(section);
    const type = brief(row.type, 30) || "控件";
    const binding = brief(row.binding, 54);
    const initial = typeof row.initial === "string" && /^(?:-?\d{1,6}(?:\.\d{1,4})?|true|false)$/.test(row.initial) ? row.initial : "";
    if (binding && items.some(other => other.label === label && other.type === type && other.binding && other.binding !== binding))
      warn("同名控件绑定不同", section + " · " + label, "逐一核对操作对象，必要时区分标题。");
    items.push({ label, type, binding, initial });
  }
  const labels = [...modules.values()].flat().map(row => row.label);
  const controls = [...modules.values()].flat().filter(item => item.binding && item.initial);
  for (const [section, items] of modules)
    for (const item of items) add("模块 · " + section, [item.label, item.type, item.binding, item.initial].filter(Boolean).join(" · "));
  for (const requirement of info.constraints.slice(0, 24)) {
    const text = brief(requirement);
    if (!text || /删除|移除|不用|取消|不要|禁止/.test(text)) continue;
    const target = /(?:保留|保持|必须有|需要有|必须包含)(?:原有的?)?[「“"]([^」”"]{2,24})[」”"]/.exec(text)?.[1];
    if (target && modules.size && !labels.some(label => label.includes(target)) && !modules.has(target))
      warn("保留要求待核对", text, "当前结构未识别到同名控件，请检查隐藏分支或改名情况。");
    const expected = /[「“"]([^」”"]{1,24})[」”"](?:的)?(?:默认值|初始值)(?:为|是|保持为|设为|[:：])?\s*(-?\d+(?:\.\d+)?)(?:[。；，]|$)/.exec(text);
    if (expected) {
      const matches = controls.filter(row => row.label === expected[1]);
      if (matches.length === 1 && Number.isFinite(Number(matches[0].initial)) &&
          Number(matches[0].initial) !== Number(expected[2]))
        warn("默认值与保留要求不同", text + " · 源码初始值 " + matches[0].initial, "检查初始化或重置时是否覆盖该值。");
    }
  }
  const flows = paths(files, !!spec.web, brief);
  if (query) for (const flow of flows) {
    const steps = flow.effects.map(step => [...step.via, step.target].join(" → "));
    add("交互 · " + flow.source, [flow.trigger, flow.event, flow.handler, ...steps].join(" · "));
  }
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = entries.filter(row => words.every(word => (row.source + " " + row.text).toLowerCase().includes(word)));
  return { title: brief(spec.appName, 60) || "当前项目", version: project.draftVersionId!,
    modules: Array.from(modules, ([name, components]) => ({ name, components })),
    paths: flows, findings, results: matches.slice(0, 10), truncated: matches.length > 10 };
}
