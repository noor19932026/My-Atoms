import type { Collection, Spec } from "./types";

// ─────────────────────────────────────────────────────────────
// PM 阶段：把一句自然语言收敛成结构化 Spec
// 这里是"离线确定性规划器"。接入真实模型时实现同一个签名即可替换。
// ─────────────────────────────────────────────────────────────

const ACCENTS = ["#6d5efc", "#0f9d8f", "#e0653a", "#2f6fed", "#c2410c", "#7c3aed"];

interface Preset {
  keys: RegExp;
  name: string;
  tagline: string;
  collections: Collection[];
}

const f = (
  name: string,
  label: string,
  type: Collection["fields"][number]["type"] = "text",
  extra: Partial<Collection["fields"][number]> = {},
) => ({ name, label, type, ...extra });

const PRESETS: Preset[] = [
  {
    keys: /预约|预定|排课|健身房|健身|诊所|牙科|美容|美发|理发|瑜伽|场馆|会议室/,
    name: "预约管理",
    tagline: "排期、预约与到店全流程",
    collections: [
      {
        name: "bookings",
        label: "预约记录",
        fields: [
          f("customer", "客户姓名", "text", { required: true }),
          f("phone", "联系电话", "text"),
          f("service", "预约项目", "select", {
            options: ["基础服务", "进阶服务", "深度服务"],
            required: true,
          }),
          f("date", "预约日期", "date", { required: true }),
          f("status", "状态", "select", { options: ["待确认", "已确认", "已完成", "已取消"] }),
          f("note", "备注", "textarea"),
        ],
      },
      {
        name: "members",
        label: "会员",
        fields: [
          f("name", "姓名", "text", { required: true }),
          f("phone", "手机号", "text"),
          f("level", "等级", "select", { options: ["普通", "银卡", "金卡"] }),
          f("balance", "余额", "number"),
        ],
      },
    ],
  },
  {
    keys: /任务|待办|todo|看板|kanban|项目协作|敏捷|sprint/,
    name: "任务协作",
    tagline: "让每件事都有归属和进度",
    collections: [
      {
        name: "tasks",
        label: "任务",
        fields: [
          f("title", "任务标题", "text", { required: true }),
          f("owner", "负责人", "text"),
          f("priority", "优先级", "select", { options: ["低", "中", "高", "紧急"] }),
          f("due", "截止日期", "date"),
          f("done", "已完成", "boolean"),
          f("note", "描述", "textarea"),
        ],
      },
    ],
  },
  {
    keys: /客户|crm|销售|线索|lead|商机|跟进/,
    name: "客户管理",
    tagline: "线索到成交的完整链路",
    collections: [
      {
        name: "leads",
        label: "客户线索",
        fields: [
          f("company", "公司名称", "text", { required: true }),
          f("contact", "联系人", "text"),
          f("phone", "联系方式", "text"),
          f("stage", "阶段", "select", { options: ["新线索", "已联系", "已报价", "已成交", "已流失"] }),
          f("amount", "预估金额", "number"),
          f("note", "跟进记录", "textarea"),
        ],
      },
    ],
  },
  {
    keys: /电商|商品|订单|商城|shop|store|库存|下单|购物/,
    name: "商品与订单",
    tagline: "商品、库存与订单一体化",
    collections: [
      {
        name: "products",
        label: "商品",
        fields: [
          f("name", "商品名称", "text", { required: true }),
          f("sku", "SKU", "text"),
          f("price", "售价", "number", { required: true }),
          f("stock", "库存", "number"),
          f("status", "状态", "select", { options: ["在售", "售罄", "下架"] }),
        ],
      },
      {
        name: "orders",
        label: "订单",
        fields: [
          f("customer", "买家", "text", { required: true }),
          f("product", "商品", "text"),
          f("qty", "数量", "number"),
          f("amount", "金额", "number"),
          f("status", "状态", "select", { options: ["待付款", "已付款", "已发货", "已完成"] }),
        ],
      },
    ],
  },
  {
    keys: /博客|文章|内容|blog|post|专栏|资讯|新媒体/,
    name: "内容管理",
    tagline: "创作、审核与发布",
    collections: [
      {
        name: "posts",
        label: "文章",
        fields: [
          f("title", "标题", "text", { required: true }),
          f("author", "作者", "text"),
          f("category", "分类", "select", { options: ["产品", "技术", "运营", "生活"] }),
          f("status", "状态", "select", { options: ["草稿", "待审核", "已发布"] }),
          f("summary", "摘要", "textarea"),
        ],
      },
    ],
  },
  {
    keys: /课程|学习|教育|培训|学生|course|student|作业|考试/,
    name: "课程管理",
    tagline: "课程、学员与学习进度",
    collections: [
      {
        name: "courses",
        label: "课程",
        fields: [
          f("title", "课程名称", "text", { required: true }),
          f("teacher", "讲师", "text"),
          f("hours", "课时", "number"),
          f("level", "难度", "select", { options: ["入门", "进阶", "高级"] }),
        ],
      },
      {
        name: "students",
        label: "学员",
        fields: [
          f("name", "姓名", "text", { required: true }),
          f("phone", "联系方式", "text"),
          f("course", "报名课程", "text"),
          f("paid", "已缴费", "boolean"),
        ],
      },
    ],
  },
  {
    keys: /招聘|简历|面试|候选人|hr|人才|岗位/,
    name: "招聘管理",
    tagline: "从简历到 offer",
    collections: [
      {
        name: "candidates",
        label: "候选人",
        fields: [
          f("name", "姓名", "text", { required: true }),
          f("role", "应聘岗位", "text", { required: true }),
          f("stage", "阶段", "select", { options: ["待筛选", "初面", "复面", "已发 offer", "已入职", "已淘汰"] }),
          f("years", "工作年限", "number"),
          f("note", "评价", "textarea"),
        ],
      },
    ],
  },
  {
    keys: /记账|账单|财务|报销|收支|预算|expense|finance/,
    name: "收支记账",
    tagline: "每一笔都清楚",
    collections: [
      {
        name: "transactions",
        label: "收支记录",
        fields: [
          f("title", "事项", "text", { required: true }),
          f("type", "类型", "select", { options: ["收入", "支出"] }),
          f("category", "分类", "select", { options: ["餐饮", "交通", "房租", "工资", "其他"] }),
          f("amount", "金额", "number", { required: true }),
          f("date", "日期", "date"),
        ],
      },
    ],
  },
];

function extractAppName(prompt: string): string {
  const cleaned = prompt.replace(/\s+/g, " ").trim();
  const m =
    cleaned.match(/(?:做一个|帮我做|帮我搭建|创建|开发|设计|想要|我想做|我要做)(.{2,20}?)(?:系统|应用|网站|平台|工具|小程序|App|app|demo|网页)/) ||
    cleaned.match(/(.{2,14}?)(?:系统|管理后台|应用|平台|网站)/);
  if (m) return m[1].replace(/[，,。.、]/g, "").trim();
  if (cleaned.length <= 16) return cleaned.replace(/[，,。.]/g, "");
  return "我的应用";
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

const GENERIC: Collection[] = [
  {
    name: "items",
    label: "记录",
    fields: [
      f("title", "名称", "text", { required: true }),
      f("category", "分类", "select", { options: ["默认", "重要", "其他"] }),
      f("amount", "数量", "number"),
      f("date", "日期", "date"),
      f("note", "备注", "textarea"),
    ],
  },
];

export function planSpec(prompt: string, existing?: Spec | null): Spec {
  const preset = PRESETS.find((p) => p.keys.test(prompt));
  const name = preset ? preset.name : extractAppName(prompt);
  const collections = preset ? preset.collections : GENERIC;

  const pages = [
    { id: "dashboard", title: "总览", kind: "dashboard" as const, icon: "◫" },
    ...collections.map((c) => ({
      id: c.name,
      title: c.label,
      kind: "list" as const,
      collection: c.name,
      icon: "▤",
    })),
  ];

  return {
    appName: existing?.appName ?? name,
    tagline: preset ? preset.tagline : "由一句话生成的可用后台",
    accent: existing?.accent ?? ACCENTS[hash(prompt) % ACCENTS.length],
    collections,
    pages,
  };
}

export function targets(prompt: string, current: Spec) {
  // 新标题或新增字段的名称可能与现有模块同名，不应被识别为编辑目标。
  const text = prompt.toLowerCase()
    .replace(/(?:应用|项目|系统)(?:名称|名字|名|标题)?(?:改叫|改名为|改成|改为|叫)[^，。；,\n]*/g, "")
    .replace(/(?:新增|增加|添加|加上|加)(?:一个|个)?[^，。；,\n]{1,24}?(?:字段|列)/g, "");
  return current.collections.filter(c => {
    const aliases = [c.name, c.label, c.label.replace(/(记录|管理|列表|档案|信息|登记|明细|表)$/, "")];
    return aliases.some(a => a.length >= 2 && text.includes(a.toLowerCase()));
  });
}

export function requestedField(prompt: string) {
  const match = prompt.match(/(?:新增|增加|添加|加上|加)(?:一个|一列|个)?\s*(?:可选的?|选填的?|必填的?)?[「“"']?([^，。,\n「」“”"'！？?]{1,16}?)[」”"']?(?:字段|列|属性|[，。,！]|$)/);
  if (!match || /模块|页面|表格|集合|导航/.test(match[1])) return "";
  return match[1].trim().replace(/^(?:可选的?|选填的?|必填的?)/, "");
}

const COLORS: Record<string, string> = {
  绿: "#11805c", 蓝: "#2664db", 红: "#c8384c", 紫: "#7254cb", 黑: "#22262f",
  橙: "#c45615", 粉: "#c33179", 青: "#007e89", 黄: "#a66a07",
};

export function planIteration(prompt: string, current: Spec): Spec {
  const clauses = prompt.split(/[，。；;]|同时|然后/).map(s => s.trim()).filter(Boolean);
  if (clauses.length > 1 && targets(prompt, current).length > 1) {
    // 各分句按模块名独立定位。不能明确归属的分句不跨模块猜测。
    return clauses.reduce((spec, clause) => planIteration(clause, spec), current);
  }
  const next = structuredClone(current);
  const named = targets(prompt, next);
  const byField = next.collections.filter(c => c.fields.some(f => prompt.includes(f.label)));
  const target = named.length === 1 ? named[0] : next.collections.length === 1 ? next.collections[0] :
    !named.length && byField.length === 1 ? byField[0] : null;
  if (target) {
    for (const part of prompt.split(/，|,|。|并且|并|同时|然后/)) {
      const matched = target.fields.filter(field => part.includes(field.label));
      if (/(?:删除|移除|去掉|删掉)/.test(part) && !/不(?:要|能)?(?:删除|移除|去掉|删掉)|保留/.test(part)) {
        if (matched.length < target.fields.length) target.fields = target.fields.filter(f => !matched.includes(f));
        continue;
      }
      if (!/改为|设为|改成|改名|设置为|调整为/.test(part)) continue;
      for (const field of matched) {
        if (/选填|可选|非必填/.test(part)) delete field.required;
        else if (/必填/.test(part)) field.required = true;
        const type = part.match(/(?:改为|改成|设为|调整为)(数字|文本|日期|布尔)/)?.[1];
        if (type) {
          field.type = type === "数字" ? "number" : type === "日期" ? "date" : type === "布尔" ? "boolean" : "text";
          delete field.options;
        }
        const renamed = part.match(/改名(?:为|成)?[「“"']?([^」”"'，。]{1,20})/)?.[1]?.trim();
        if (renamed && !target.fields.some(f => f.label === renamed)) field.label = renamed;
        const choices = part.match(/选项(?:改为|改成|设为)(.+)/)?.[1]?.split(/[、/]/).map(s => s.trim()).filter(Boolean);
        if (choices && new Set(choices).size >= 2 && choices.length <= 8) {
          field.type = "select";
          field.options = [...new Set(choices)];
        }
      }
    }
  }
  const label = requestedField(prompt);
  if (target && label && target.fields.length < 8 && !target.fields.some(f => f.label === label)) {
    const options = prompt.match(/(?:选项|可选值|选项为|可选值为)[为是：:\s]*([^。\n]+)/)?.[1]
      ?.split(/[、,，/]/).map(s => s.trim()).filter(Boolean).slice(0, 8);
    const type = options && options.length > 1 ? "select" : /金额|数量|人数|价格|温度|分数|数字/.test(label)
      ? "number" : /日期|生日/.test(label) ? "date" : /备注|说明/.test(label) ? "textarea" : "text";
    // 删除后再新增不能让新字段读到不同历史字段的值。
    const name = "extra" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    target.fields.push({
      name, label, type,
      ...(/必填/.test(prompt) ? { required: true } : {}),
      ...(type === "select" ? { options } : {}),
    });
  }
  const rename = prompt.match(/(?:改名|应用名(?:字)?改|标题改)(?:为|成|叫)?[「“"']?([^」”"'，。\n]{2,20})/);
  if (rename && (!byField.length || /应用名|标题改/.test(prompt))) next.appName = rename[1].trim();
  if (/配色|主色|主题|颜色|换成.{1,3}色/.test(prompt)) {
    const hex = prompt.match(/#[0-9a-fA-F]{6}\b/);
    const color = prompt.match(/([绿蓝红紫黑橙粉青黄])色/);
    if (hex) next.accent = hex[0];
    else if (color) next.accent = COLORS[color[1]];
  }
  return next;
}

export function specSummary(spec: Spec): string {
  return `${spec.appName} · ${spec.collections.length} 个数据集合 · ${spec.pages.length} 个页面`;
}
