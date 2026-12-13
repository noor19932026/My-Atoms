import type { Glyph } from "./StudioIcons";

export type Example = {
  kind?: "data";
  id: string; title: string; category: string; cover: string; headline: string;
  prompt: string; sections: string[]; rows: string[][]; columns: string[];
};

export const examples: Example[] = [
  {
    id: "shop", title: "素器 · 商品与订单", category: "电商", cover: "clay", headline: "Quiet\nObjects.",
    prompt: "做一个手作陶器商品库存与订单管理应用，记录商品名称、售价、库存和订单状态",
    sections: ["商品", "订单"], columns: ["商品名称", "售价", "库存"],
    rows: [["白釉细口瓶", "¥ 168", "18"], ["浅砂手工杯", "¥ 79", "23"], ["亚麻色陶盘", "¥ 139", "12"]],
  },
  {
    id: "leads", title: "Orbit 客户管理", category: "办公", cover: "orbit", headline: "Orbit\nStudio",
    prompt: "帮我做一个客户跟进 CRM，记录线索和成交金额",
    sections: ["客户线索"], columns: ["公司名称", "阶段", "预估金额"],
    rows: [["星图创意", "已报价", "¥ 15,000"], ["棱镜设计", "新线索", "¥ 8,000"], ["有枝科技", "已联系", "¥ 32,000"]],
  },
  {
    id: "gym", title: "Pace 运动预约", category: "生活", cover: "pace", headline: "MOVE\nFASTER",
    prompt: "做一个健身房预约系统，包含预约记录和会员管理",
    sections: ["预约记录", "会员"], columns: ["客户姓名", "预约项目", "状态"],
    rows: [["林晓", "核心训练", "已确认"], ["乔安", "力量训练", "已完成"], ["方林", "有氧训练", "待确认"]],
  },
  {
    id: "journal", title: "远野 · 旅行内容库", category: "内容", cover: "vista", headline: "Slow\nJourneys",
    prompt: "做一个旅行文章管理平台，记录内容标题、作者、分类、摘要和发布状态",
    sections: ["文章"], columns: ["标题", "作者", "状态"],
    rows: [["沿着山谷出发", "安妮", "草稿"], ["北方森林", "小野", "已发布"], ["追逐金色日落", "林宇", "审核中"]],
  },
  {
    id: "wallet", title: "我的收支账本", category: "生活", cover: "lemon", headline: "Every penny.",
    prompt: "做一个记账应用，记录每天的收入和支出",
    sections: ["收支记录"], columns: ["事项", "分类", "金额"],
    rows: [["午饭", "餐饮", "¥ 32"], ["地铁", "交通", "¥ 6"], ["书籍", "购物", "¥ 79"]],
  },
  {
    id: "learn", title: "橙子课堂", category: "教育", cover: "study", headline: "Open class",
    prompt: "做一个学习课程管理后台，管理课程和学员",
    sections: ["课程", "学员"], columns: ["课程名称", "讲师", "课时"],
    rows: [["平面构成", "夏老师", "12"], ["字体设计", "王老师", "8"], ["设计史", "陈老师", "10"]],
  },
  {
    id: "tasks", title: "Focus 任务协作", category: "办公", cover: "tasks", headline: "In progress",
    prompt: "做一个团队任务管理工具，记录任务、负责人、优先级和截止日期",
    sections: ["任务"], columns: ["任务标题", "负责人", "优先级"],
    rows: [["交互评审", "嘉一", "高"], ["测试方案", "江华", "中"], ["演示准备", "罗佳", "低"]],
  },
  {
    id: "hiring", title: "人才招聘看板", category: "办公", cover: "people", headline: "Good people",
    prompt: "做一个招聘候选人管理平台，记录姓名、职位、面试阶段和工作年限",
    sections: ["候选人"], columns: ["姓名", "应聘岗位", "阶段"],
    rows: [["张小文", "产品设计", "初面"], ["沈一", "项目经理", "待筛选"], ["木子", "前端开发", "复面"]],
  },
];

export const puzzle = {
  kind: "puzzle", id: "2048", category: "游戏", title: "2048 · 数字合并",
  prompt: "用方向键、WASD 或滑动棋盘移动方块。相同数字相遇时合并，试着拼出 2048。",
} as const;

export type Resource = Example | typeof puzzle;
export const demos: Resource[] = [puzzle, ...examples];

export const starters: { id: string; label: string; icon: Glyph }[] = [
  { id: "gym", label: "健身房预约", icon: "gym" },
  { id: "leads", label: "客户跟进", icon: "people" },
  { id: "learn", label: "课程管理", icon: "book" },
  { id: "wallet", label: "日常记账", icon: "wallet" },
];
