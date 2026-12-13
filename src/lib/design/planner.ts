import { planSpec } from "../planner";
import { clarifyCreation, limitRequest, webIntent } from "../web/intent";
import { localWeb, needsService } from "../web/local";
import type { WebTemplate } from "../web/types";
import { clarify, emptyBrief, questions as q } from "./questions";
import type { DesignBrief, DesignInput, DesignResult } from "./types";

const templates = {
  snake: "单屏贪吃蛇游戏", site: "摄影作品集网站", timer: "番茄钟", split: "旅行费用分摊工具",
};
const records = [
  [/健身房|预约|排课|门店|场馆/, "健身房预约管理"],
  [/任务|待办|看板/, "任务管理"],
  [/客户|销售|线索|跟进|crm/i, "客户管理"],
  [/商品|订单|库存|电商/, "商品与订单管理"],
  [/博客|文章|专栏/, "文章管理"],
  [/课程|学校|学员|学生/, "课程管理"],
  [/招聘|简历|面试/, "招聘管理"],
  [/记账|账单|收支|预算/, "收支记账"],
] as const;

type Target = WebTemplate | "records" | "game" | "website" | "tool" | "unknown" | "custom";

function identify(text: string): Target | undefined {
  if (/登记表|管理系统|管理后台|台账|内部录入|管理业务记录|健身房预约|任务待办/.test(text)) return "records";
  if (/贪吃蛇|贪食蛇|snake\b/i.test(text)) return "snake";
  if (/摄影|相册|照片墙|影像作品/.test(text)) return "site";
  if (/番茄|倒计时|专注计时|pomodoro/i.test(text)) return "timer";
  if (/分摊|均摊|分账|平摊|AA制/.test(text)) return "split";
  if (/翻牌|迷宫|消消乐|拼图|扫雷|五子棋|跑酷|赛车|方块|斗地主|打砖块|跳一跳|数独|字数|画板|换算|天气|计算器|翻译|产品介绍|个人主页|落地页|飞机大战|解谜|塔防|打地鼠|卡牌/.test(text)) return "custom";
  if (/网站|主页|作品集|官网|网页/.test(text)) return "website";
  if (/游戏|玩法/.test(text)) return "game";
  if (/工具|效率/.test(text)) return "tool";
  if (/管理|登记|数据应用|记录表|跟进|待办|记账|库存/.test(text)) return "records";
  return undefined;
}

const delegate = /你(?:来|帮我)?(?:决定|定|安排|选|推荐|做主)|按推荐|都可以|随便|用默认|按默认|你看着办|听你的|没偏好/;
const correction = /改做|换做|改成(?:一个|一款)?(?:游戏|网站|工具)|换成(?:一个|一款)?(?:游戏|网站|工具)|重新做/;
const broad = new Set<Target>(["unknown", "game", "website", "tool"]);
const controls = /手机|触屏|手势|滑动|移动端|电脑|键盘|方向键|WASD|桌面/i;
const actions = /暂停|重开|重新开始|重玩|计分|分数|得分|碰撞|撞墙/;
const caption = /(?:标题|名称|名字|改名|命名)[^，。；,]{0,8}?[「“『《"'][^」”』》"']+[」”』》"']/g;

function subjectOf(turn: string) {
  const request = turn.replace(caption, "");
  // “不要贪吃蛇了，改做番茄钟”以修改后的对象为准。
  const replacement = request.split(/改做|改成|换成|换做|换为|换个|改为/).at(-1)!;
  const next = identify(replacement);
  if (next && !broad.has(next)) return next;
  return identify(request.replace(/(?:不要|不做|不想做|无需|去掉)[^，。；,]*/g, ""));
}

// “你决定”能补全未指定的方向，不能把“会议纪要工具，布局你决定”换成番茄钟。
function openChoice(notes: string[]) {
  return notes.every(note => {
    const value = note.split(/[，,。；;！!\n]/)[0].replace(/\s+/g, "").replace(/^想做/, "做");
    return !value || q.goal.options.includes(value) || !!clarifyCreation(value) ||
      /^(?:其他|其余|剩下的|玩法|内容|方向|具体玩法)?你(?:帮我|来)?(?:决定|选|定|推荐)/.test(value) ||
      /^(?:按推荐|用默认|都可以|随便|听你的|没偏好|没想好|还没有想好)/.test(value) ||
      /^(?:希望|支持|优先|用)?(?:手机|电脑|键盘|触屏|移动端|滑动|方向键|单屏|暂停|重开|计分|和)+$/.test(value);
  });
}

function choices(target: Target, notes: string[]) {
  switch (target) {
    case "game": return q.gameplay;
    case "website": return q.site;
    case "tool": return q.tool;
    case "site": return q.browsing;
    case "timer": return q.minutes;
    case "split": return q.distribution;
    case "snake": return controls.test(notes.join("")) ? q.gameActions : q.controls;
    case "records": return records.some(([pattern]) => pattern.test(notes.join(""))) ? q.fields : q.records;
    case "custom": return q.custom;
    default: return q.goal;
  }
}

function discussion(input: DesignInput) {
  const prior = input.previous;
  const turns = prior?.messages.filter(m => m.role === "user").map(m => m.text.trim())
    .filter(text => !/^(请根据已讨论的内容)?整理开发方案$/.test(text)) ?? [];
  const latest = input.plan ? "" : input.prompt.trim();
  if (latest) turns.push(latest);
  let target: Target = "unknown";
  let notes: string[] = [];
  let delegated = false;
  let blocked = "";
  for (const [index, original] of turns.entries()) {
    let turn = original;
    // 历史里只存用户原话。重放时也要把“第一个”还原为当时的问题选项。
    const selection = turn.match(/^(?:我选|选择|选)?第?([1234一二三四])(?:个|种|项|方案)?[。！]?$/);
    if (selection) {
      const n = Number(selection[1]) || "一二三四".indexOf(selection[1]) + 1;
      const current = latest && index === turns.length - 1 ? prior?.questions[0] : undefined;
      const followup = blocked === "booking" ? q.booking : blocked ? q.scope : choices(target, notes);
      turn = (current ?? followup).options[n - 1] ?? turn;
    }
    const clear = /去掉这项要求|只做摄影作品展示|改做内部预约登记表|只做展示|取消预约功能/.test(turn) ||
      (blocked === "booking" && /预约|报名|预订/.test(turn) && !needsService(turn));
    if (clear) blocked = "";
    const next = subjectOf(turn);
    if (next && next !== target && (!broad.has(next) || broad.has(target) || correction.test(turn))) {
      if (!broad.has(target)) {
        notes = [];
        delegated = false;
        blocked = "";
      }
      target = next;
    }
    if (limitRequest(turn)) blocked = "scope";
    if ((target === "site" || target === "website") && needsService(turn) && !clear) blocked = "booking";
    if (/排行榜|联机|实时对战|发送邮件|接收邮件|微信登录|背景音乐|生成音乐|第三方登录/.test(turn) &&
        !/不需要|不要|移除|取消|去掉|无需/.test(turn)) blocked = "scope";
    if (delegate.test(turn)) delegated = true;
    notes.push(turn);
  }
  if (target === "unknown" && /器|助手|统计|绘制|模拟|搜索|查询|识别|提醒/.test(notes.join(""))) target = "custom";
  if (delegated && broad.has(target)) {
    if (!openChoice(notes)) target = "custom";
    else if (target === "website") target = "site";
    else if (target === "tool") target = "timer";
    else target = "snake";
  }
  return { target, notes, delegated, blocked };
}

function complete(brief: DesignBrief, buildPrompt: string, template?: WebTemplate): DesignResult {
  const route = webIntent(buildPrompt);
  const valid = brief.kind === "data" ? route === null :
    route === brief.kind && localWeb(buildPrompt)?.template === template;
  if (!valid || buildPrompt.length > 4000 || limitRequest(buildPrompt)) {
    return clarify(brief, q.custom, "这份方案还不能交给本地引擎，需要调整范围。");
  }
  return {
    brief: { ...brief, openQuestions: [] }, questions: [], ready: true, source: "rules", buildPrompt,
    reply: "「" + brief.title + "」的首版方案已整理好。你可以继续修改，确认方案后才会创建项目。",
  };
}

function dataPlan(notes: string[], useDefaults: boolean): DesignResult {
  const text = notes.join("，");
  const subject = [...notes].reverse().map(t => records.find(([pattern]) => pattern.test(t))?.[1]).find(Boolean);
  if (!subject) {
    const brief = emptyBrief("data", "数据管理", text.slice(0, 160));
    return clarify(brief, q.records, "先确定记录对象，再确定每条记录需要保存的内容。");
  }
  const spec = planSpec(subject);
  const modules = spec.collections.map(c => c.label);
  const fields = spec.collections.map(c => c.label + "（" + c.fields.map(f => f.label).join("、") + "）");
  const brief = emptyBrief("data", spec.appName, "集中登记和查找" + modules.join("、") + "，减少重复录入。");
  brief.audience = "负责日常录入和核对的人员";
  brief.features = [...fields, "新增、搜索、编辑与删除记录"];
  brief.design = "总览与按模块分开的列表，表单标记必填字段。";
  brief.constraints = ["按项目隔离保存记录"];
  brief.assumptions = ["由工作人员自行录入", "首版采用现有字段配置"];
  brief.outOfScope = ["自建服务端", "外部系统同步"];
  brief.acceptanceCriteria = ["新增一条记录，刷新后可搜索到", "修改后重新打开可见新值，删除后列表不再显示"];
  if (/^(?:我想|自己)?指定字段[。！]?$/.test(notes.at(-1) ?? "")) {
    return clarify(brief, q.fieldDetails, "本地首版可以使用" + fields.join("、") + "。你也可以直接列出需要的字段。");
  }
  if (!useDefaults && !/增删改查|新增|编辑|搜索|姓名|客户名|金额|状态|日期|电话|数量|录入/.test(text)) {
    return clarify(brief, q.fields, "建议先按" + modules.join("和") + "组织记录，首版支持搜索和修改。");
  }
  return complete(brief, "创建" + subject + "系统。管理" + fields.join("、") + "。支持新增、搜索、编辑、删除，刷新后保留记录。");
}

function webPlan(template: WebTemplate, notes: string[], useDefaults: boolean): DesignResult {
  // 用真实模板解析每轮可调整项。只将最终参数交给创建器，不传递旧指令。
  const seed = templates[template];
  let app = localWeb(seed)!;
  let invalidTime = false;
  for (const note of notes) {
    const edit = localWeb(note, app);
    if (template === "timer" && /\d+\s*分钟/.test(note)) {
      invalidTime = !localWeb("番茄钟，" + note);
    }
    if (edit) app = edit;
  }
  const { title, accent, minutes, top, speed } = app.settings!;
  const text = notes.join("，");
  const brief = emptyBrief(app.kind, title, "");
  brief.constraints = ["在浏览器内运行，适配手机和电脑"];
  brief.outOfScope = ["跨设备同步", "外部服务接入"];
  let prompt = "制作一个" + seed + "，标题为「" + title + "」，主题色用 " + accent + "。";
  switch (template) {
    case "snake": {
      const phone = /手机|触屏|手势|滑动|移动端/.test([...notes].reverse().find(note => controls.test(note)) ?? "");
      const score = top ? "计分栏置顶" : "桌面右侧计分，手机上下布局";
      brief.goal = "控制贪吃蛇寻找食物，尽量延长生存时间并提高得分。";
      brief.audience = phone ? "用手机随时玩一局的玩家" : "休闲游戏玩家";
      brief.features = ["手机滑动和键盘方向键转向", "吃到食物后增长并计分", "暂停、继续和重新开始", "撞墙或碰到自己时结算"];
      brief.design = "单屏棋盘，" + score + "。";
      brief.assumptions = ["单人游玩", "每步 " + speed + " 毫秒"];
      if (!/贪吃蛇|贪食蛇|snake\b/i.test(text)) brief.assumptions.unshift("按你的委托选择经典贪吃蛇玩法");
      brief.outOfScope = ["多人联机", "线上排行榜"];
      brief.acceptanceCriteria = ["滑动可转向，吃到食物后分数增加", "暂停时蛇停止，继续后恢复移动", "碰撞结束后可重新开始，得分归零"];
      if (!controls.test(text) && !useDefaults) return clarify(brief, q.controls, "经典贪吃蛇适合短局体验。先确定主要操作方式，方便安排棋盘。");
      if (!actions.test(text) && !useDefaults) return clarify(brief, q.gameActions, "已确定贪吃蛇和" + (phone ? "手机滑动" : "键盘控制") + "。建议加入暂停和重开，方便随时继续。");
      prompt += score + "，每步 " + speed + " 毫秒。";
      break;
    }
    case "site": {
      brief.goal = "让访客快速找到喜欢的摄影作品并查看细节。";
      brief.audience = "浏览摄影作品的访客";
      brief.features = ["风光、人像、建筑分类筛选", "点击查看大图和手记，支持前后切换及关闭", "手机菜单"];
      brief.design = "响应式摄影画廊，突出作品与标题。";
      brief.assumptions = ["使用六幅本地原创绘图展示版式"];
      brief.outOfScope = ["代收预约和报名", "访客上传作品"];
      brief.acceptanceCriteria = ["选择人像后只显示两幅人像", "打开大图可切换，关闭后仍保留筛选", "手机菜单可收起"];
      if (!useDefaults && !/筛选|分类|大图|详情|浏览方式|切换|菜单/.test(text)) {
        return clarify(brief, q.browsing, "主题已确定为摄影作品集，建议让访客先按题材挑选，再打开大图。");
      }
      break;
    }
    case "timer": {
      brief.goal = "用一轮明确的倒计时帮助使用者保持专注。";
      brief.audience = "学习或工作时需要专注的人";
      brief.features = [minutes + " 分钟倒计时", "开始、暂停、继续和重置", "完成后可切换休息模式"];
      brief.design = "大号倒计时和环形进度，操作按钮在首屏。";
      brief.assumptions = ["本次打开期间累计完成轮数"];
      brief.acceptanceCriteria = ["开始后剩余时间减少，暂停后读数不变", "继续后恢复倒计时，重置回 " + minutes + " 分钟"];
      if (invalidTime) return clarify(brief, q.minutes, "本地番茄钟支持 1 到 120 分钟的整数时长，请换一个时长。");
      if (!useDefaults && !/分钟|半小时|min\b/i.test(text)) return clarify(brief, q.minutes, "建议从 25 分钟开始，也可以直接告诉我你习惯的时长。");
      prompt += "每轮专注 " + minutes + " 分钟。";
      break;
    }
    case "split": {
      brief.goal = "输入总额并核对每位同行人应付的金额。";
      brief.audience = "一起旅行或聚餐的朋友";
      brief.features = ["输入总金额和同行人", "按人数平均分摊或按权重分配", "校验金额与权重，支持重置"];
      brief.design = "输入区与每人应付明细并列，窄屏上下排列。";
      brief.assumptions = ["使用人民币，精确到分，分摊总和等于原金额"];
      brief.acceptanceCriteria = ["三人平分 100 元得到 33.34、33.33、33.33 元", "权重为 1、2、1 时得到 25、50、25 元"];
      if (!useDefaults && !/平均|均摊|平摊|按人数|权重|比例|AA/i.test(text)) {
        return clarify(brief, q.distribution, "费用分摊可以先平分，也可以为不同同行人设置权重。");
      }
      break;
    }
  }
  brief.design += "主题色 " + accent + "。";
  prompt += brief.features.join("，") + "。" + brief.design + "验收时" + brief.acceptanceCriteria.join("，") + "。";
  return complete(brief, prompt, template);
}

export function localDiscussion(input: DesignInput): DesignResult {
  const { target, notes, delegated, blocked } = discussion(input);
  const useDefaults = delegated || input.previous?.status === "pending_confirmation" || input.plan;
  const text = notes.join("，");
  if (blocked) {
    const brief = emptyBrief(blocked === "booking" ? "site" : "general", "调整首版范围", text.slice(0, 220));
    if (blocked === "booking") return clarify(brief, q.booking, "当前网站只能在浏览器内展示，无法代收真实预约或报名。");
    return clarify(brief, q.scope, "当前可以做单机互动、展示页面或记录管理，请先调整需要外部服务的部分。");
  }
  switch (target) {
    case "game":
      return clarify(emptyBrief("game", "游戏玩法待定", "做一个可以直接试玩的游戏"), q.gameplay,
        "喜欢短局挑战可以选贪吃蛇，偏好观察和推理可以选翻牌。当前本地可直接实现经典贪吃蛇，其他玩法需要启用模型。");
    case "website":
      return clarify(emptyBrief("site", "网站主题待定", "让访客浏览关心的内容"), q.site, "先明确网站要展示的主题，再设计访客的浏览路径。");
    case "tool":
      return clarify(emptyBrief("tool", "工具用途待定", "帮助用户完成一项具体任务"), q.tool, "先选一件日常想简化的事，也可以直接描述输入和期望结果。");
    case "records":
      return dataPlan(notes, useDefaults);
    case "unknown":
      return clarify(emptyBrief("general", "应用方向待定", text.slice(0, 180)), q.goal, "先从使用者打开应用后想完成的第一件事聊起。");
    case "custom":
      return clarify(emptyBrief(webIntent(text) ?? "general", "自定义应用", text.slice(0, 220)), q.custom,
        "我保留了你的原始目标。本地模板还不能实现这个功能，启用代码模型后可以按原需求继续讨论。");
    default:
      return webPlan(target, notes, useDefaults);
  }
}
