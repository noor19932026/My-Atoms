import { clarifyCreation } from "../web/intent";

/** Legacy offline comparison only. The homepage and direct-create API use creationIntent. */
export function shouldPlan(prompt: string): boolean {
  const input = prompt.trim();
  if (!input) return false;
  if (clarifyCreation(input)) return true;
  const text = input.replace(/\s+/g, "");
  if (/(?:先|暂时|现在|暂|请)?(?:别|不要|不用|不急着|不想|不)(?:直接|马上|先|急着)?(?:写代码|写程序|编码|开始开发|开发|生成(?:应用|项目|代码|网站|游戏|[，,。]|$)|创建项目|动手|实现)/.test(text)) return true;
  if (/(?:没|未)(?:有)?(?:完全|具体)?(?:想好|想清楚|确定|决定|明确)|不知道(?:怎么做|做什么|做哪种|选哪种)|(?:还在|正在)考虑(?:方案|玩法)/.test(text)) return true;
  if (/(?:先|帮我|请你|我们|一起|想和你|能否|想先|可以先)(?:帮我|一起|先|来)?(?:分析一下|分析需求|讨论|聊聊|梳理|规划|出方案|给点建议|想想)|^(?:先)?(?:讨论|聊聊|梳理需求|规划一下|分析一下)|(?:讨论一下|如何设计|有什么建议|帮我出个方案|需求讨论|先出方案)/.test(text)) return true;
  if (/\b(?:plan mode|let['’]s discuss|brainstorm|don't (?:build|code))\b/i.test(input)) return true;
  return /^(?:我想|想要?|帮我|请|做|制作|创建|开发|生成|一个|一款|个|款|简单的?|有趣的?|好看的?|酷炫的?)*(?:小程序|小游戏|游戏|网站|页面|小工具|应用|网页|产品|项目|东西|想法|点子)[。！!？?]*$/.test(text);
}
