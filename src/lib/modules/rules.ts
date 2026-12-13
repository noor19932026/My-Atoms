import type { Conflict, Rule } from "../protection-types";
import type { CheckInput } from "../extensions/contracts";
import type { Collection, FieldType, Spec } from "../types";

const types: Record<FieldType, string> = {
  text: "文本", textarea: "长文本", number: "数字", boolean: "布尔", date: "日期", select: "单选",
};
const aliases: Record<string, FieldType> = {
  数字: "number", 数值: "number", 文本: "text", 字符串: "text", 日期: "date",
  布尔: "boolean", 布尔值: "boolean", 单选: "select", 下拉框: "select", 长文本: "textarea", 多行文本: "textarea",
};
const normalize = (s: string) => s.replace(/[\s「」“”"'【】《》]/g, "").toLowerCase();

function ambiguous(groups: Collection[]): never {
  const choices = [...new Set(groups.map(c => c.label))];
  throw Object.assign(new Error("保护目标不明确，请指定模块（" + choices.join("、") + "）和字段。"), { choices });
}

function locate(text: string, spec: Spec, previous?: Collection) {
  // 先精确匹配带模块前缀的字段，避免把“会员手机号”误当成整个会员模块。
  const names = spec.collections.flatMap(c => {
    const label = normalize(c.label);
    const short = label.replace(/(记录|管理|档案|信息|列表|登记|明细|表)$/, "");
    return [label, normalize(c.name), short].filter(Boolean).map(name => ({ c, name }));
  }).sort((a, b) => b.name.length - a.name.length);
  const named = names.find(n => text.startsWith(n.name));
  const moduleOnly = /(?:模块|集合)$/.test(text);
  const rest = named ? text.slice(named.name.length).replace(/^(?:管理)?(?:模块|集合)?(?:中|里)?的?/, "") : text;
  const field = rest.replace(/字段$/, "");
  if (named && !rest && !text.endsWith("字段")) return { c: named.c, f: undefined };
  const exact = (c: Collection, value: string) => c.fields.filter(f =>
    normalize(f.label) === value || normalize(f.name) === value);
  const matches = (named ? [named.c] : spec.collections).flatMap(c =>
    exact(c, field).map(f => ({ c, f })));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    const scoped = matches.filter(m => !named && m.c === previous);
    if (scoped.length === 1) return scoped[0];
    ambiguous(matches.map(m => m.c));
  }
  if (moduleOnly || !field) throw new Error("未找到要保护的模块，请确认模块名。");
  throw new Error("未找到要保护的字段“" + field + "”，请先创建该字段或核对名称。");
}

function fieldType(value: string): FieldType {
  if (Object.hasOwn(aliases, value)) return aliases[value];
  if (Object.hasOwn(types, value)) return value as FieldType;
  throw new Error("未识别要保护的字段类型，请使用文本、长文本、数字、日期、布尔或单选。");
}

export function parseRules(prompt: string, spec: Spec): Rule[] | null {
  const input = normalize(prompt).replace(/[。！!]+$/, "");
  if (!input || /[?？]|^(?:查看|列出|如何|怎么|为什么|取消|解除|移除保护)|(?:吗|有哪些|是什么)$/.test(input)) return null;
  if (!/保留|锁定|保护|不得删除|不能删除|不要删除|不允许删除|不可删除|必须|保持必填|不能为空/.test(input)) return null;
  // “给会员增加必填字段”等普通编辑不得进入规则保存流程。
  if (/^(?:新增|增加|添加|给.+?加|删除|去掉|移除|修改)(?!保护规则)/.test(input)
    || /^(?:请)?(?:把|将)[^，,。；;]+(?:删掉|删除|去掉|移除)[，,。；;]只保留/.test(input)) return null;
  const clauses = input.replace(/^(?:请)?(?:新增|添加|设置|增加)?保护规则[：:]?/, "")
    .split(/[，,。；;、]|并且|同时|以及|并(?=保留|保护|锁定)/).filter(Boolean);
  const rules: Rule[] = [];
  let previous: Collection | undefined;
  for (const clause of clauses) {
    let target = clause.replace(/^(?:请|帮我|以后|始终|一直|必须|要|将|把|让)+/, "");
    const required = /(?:必须|保持|始终|为|是|设为|设置为|要求)*必填(?:项|字段)?$|不能为空$/;
    const typed = /(?:字段)?(?:类型)?(?:必须|始终|保持)(?:保持)?(?:为|是|使用)?(.+)$/;
    const keep = /(?:必须|始终)?(?:保留|保护|锁定|不得删除|不能删除|不要删除|不允许删除|不可删除|必须存在)/;
    const explicit = keep.test(target);
    const typeMatch = target.match(typed);
    let kind: Rule["kind"] = "exists";
    let expected: FieldType | undefined;
    if (required.test(target)) {
      kind = "required";
      target = target.replace(required, "");
    } else if (typeMatch && !/^(?:存在|保留|保护|锁定)$/.test(typeMatch[1])) {
      kind = "type";
      expected = fieldType(typeMatch[1]);
      target = target.slice(0, typeMatch.index);
    } else if (!explicit) {
      throw new Error("无法识别保护条件，请说明要保留的模块、字段、类型或必填要求。");
    }
    target = target.replace(keep, "").replace(/^(?:把|将|对)/, "").replace(/的$/, "");
    if (!target) throw new Error("请指定要保护的模块或字段。");
    const { c, f } = locate(target, spec, previous);
    previous = c;
    if (!f && kind !== "exists") throw new Error("类型和必填规则需要指定具体字段。");
    const subject = c.label + (f ? " · " + f.label : "模块");
    if (kind === "required" && !f?.required) throw new Error(subject + " 当前为选填，请先改为必填再保护。");
    if (expected && f?.type !== expected) throw new Error(subject + " 当前不是" + types[expected] + "，请先修改类型。");
    if (rules.some(r => r.collection === c.name && r.field === f?.name && r.kind === kind)) continue;
    rules.push({
      id: "rule_" + (rules.length + 1), collection: c.name, ...(f && { field: f.name }), kind,
      ...(expected && { fieldType: expected }),
      label: expected ? subject + "必须为" + types[expected] : kind === "required" ? subject + "保持必填" : "保留" + subject,
    });
  }
  if (!rules.length) throw new Error("请指定要保护的内容。");
  return rules;
}

export function conflictsFor(spec: NonNullable<CheckInput["candidate"]>, rules: readonly Rule[]): Conflict[] {
  const conflicts: Conflict[] = [];
  for (const rule of rules) {
    const collection = spec.collections.find(c => c.name === rule.collection);
    const field = collection?.fields.find(f => f.name === rule.field);
    let message = "";
    if (!collection) message = "模块已移除";
    else if (rule.field && !field) message = "字段已移除";
    else if (rule.kind === "required" && !field?.required) message = "字段已改为选填";
    else if (rule.kind === "type" && (!rule.fieldType || field?.type !== rule.fieldType)) message = "字段类型不符合要求";
    if (message) conflicts.push({ ruleId: rule.id, message: rule.label + "，" + message + "。" });
  }
  return conflicts;
}

export function keepProtected(before: Spec, candidate: Spec, rules: Rule[]): Spec {
  if (conflictsFor(before, rules).length) throw new Error("原草稿不满足当前保护规则，请刷新后重试。");
  const next = structuredClone(candidate);
  const protectedIds = new Set(rules.map(r => r.collection));
  for (const [i, original] of before.collections.entries()) {
    if (!protectedIds.has(original.name)) continue;
    const group = next.collections.find(c => c.name === original.name);
    if (!group) {
      next.collections.splice(i, 0, structuredClone(original));
      for (const [j, page] of before.pages.entries()) {
        if (page.collection === original.name && !next.pages.some(p => p.id === page.id)) {
          next.pages.splice(j, 0, structuredClone(page));
        }
      }
      continue;
    }
    for (const [index, old] of original.fields.entries()) {
      const protect = rules.filter(r => r.collection === group.name && r.field === old.name);
      if (!protect.length) continue;
      const field = group.fields.find(f => f.name === old.name);
      if (!field) {
        group.fields.splice(index, 0, structuredClone(old));
        continue;
      }
      if (protect.some(r => r.kind === "required")) field.required = true;
      if (protect.some(r => r.kind === "type") && field.type !== old.type) {
        field.type = old.type;
        if (old.options) field.options = [...old.options];
        else delete field.options;
      }
    }
  }
  if (next.collections.length > 4 || next.collections.some(c => c.fields.length > 8)) {
    throw new Error("保留保护项后超过模块或字段上限，请调整方案。");
  }
  if (conflictsFor(next, rules).length) throw new Error("部分冲突仍未解决，请调整方案。");
  return next;
}
