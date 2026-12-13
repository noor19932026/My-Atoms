import type { Spec } from "./types";

// 仅用于已有数据应用的字段问答、目标澄清及变更范围检查，不生成或修改应用结构。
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
