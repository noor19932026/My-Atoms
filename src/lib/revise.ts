import { z } from "zod";
import { chatJson, llmEnabled } from "./llm";
import { planIteration, planSpec } from "./planner";
import type { Collection, Field, FieldType, Page, Spec } from "./types";

// ─────────────────────────────────────────────────────────────
// 让模型只产出「结构」，不产出「代码」：
//   LLM → Spec(JSON) → 确定性生成器 → 经过编译检查的代码
//
// 模型输出天然不稳定（会把 date 写成 datetime、把字段名写成中文），
// 所以这里做两段式：**宽容解析**（几乎不 reject）+ **强清洗**（归一化到安全值）。
// 这样既不会因为小瑕疵整单失败，也不会把脏数据写进代码。
// ─────────────────────────────────────────────────────────────

const FieldSchema = z.object({
  name: z.string().optional(),
  label: z.string().optional(),
  type: z.string().optional(),
  required: z.union([z.boolean(), z.string()]).optional(),
  options: z.array(z.union([z.string(), z.number()])).optional(),
});

const CollectionSchema = z.object({
  name: z.string().optional(),
  label: z.string().optional(),
  fields: z.array(FieldSchema).default([]),
});

const PlanSchema = z.object({
  appName: z.string().optional(),
  tagline: z.string().optional(),
  accent: z.string().optional(),
  collections: z.array(CollectionSchema).default([]),
  reply: z.string().optional(),
});

const TYPE_ALIASES: Record<string, FieldType> = {
  text: "text",
  string: "text",
  input: "text",
  url: "text",
  email: "text",
  phone: "text",
  tel: "text",
  textarea: "textarea",
  longtext: "textarea",
  long_text: "textarea",
  richtext: "textarea",
  rich_text: "textarea",
  number: "number",
  integer: "number",
  int: "number",
  float: "number",
  decimal: "number",
  currency: "number",
  money: "number",
  price: "number",
  date: "date",
  datetime: "date",
  date_time: "date",
  timestamp: "date",
  time: "date",
  select: "select",
  enum: "select",
  radio: "select",
  dropdown: "select",
  option: "select",
  boolean: "boolean",
  bool: "boolean",
  checkbox: "boolean",
  switch: "boolean",
};

function normalizeType(raw?: string, hasOptions = false): FieldType {
  const key = String(raw ?? "")
    .toLowerCase()
    .replace(/[\s-]/g, "_");
  if (TYPE_ALIASES[key]) return TYPE_ALIASES[key];
  if (hasOptions) return "select";
  return "text";
}

const IDENT = /^[a-z][a-zA-Z0-9_]{0,23}$/;
const COL_IDENT = /^[a-z][a-z0-9_]{0,23}$/;

function toIdent(raw: string, fallback: string, style: "camel" | "snake", used: Set<string>): string {
  let n = String(raw ?? "").trim();

  if (style === "snake") {
    n = n
      .replace(/([a-z])([A-Z])/g, "$1_$2")
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^[^a-z]+/, "")
      .replace(/_+$/, "");
    if (!n) n = fallback;
    n = n.slice(0, 24);
    let out = n;
    let k = 2;
    while (used.has(out)) out = `${n.slice(0, 20)}_${k++}`;
    used.add(out);
    return COL_IDENT.test(out) ? out : fallback;
  }

  const ascii = n.replace(/[^a-zA-Z0-9_]/g, "");
  n = ascii ? ascii[0].toLowerCase() + ascii.slice(1) : fallback;
  n = n.replace(/^[^a-z]+/, "") || fallback;
  n = n.slice(0, 24);
  let out = n;
  let k = 2;
  while (used.has(out)) out = `${n.slice(0, 20)}${k++}`;
  used.add(out);
  return IDENT.test(out) ? out : fallback;
}

function buildPages(cols: Collection[]): Page[] {
  return [
    { id: "dashboard", title: "总览", kind: "dashboard", icon: "◫" },
    ...cols.map((c) => ({
      id: c.name,
      title: c.label,
      kind: "list" as const,
      collection: c.name,
      icon: "▤",
    })),
  ];
}

/** 兜底清洗：模型偶尔给重复名、缺 options、非法标识符，这里统一修正 */
function sanitize(input: z.infer<typeof PlanSchema>, fallbackName: string): Spec {
  const usedCols = new Set<string>();
  const collections: Collection[] = [];
  const rawCols = (input.collections ?? []).slice(0, 4);

  rawCols.forEach((c, ci) => {
    const label = String(c.label ?? c.name ?? `模块${ci + 1}`).slice(0, 20) || `模块${ci + 1}`;
    const usedFields = new Set<string>();
    const fields: Field[] = [];

    (c.fields ?? []).forEach((f, fi) => {
      const hasOptions = Array.isArray(f.options) && f.options.length >= 2;
      const type = normalizeType(f.type, hasOptions);
      const fieldLabel = String(f.label ?? f.name ?? `字段${fi + 1}`).slice(0, 20) || `字段${fi + 1}`;
      const name = toIdent(String(f.name ?? fieldLabel), `field${fi + 1}`, "camel", usedFields);

      const field: Field = { name, label: fieldLabel, type };
      if (f.required === true || f.required === "true") field.required = true;

      if (type === "select") {
        const opts = (f.options ?? [])
          .map((o) => String(o).trim())
          .filter(Boolean)
          .slice(0, 8);
        if (opts.length >= 2) field.options = opts;
        else field.type = "text"; // 没有选项的 select 退化成文本，避免出现假选项
      }
      fields.push(field);
    });

    if (fields.length === 0) return;

    const name = toIdent(String(c.name ?? label), `col${ci + 1}`, "snake", usedCols);
    collections.push({ name, label, fields: fields.slice(0, 8) });
  });

  if (collections.length === 0) throw new Error("模型没有给出可用的数据集合");

  const accent = /^#[0-9a-fA-F]{6}$/.test(String(input.accent ?? ""))
    ? String(input.accent)
    : "#6d5efc";

  const appName = String(input.appName ?? fallbackName).trim().slice(0, 24) || fallbackName;
  const tagline = String(input.tagline ?? "由一句话生成的可用后台").trim().slice(0, 40);

  return { appName, tagline, accent, collections, pages: buildPages(collections) };
}

export interface PlanResult {
  spec: Spec;
  reply: string;
  source: "llm" | "rules";
}

/** 模型有时会漏掉 reply，这里按 Spec 前后差异自动补一句人话 */
export function diffSummary(before: Spec, after: Spec): string {
  const parts: string[] = [];
  const beforeMap = new Map(before.collections.map((c) => [c.name, c]));

  for (const c of after.collections) {
    const old = beforeMap.get(c.name);
    if (!old) {
      parts.push(`新增「${c.label}」模块`);
      continue;
    }
    const oldFields = new Set(old.fields.map((f) => f.name));
    const newFields = new Set(c.fields.map((f) => f.name));
    const added = c.fields.filter((f) => !oldFields.has(f.name)).map((f) => f.label);
    const removed = old.fields.filter((f) => !newFields.has(f.name)).map((f) => f.label);
    if (added.length) parts.push(`${c.label}新增 ${added.join("、")}`);
    if (removed.length) parts.push(`${c.label}删除 ${removed.join("、")}`);

    const oldBy = new Map(old.fields.map((f) => [f.name, f]));
    for (const f of c.fields) {
      const prev = oldBy.get(f.name);
      if (!prev) continue;
      if (prev.label !== f.label) parts.push(`${c.label}的「${prev.label}」改名为「${f.label}」`);
      if (!!prev.required !== !!f.required) parts.push(`${c.label}的「${f.label}」改为${f.required ? "必填" : "选填"}`);
      const a = (prev.options ?? []).join("|");
      const b = (f.options ?? []).join("|");
      if (a !== b) {
        parts.push(
          `${c.label}的「${f.label}」改为 ${f.options?.length ? f.options.join("/") : "自由输入"}`,
        );
      } else if (prev.type !== f.type) {
        parts.push(`${c.label}的「${f.label}」类型改为 ${f.type}`);
      }
    }
  }

  for (const old of before.collections) {
    if (!after.collections.some((c) => c.name === old.name)) parts.push(`移除「${old.label}」模块`);
  }
  if (before.appName !== after.appName) parts.push(`改名为「${after.appName}」`);
  if (before.tagline !== after.tagline) parts.push("更新了应用简介");
  if (before.accent !== after.accent) parts.push("主题色改为 " + after.accent);

  return parts.length ? parts.join("；") : "方案已更新";
}

const SYSTEM_PLAN = `你是一名产品经理，把用户的一句话需求翻译成「应用结构方案 Spec」。
只输出一个 JSON 对象，不要输出代码、不要输出 Markdown、不要输出多余解释。

JSON 结构：
{
  "appName": "应用名，6~12个字",
  "tagline": "一句话副标题，<=16字",
  "accent": "#7c5cff 形式的主色",
  "collections": [
    {
      "name": "snake_case 集合标识",
      "label": "中文集合名",
      "fields": [
        { "name": "lowerCamelCase", "label": "中文字段名", "type": "text|textarea|number|date|select|boolean", "required": true, "options": ["仅 select 需要"] }
      ]
    }
  ],
  "reply": "对用户说的一句话，<=30字"
}

约束：
- collections 1~4 个；每个集合 3~8 个字段；字段总数尽量精简
- 集合 name 用 snake_case；字段 name 用 lowerCamelCase；两者都必须唯一
- type 只能取 text / textarea / number / date / select / boolean（日期一律用 date）
- type=select 必须给 2~8 个 options；金额/数量用 number；状态用 select
- 必须具备真实业务含义，不要出现 foo/bar/示例 之类的占位`;

const SYSTEM_REVISE = `你是一名产品经理，负责在「现有 Spec」上按用户指令做修改。
只输出一个 JSON 对象，结构与输入完全相同，不要输出代码或 Markdown。

修改规则（严格遵守）：
1. 用户没有提到的集合和字段，必须原样保留（名称、顺序、类型、options 都不动）
2. 新增字段追加到对应集合的末尾；新增集合追加到数组末尾
3. 只有用户明确说"删除/去掉/不要"时，才删除对应集合或字段
4. 只是改名/换色/调整文案时，只改对应字段
5. 返回完整的新 Spec，不是 diff
6. reply 用一句话说明你具体改了什么（<=30字）

结构约束：collections 1~4 个；每个集合 3~8 个字段；select 必须有 options；
type 只能取 text / textarea / number / date / select / boolean。`;

/** 首次生成：模型规划，失败退回预设 */
export async function planWithLlm(prompt: string): Promise<PlanResult> {
  const fallbackName = "我的应用";
  if (!llmEnabled()) {
    return {
      spec: planSpec(prompt, null),
      reply: "已根据需求规划好数据模型和页面。",
      source: "rules",
    };
  }
  try {
    const raw = await chatJson({ system: SYSTEM_PLAN, user: `需求：${prompt}` });
    const parsed = PlanSchema.parse(raw);
    return { spec: sanitize(parsed, fallbackName), reply: parsed.reply?.trim() || "方案已生成", source: "llm" };
  } catch {
    console.warn("[plan] 模型规划失败，退回预设");
    return {
      spec: planSpec(prompt, null),
      reply: "已根据需求规划好数据模型和页面。",
      source: "rules",
    };
  }
}

/** 对话迭代：模型在现有 Spec 上修改，失败退回规则匹配 */
export async function reviseWithLlm(current: Spec, instruction: string): Promise<PlanResult> {
  if (!llmEnabled()) {
    return {
      spec: planIteration(instruction, current),
      reply: "已按你的要求调整方案。",
      source: "rules",
    };
  }
  try {
    const raw = await chatJson({
      system: SYSTEM_REVISE,
      user: `当前 Spec：\n${JSON.stringify(
        {
          appName: current.appName,
          tagline: current.tagline,
          accent: current.accent,
          collections: current.collections,
        },
        null,
        2,
      )}\n\n用户指令：${instruction}`,
    });
    const parsed = PlanSchema.parse(raw);
    const spec = sanitize(parsed, current.appName);
    const reply =
      parsed.reply && parsed.reply.trim() && parsed.reply !== "方案已更新"
        ? parsed.reply.trim()
        : diffSummary(current, spec);
    return { spec, reply, source: "llm" };
  } catch {
    console.warn("[revise] 模型修改失败，退回规则");
    return {
      spec: planIteration(instruction, current),
      reply: "已按你的要求调整方案。",
      source: "rules",
    };
  }
}
