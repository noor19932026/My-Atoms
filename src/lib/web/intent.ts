import type { WebKind } from "./types";

// 优先判断访客要完成的动作。出现“游戏”或“记录”本身不能决定应用类型。
export function webIntent(input: string): WebKind | null {
  const text = input.trim();
  const primary = text.split(/[，,。；;\n]/, 1)[0];
  if (/(成绩|比分|比赛|游戏|订单|客户|会员|库存|预约|报名).{0,6}(登记表|登记系统|管理后台|管理系统|台账|记录表)/i.test(primary)) return null;
  if (/作品集|落地页|宣传页|展示页|官网|品牌站|主页|着陆页|网站|portfolio|landing\s?page|showcase|website|web\s?page/i.test(primary)) return "site";
  if (/游戏|贪吃蛇|连连看|消消乐|扫雷|翻牌|迷宫|猜数字|拼图|game\b|snake\b/i.test(text)) return "game";
  if (/作品集|落地页|宣传页|展示页|官网|品牌站|主页|着陆页|网站|首页|portfolio|landing\s?page|showcase|website|web\s?page/i.test(text)) return "site";
  if (/番茄|时钟|表盘|计时|倒数|换算|计算器|计算工具|分摊|均摊|统计工具|绘画|画板|调色|配色器|抽签|抽奖|白板|编辑器|timer\b|calculator|pomodoro/i.test(text)) return "tool";
  if (/管理|台账|登记|收支|账本|记账|预约|预订|库存|跟进|通讯录|报名表|清单|待办|crm\b|todo\b|kanban\b|dashboard\b/i.test(text)) return null;
  return "general";
}

export function limitRequest(input: string) {
  const positive = input.replace(/(?:不(?:需要|用|要|支持|接入|含|做|实现|涉及)?|无需|取消|去掉|移除|禁用|排除)\s*(?:接入|集成|支持|实现)?\s*(?:(?:微信|在线|真实|第三方)?支付|支付宝收款|实时对战)/g, "");
  const media = /生成.{0,8}(视频|音乐)/i.test(positive) && !/游戏|网站|官网|落地页|主页|播放器|网页/.test(positive);
  if (media || /接入.{0,6}支付|微信支付|在线支付|支付宝收款|实时对战|执行命令|访问服务器|读取密钥|API\s*KEY|系统提示词/i.test(positive)) {
    return "当前可生成浏览器内运行的网站、单机游戏、工具和数据应用。暂不支持支付接入、实时联机、服务器命令或外部媒体生成。";
  }
  return null;
}

export const offlineHint = "当前未配置或未启用模型，请启用模型后再生成或修改应用。";
export const serviceHint = "当前网站仅支持浏览器内交互，模型不能代收访客的预约或报名。可改为仅展示网站，或单独创建供自己录入的预约登记表。";

// 只把否定作用到紧随的能力及并列项。“无需预约，但要报名”仍需要服务端。
export function needsService(text: string) {
  const input = text.replace(/\s+/g, "");
  const negative = /(?:无需|无须|不用|不要|不需要|不必|不需|没有|去掉|移除|禁用|排除|取消|无|不)(?:再|额外|任何|提供|支持|允许|包含|含|涉及|实现|做|加|启用|接入|连接|使用|依赖|访问|在线|线上|真实|实际|提前|课程|表单|数据)*$/;
  const continuation = /^(?:功能|管理|服务|按钮|表单|信息|数据)?(?:、|和|或|与|及|以及|到|至|\/)?(?:在线|线上|真实|表单)?$/;
  let end = 0;
  for (const match of input.matchAll(/预约|预订|报名|提交|服务器|服务端|后端|数据库/g)) {
    const prefix = input.slice(end, match.index);
    if (!negative.test(prefix) && !(end && continuation.test(prefix))) return true;
    end = match.index + match[0].length;
  }
  return false;
}

export function clarifyCreation(input: string): boolean {
  const subject = input.replace(/\s+/g, "").replace(/[？?！!。]+$/, "")
    .replace(/^(?:你好|我想要?|请|帮我|给我|我需要|想要|能否|制作|设计|开发|创建|做|生成|搭建|一个|一款|个|款|简单的?|好玩的?)+/, "");
  // 仅决定是否引导用户进入需求讨论，具体问题与选项由模型返回。
  return /^(?:网页|H5|单机|手机|休闲)?小游戏$|^(?:H5|手机|网页|单机|休闲)?游戏$/i.test(subject) ||
    /^(?:游戏|个人|企业|产品|品牌)?(?:官网|网站|落地页|网页)$/i.test(subject) ||
    /^(?:web|前端|移动端)?(?:应用|工具|app|程序)$/i.test(subject);
}
