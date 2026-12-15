import type { DebugJob } from "./types";

export type IssueIntent = {
  kind: "question" | "change" | "issue" | "followup" | "clarify";
  prompt: string;
  issueId?: string;
  message?: string;
};

const readOnly = /(?:只(?:是|想|需|要)?(?:问|解释|分析|排查|看看|了解|诊断|复现)|先(?:帮我)?(?:分析|解释|查明|排查|定位|诊断)|(?:先|暂时)?(?:不要|不用|别|不必|无需|暂不)(?:再|直接|自动)?(?:动|修|改|生成|开发|写代码)|先不(?:改|动|修)|(?:只读|原因分析)|\b(?:explain only|do not (?:change|fix)|diagnose only)\b)/i;
const fix = /修复|修好|修一下|修正|排除故障|解决(?:一下|这个|该|此|问题)|改好|改正|帮我修|\bfix\b/i;
const ask = /^(?:请问|请解释|解释|怎么|为什么|为何|如何|是不是|告诉我|请分析|能否|是否)|什么原因|哪里出(?:了)?问题|怎么(?:办|回事|解决)|[吗呢?？][。！!]*$|^(?:why|how|what)\b/i;
const symptom = /(?:没(?:有)?|无|不)(?:任何|正常|自动|继续|正确|及时|再|能|会|法|可|响应|发生|起来|能正常|起)?(?:反应|响应|生效|管用|动|移动|变化|更新|刷新|触发|跳转|打开|关闭|显示|保存|提交|删除|加载|运行|启动|开始|停止|暂停|重置|计算|计时|工作|切换|输入|操作|滚动|播放|点击|点开|使用|转向|返回|结束|可用|同步|出来|匹配|一致)|点不(?:开|了|动)|打不开|进不去|关不掉|保存不了|用不了|动不了|停不下来|看不到|失效|闪退|崩溃|白屏|黑屏|报错|异常|卡(?:死|住|顿)|静止|错位|遮挡|溢出|失灵|死循环|丢失|消失了|不见了|变空|空白|无法|失败|出错|坏了|不对|不准|不正确|错误|重复提交|[Bb][Uu][Gg]|\b(?:crash(?:es|ed)?|broken|not working|doesn['’]t work|unresponsive|stuck|frozen)\b/;
const again = /(?:还(?:是)?|依(?:然|旧)|仍(?:然|旧)?|又)(?:是|然|有|不|没|无|错|卡|在|会|跟|一样|这样)|上次|刚才|原来(?:的)?问题|同样(?:的)?问题|未(?:生效|解决|修复)|没修好|没解决|问题依旧|修复后|修改后|改完|改了以后|\bstill\b/i;
const generic = /^(?:刚才|上次|这个|那个|之前|还是|依然|仍然|仍旧|依旧|还|又|问题|没有|没|不|无|修正|修复|解决|有效|作用|生效|变化|好|行|用|对|一样|老样子|反应|存在|在|成功|呀|了|啊|吧|[，。！？,.!?])+$/;
const vague = "请说明在哪个页面、操作了什么，以及希望看到什么结果。若是之前的问题，请指明要复测的操作。";

// previous 必须由宿主按作者、项目、有效继承链限定。纯分流不查询存储，也不触发模型。
export function classifyIssue(input: string, previous?: DebugJob | null): IssueIntent {
  const prompt = input.trim();
  const s = prompt.replace(/\s+/g, "");
  const result = (kind: IssueIntent["kind"], message?: string): IssueIntent =>
    ({ kind, prompt, ...(message && { message }) });
  const wantsFix = fix.test(prompt);
  const explicit = /^(?:请|麻烦)?(?:帮我|给我)?(?:把|将|添加|增加|删除|修改|换成|改成|改为|调整|实现|修复|修好)/.test(s);
  const cause = /为什么|为何|什么原因|怎么回事|哪里出(?:了)?问题|原因是什么|如何修复|怎么修复/.test(s);
  if (readOnly.test(prompt) || (cause && !/(?:帮我|请|同时|并|直接)(?:把它|将它)?修(?:复|好|一下)/.test(s)) ||
      (ask.test(prompt) && !wantsFix && !explicit)) return result("question");
  if (/^(?:取消|算了|不改了|停止|重试|发布|上线|回滚|恢复版本|查看诊断|诊断|撤销|保护|保留)[！!。]?$/.test(s) && !wantsFix)
    return result("change");
  const repeat = again.test(prompt) || /^(?:再修一下|再试着修|同一个问题|和之前一样|问题依旧|没修好|老样子)/.test(s);
  const feature = /(?:新增|增加|添加|加上|加一个|加个|新建|创建|开发|设计|做一个|改为|换成|改成|实现)/;
  const described = symptom.test(prompt) || /没变|没用|没有效果|仍是|无效|点不了|失去响应|不走|不倒计时|没显示|不能用|不会动|未更新|无变化|被截断/.test(s);
  if ((wantsFix || described) && /(?:同时|并且|顺便|另外|再帮我|还要|[，,；;]再)(?:请|需要|帮我|给我)?(?:新增|增加|添加|加入|加上|加个|加一个|新建|实现|开发)/.test(s))
    return result("clarify", "这条消息同时包含故障与新功能。请先确认需要复测的原有行为，新功能可在修复后单独提出。");
  if (!wantsFix && !repeat && feature.test(s) && (!described ||
      /^(?:请|帮我|我想|给我|想要|需要|支持)*(?:新增|增加|添加|加上|加一个|新建|创建|开发|设计|做一个|实现)/.test(s) ||
      /(?:错误|异常|失败)(?:提示|消息|页|文案|处理|状态|样式|信息)/.test(s))) return result("change");
  if (!wantsFix && /^(?:让|设置|希望|要求|请让|不要|禁止|不允许|不需要|无需|保持|避免)/.test(s) && !repeat)
    return result("change");
  if (repeat && (described || generic.test(s) || wantsFix || /一样|不行|未生效|未解决|问题依旧|没解决|老样子/.test(s))) {
    if (previous && !["cancelled", "superseded"].includes(previous.status) && previous.prompt.trim() && previous.issueId) {
      const newSymptom = /(?:另一个|其他|别的|新的)(?:问题|错误|故障)|换个问题/.test(s);
      if (!newSymptom) {
        // 不把对同一症状的简短跟进递归拼接为越来越长的指令。
        const base = previous.prompt.split("\n本轮补充：")[0].slice(0, 2600);
        return { kind: "followup", issueId: previous.issueId,
          prompt: base === prompt ? prompt : base + "\n本轮补充：" + prompt.slice(0, 1300) };
      }
    }
    if (generic.test(s) || !described) return result("clarify", vague);
  }
  if (s && !s.replace(/请|帮我|麻烦|再|一下|这个|那个|当前|有|出|了|个|遇到|发现|问题|故障|修复|修好|解决|修一下|错误|报错|失败|异常|不对|不行|没反应|bug|[，。！!]/gi, ""))
    return result("clarify", vague);
  if (wantsFix || described) return result("issue");
  return result("change");
}

// 纯粹报告“仍未解决”才能复用同一计划。新的操作、方向、期望或设备需重新规划。
export function repeatsPlan(prompt: string, original: string) {
  if (prompt === original) return true;
  const head = original + "\n本轮补充：";
  return prompt.startsWith(head) && generic.test(prompt.slice(head.length).replace(/\s+/g, ""));
}
// 线上意图由模型理解。这道权限上限仅处理明确禁止整次写入的独立要求。
// “先分析再修改”“不要修改配色，调整间距”等仍交由模型按完整语义理解。
export function readOnlyIntent(prompt: string) {
  return prompt.split(/[\n，,。；;！!？?]/).some(part => {
    const clause = part.trim();
    if (/^(?:do not (?:edit|change|write|fix)(?: (?:any |the )?code)?|read[- ]only)$/i.test(clause)) return true;
    const text = clause.replace(/\s/g, "").replace(/^(?:请|本次|现在|这次|目前|先|暂时|暂|就|还|仅|这轮|本轮|你|帮我|都)+/, "")
      .replace(/(?:就好|即可|啊|了|吧)$/, "");
    return text === "只读" || /^(?:别|不要|不用|不必|无需|不允许|不可以|不)(?:再|直接|自动|进行|着急|急着|动手)*(?:改动|修改|改|动|修复|修|生成|开发|写|编辑|执行|提交)(?:任何|我的|当前|这个|项目|的)*(?:代码|源码|项目|文件|内容|应用|修改|操作|开发|变更|生成)?$/.test(text);
  });
}
