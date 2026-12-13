import type { DesignBrief, DesignQuestion } from "./types";

type Question = Pick<DesignQuestion, "id" | "question" | "options">;
export type DiscussionTurn = { message: string; questions: Question[] };
// The answer UI accepts one choice or one free-form reply. Preserve the actual option values.
export function singleChoiceText(question: string) {
  const multiple = /可多选|可选多项|多选以下|请选择多项|(?:请|可)?选(?:择)?\s*[1一]\s*(?:至|到|[-~–—])\s*[2-8二三四五六七八]\s*(?:个|项)/;
  return question.replace(multiple, "如需多项请在自填框中一次写全");
}

type Decision = {
  turn: number;
  question?: string;
  id?: string;
  answer: string;
  status: "explicit" | "rejected" | "delegated" | "superseded";
};

const negative = /^(?:(?:本次|首版|暂时|明确|本期|一律|用户|暂)?(?:不(?:允许|需要|支持|做|含|提供|考虑|包含|用|涉及|要|再|接入|进行|启用|保留)|无需|没有|排除|禁止|拒绝|取消|移除|去掉|放弃|无))/;
const key = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu, "");
const parts = (s: string) => s.split(/[\n。，,；;！!]|(?:但(?:是)?|改为|改成|而是)/).map(x => x.trim()).filter(Boolean);
const positive = (s: string) => parts(s).filter(t => !negative.test(t) &&
  !/(?:不支持|无需|不涉及|不允许|没有|不提供|不包含|未启用|不使用|不需要|不保存|不保留|不可用|不做|不依赖|不持久|不写入|不下载|不导出|不联动|不联网|不会保存|不跨|不存储|无持久化|无下载|不自动)/.test(t));

// Topic matching is intentionally narrow. For example a category name and a filter's position are distinct.
function topic(s: string) {
  if (/分类|类别|类目|分组/.test(s) && !/位置|布局|排序|控件|多选|单选|交互|展示方式|显示方式/.test(s)) {
    if (/哪些|名称|几类|划分|分类内容|分类有|具体|按什么|包括|怎么分|分类为|分类是|分类改|可选值|分类选项|设定分类/.test(s)) return "categories";
  }
  if (/主题色|主色调|主色|颜色主题|配色/.test(s)) return "color";
  if (/受众|目标用户|使用人群|谁使用|给谁/.test(s)) return "audience";
  if (/应用类型|哪类应用|应用类别|哪种应用|产品类型/.test(s)) return "kind";
  return "";
}

function matches(a: Pick<Decision, "question" | "id">, b: Question) {
  if (!a.question) return false;
  const first = topic(a.question), next = topic(b.question);
  if (first && next) return first === next;
  return key(a.question) === key(b.question) ||
    (a.id === b.id && !!a.id && !/^(?:q|question|clarify)?[-_]?\d+$/i.test(a.id));
}

function option(q: Question, input: string) {
  const n = input.match(/^(?:选|第)?([1-6A-F])(?:个|项)?[。.]?$/i)?.[1];
  if (!n) return input;
  const index = Number(n) ? Number(n) - 1 : n.toUpperCase().charCodeAt(0) - 65;
  return q.options[index] ?? input;
}

// Reconstruct choices from the actual question that preceded each reply. Never infer a choice from an unselected option.
export function decisions(history: DiscussionTurn[]) {
  const facts: Decision[] = [];
  history.forEach(({ message, questions: preceding }, i) => {
    // Existing projects keep the immutable exchange chain. A new goal invalidates earlier choices in this discussion.
    const changed = /(?:换(?:一个|一款)|另做(?:一个|一款)|改成另一个|换成另一个|重做一个)(?:完全不同的|不同的|全新的|全新)?(?:游戏|产品|项目|应用|玩法|网站|目标)|放弃(?:之前|原来|先前|上一轮)的?(?:需求|方案|玩法|修改)|重新开始讨论/.test(message);
    if (changed) facts.length = 0;
    const questions = changed ? [] : preceding;
    const turn = i + 1;
    const answered = new Set<Question>();
    function add(value: string, q?: Question, delegated = false) {
      const answer = value.trim();
      if (!answer) return;
      if (q) {
        answered.add(q);
        for (const fact of facts) {
          if (fact.question && matches(fact, q) && fact.status !== "superseded") {
            if (delegated) return;
            fact.status = "superseded";
          }
        }
      }
      if (!q && !delegated && /改用|改成|改为|换成|替换为|重新指定/.test(answer) && topic(answer)) {
        for (const fact of facts) {
          if (fact.question && topic(fact.question) === topic(answer)) fact.status = "superseded";
        }
      }
      const status = delegated ? "delegated" : negative.test(answer) ? "rejected" : "explicit";
      facts.push({ turn, ...(q && { id: q.id, question: q.question }), answer, status });
    }
    const lines = message.split(/\r?\n/).map(t => t.trim()).filter(Boolean);
    const free: string[] = [];
    for (let j = 0; j < lines.length; j++) {
      const header = lines[j].match(/^(\d+)[.、．]\s*(.*)$/);
      const q = header && questions[Number(header[1]) - 1];
      if (q && header && key(header[2]) === key(q.question) && lines[j + 1]) {
        const answer = lines[++j];
        add(answer, q, isDelegation(answer));
      } else if (q && header && header[2] && !/[?？]$/.test(header[2])) {
        add(option(q, header[2]), q);
      } else {
        free.push(lines[j]);
      }
    }
    const remaining = questions.filter(q => !answered.has(q));
    const asksDefault = free.some(line => parts(line).some(isDelegation));
    const selected = free.filter(line => !isDelegation(line));
    for (const line of selected) {
      const exact = remaining.filter(q => q.options.includes(line));
      const q = exact.length === 1 ? exact[0] :
        (questions.length === 1 && !answered.size && selected.length === 1 && !/[?？]$/.test(line) ? questions[0] : undefined);
      if (q) add(q.options.includes(line) ? line : option(q, line), q);
      else add(line);
    }
    if (asksDefault) {
      for (const q of remaining) if (!answered.has(q)) add("由你决定", q, true);
      add("仅尚未回答的细节由你决定", undefined, true);
    }
  });
  return facts;
}

function isDelegation(text: string) {
  const t = key(text);
  return /^(?:其余|剩下|其他|未答|余下|其它|全部|细节)?(?:未答的|的)?(?:问题|部分|细节)?(?:都|全部)?(?:请|交给|由)?(?:你|自行|自己)?(?:帮我|来|自己)?(?:决定|安排|做主|选择|推荐方案|默认方案|看着办|定|随意|都可以|都行|随便)(?:吧|即可|好了)?$/.test(t);
}

export const priorities = `decisions 是本产品按轮次记录的用户原话与已选答案。explicit 是用户明确指定，rejected 是明确排除，delegated 仅允许你补足未回答项，superseded 不再使用。同一项最新明确回答覆盖早先回答和默认假设。用户没有更改的回答继续有效。问题文字和未选选项不能当作用户需求。禁止把已确认内容重新当问题，即使换个说法也不行。排除项写进范围外，不可作为功能或验收目标。出现真正矛盾只问矛盾部分。
界面每题只能选择一个回答，支持自填。询问一个字段的类别或状态时，每个选项必须是一整套可用的取值方案，不能拆成需要多选的单个值。`;

export function delegatedDefaults(facts: Decision[]) {
  const latest = facts.at(-1)?.turn;
  if (!facts.some(f => f.turn === latest && f.status === "delegated" && !f.question)) return false;
  return !facts.some(f => f.turn === latest && /先问我|请先问|请追问|先讨论|有冲突/.test(f.answer));
}

export const resolveDefaults = "用户已经授权补足细节。对难度、布局、配色、名称、操作细节等采用合理默认值并说明。除非缺少产品目标、存在冲突或要求超出平台能力，本轮必须结束追问，questions 和 openQuestions 为空，输出完整可供用户审核的内容，不能代替用户确认。";

export function unnecessaryQuestion(questions: Question[], facts: Decision[]) {
  if (repeated(questions, facts)) return "请沿用已经回答的决定，不要重复询问同一问题。";
  if (delegatedDefaults(facts) && questions.some(q =>
    /难度|节奏|通关判定|主题色|配色|背景色|风格|尺寸|字号|布局|动效|默认值|命名|字体/.test(q.question) &&
    !/冲突|不支持|无法|不能/.test(q.question))) return resolveDefaults;
  return "";
}

export function repeated(questions: Question[], facts: Decision[]) {
  const open = facts.filter(f => f.status !== "superseded");
  return questions.some(q => open.some(f => matches(f, q)) ||
    (topic(q.question) === "categories" && open.some(f =>
      /(?:分类|类别|类目)(?:为|是|包括|有|按|设为|分为|[:：])[^，。]{1,50}[、与和及/]/.test(f.answer))) ||
    (topic(q.question) === "color" && open.some(f => /(?:主题色|配色|主色调|主色)(?:用|改成|为|是|选|[:：])\S+/.test(f.answer))));
}

type Kind = DesignBrief["kind"];

// Return a hint only for unambiguous requests. The model owns all other classification.
export function taskKind(input: string): "data" | "tool" | undefined {
  const tasks = positive(input).join("，");
  if (/^(?:做|开发|创建|生成|设计)?(?:一个|一款)?[^，]{0,30}(?:网站|官网|作品集|小游戏|单机游戏)/.test(tasks)) return;
  const record = /(?:记录|登记|台账|清单|条目|表单|档案|数据管理|库存|增删改查|数据库)/.test(tasks);
  const write = /新增|新建|保存|登记|录入|添加|写入|创建记录/.test(tasks);
  const edit = /编辑|修改|删除|查询|搜索|查找|检索|改查/.test(tasks);
  const durable = /持久化|(?:刷新|重启|下次打开).{0,12}(?:保留|还在|仍在|保存|可查|恢复|不丢|仍可|留存|不消失)|保存到数据库/.test(tasks);
  if (/增删改查|数据管理系统|记录管理|登记系统|登记表|台账/.test(tasks) ||
      (record && (durable || (write && edit))) || (durable && write && edit)) return "data";
  if (!record && !durable && /换算|计算器|分摊|计算工具/.test(tasks) && !/网站|游戏|作品集/.test(tasks)) return "tool";
}

export function capabilityProblem(kind: Kind, input: string) {
  const text = positive(input).join("，");
  if (/localStorage|sessionStorage|indexedDB|浏览器本地存储|保存到本地/i.test(text))
    return "当前应用不使用浏览器本地存储。数据应用依靠平台服务端保存，Web 应用只保留本次页面内状态。";
  if (/下载|导出(?:为|成|到)?(?:文件|图片|表格|数据|报告|[a-z]{2,5}\b)|文件导出/i.test(text))
    return "当前应用不能下载或导出文件，请确认是否仅在页面展示结果。";
  if (kind !== "data" && /持久化|本地存储|存入数据库|(?:刷新|重新打开|下次访问).{0,10}(?:保留|保存|恢复|还在|不丢|仍可|仍在)/.test(text))
    return "当前 Web 应用只保留页面内状态。请确认是否仅在本次打开期间使用，或改为独立的数据登记应用。";
  if (kind === "data" && /自动(?:计算|扣减|更新(?:库存|余额|字段|状态)|关联|汇总金额|回填|联动|同步|累加)|跨(?:模块|表|访客|用户).{0,8}(?:联动|汇总|同步|关联|共享)|联表|级联(?:更新|删除)|外键|(?:多表|模块间|双向)联动/.test(text))
    return "数据应用支持分别维护记录，暂不支持跨表自动联动、计算字段或多用户共享。请确认是否改为手工维护。";
}

export function briefContent(b: DesignBrief) {
  return [b.title, b.goal, ...b.features, b.design, ...b.constraints, ...b.assumptions, ...b.acceptanceCriteria].join("\n");
}

export function consistencyIssue(kind: Kind, content: string, facts: Decision[], newProject: boolean, brief?: DesignBrief) {
  const active = facts.filter(f => f.status !== "superseded" && f.status !== "delegated");
  const requested = active.map(f => f.answer).join("\n");
  const expected = newProject && taskKind(requested);
  if (expected && kind !== expected) return "应用类型应为 " + expected + "，请重新核对记录管理与一次性计算的区别。";
  const problem = capabilityProblem(kind, content);
  if (problem) return problem;
  const yes = positive(content).join("，");
  // Only check literal commitments (colors and short lists), leaving prose to the model.
  for (const f of active.filter(f => f.status === "explicit")) {
    if (topic(f.question ?? "") === "categories" && /^[\p{L}\d]{1,12}(?:[、/][\p{L}\d]{1,12}){1,7}$/u.test(f.answer)) {
      const options = f.answer.split(/[、/]/);
      const features = brief ? brief.features.join("\n") : yes;
      if (options.some(value => !features.includes(value)) ||
          brief?.assumptions.some(s => options.every(value => s.includes(value))))
        return "请在功能说明中列全用户已选的分类，不能放入默认假设。";
    }
    if (topic(f.question ?? "") === "color" && /^(?:#[\dA-Fa-f]{6}|[\u4e00-\u9fff]{1,5}色)$/.test(f.answer) &&
        !key(yes).includes(key(f.answer).replace(/色$/, "")))
      return "请保留用户明确选择的主色。";
  }
  const clauses = active.flatMap(f => parts(f.answer));
  for (const [i, clause] of clauses.entries()) {
    if (!negative.test(clause)) continue;
    const name = clause.replace(negative, "").replace(/^(?:再|任何|实现|加入|增加|显示|使用|提供|包含|保留|添加|启用|接入|支持|做|有)+/, "").replace(/功能$/, "");
    if (name.length < 2 || name.length > 30 || clauses.slice(i + 1).some(c => !negative.test(c) && c.includes(name))) continue;
    if (yes.includes(name)) return "方案仍包含明确被用户排除的内容，请检查功能、假设与验收条件。";
  }
  return "";
}
