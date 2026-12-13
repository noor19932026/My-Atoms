import type { DesignBrief, DesignQuestion, DesignResult } from "./types";

function ask(id: string, question: string, ...options: string[]): DesignQuestion {
  return { id, question, options, recommended: options[0] };
}

// 选项本身也是一条可以直接发送的自然语言回答。
export const questions = {
  goal: ask("goal", "你希望使用者最先完成什么事？", "玩一局小游戏", "浏览摄影作品", "使用效率工具", "管理业务记录"),
  gameplay: ask("gameplay", "你想尝试哪种玩法？也可以描述自己的游戏规则。", "经典贪吃蛇", "记忆翻牌", "迷宫探索"),
  controls: ask("controls", "玩家主要在哪种设备上操作？", "手机滑动和电脑方向键", "手机滑动", "电脑键盘"),
  gameActions: ask("gameActions", "除了转向和计分，首版需要哪些操作？", "支持暂停和重新开始", "暂停、继续和重开，计分栏置顶"),
  site: ask("site", "网站主要展示什么内容？", "摄影作品集", "产品介绍网站", "个人主页"),
  browsing: ask("browsing", "访客要怎样浏览作品？", "按分类筛选，点开大图", "分类筛选并左右切换详情"),
  tool: ask("tool", "希望工具帮你完成哪项任务？", "番茄钟", "旅行费用分摊", "字数统计工具"),
  minutes: ask("minutes", "一轮专注设为多少分钟？", "25 分钟", "15 分钟", "45 分钟"),
  distribution: ask("distribution", "同行人的费用按什么规则分配？", "平均分摊", "按权重分摊", "平均和权重都支持"),
  records: ask("records", "你要管理什么记录？", "健身房预约和会员", "客户跟进", "商品库存和订单", "任务待办"),
  fields: ask("fields", "日常最需要记录和查找哪些信息？", "使用推荐字段，支持增删改查", "我想指定字段"),
  fieldDetails: ask("fieldDetails", "请列出最重要的几个字段，我会核对首版能否记录。", "使用推荐字段，支持增删改查"),
  booking: ask("booking", "网站无法代收预约或报名。你希望保留哪种使用方式？", "只做摄影作品展示，无需预约或报名", "改做内部预约登记表"),
  scope: ask("scope", "这项能力超出当前范围。你想怎样调整？", "去掉这项要求，保留其他功能", "重新描述需求"),
  custom: ask("custom", "这个需求没有对应的本地模板。你想保留原需求，还是明确改用其他方案？",
    "保留原需求，稍后启用模型", "改做贪吃蛇", "改做摄影作品集", "改做番茄钟", "改做旅行费用分摊"),
};

export function emptyBrief(kind: DesignBrief["kind"], title: string, goal: string): DesignBrief {
  return {
    kind, title, goal, audience: "", features: [], design: "", constraints: [],
    assumptions: [], outOfScope: [], acceptanceCriteria: [], openQuestions: [],
  };
}

export function clarify(brief: DesignBrief, question: DesignQuestion, reason: string): DesignResult {
  return {
    brief: { ...brief, openQuestions: [question.question] },
    questions: [structuredClone(question)], source: "rules", ready: false, buildPrompt: "", reply: reason,
  };
}
