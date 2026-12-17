import type { Rule } from "./service";

export function rules(text: string): Rule[] {
  const found: Rule[] = [];
  if (/提词|演讲卡|提示卡|cue card/i.test(text)) found.push("cue");
  if (/页数/.test(text) && /份数/.test(text) && /(?:4|四)\s*页|页数.{0,4}(?:4|四)/.test(text) &&
      /向上取整|不足.{0,5}页|单独装订/.test(text)) found.push("paper");
  if (/加法|两数之和|两个数.{0,4}相加|addition calculator/i.test(text)) found.push("add");
  if (/均摊|平摊|人均金额|AA制|split bill/i.test(text)) found.push("split");
  else if (/除法|被除数|除数|两数相除|division calculator/i.test(text)) found.push("divide");
  if (/翻牌|翻面|翻转卡|正反面|闪卡|flashcard/i.test(text)) found.push("flip");
  if (/json.{0,32}(?:格式化|美化|排版|缩进|format|prettify)|(?:格式化|美化|排版|缩进|format|prettify).{0,32}json/i.test(text))
    found.push("json");
  if (/字符(?:数|统计|计数)|统计.{0,8}字符|character count/i.test(text)) found.push("chars");
  return found;
}

// 只从原稿确定运算类型，不根据候选摘要猜答案，也不将任何需求或用户输入发送给浏览器。
export function candidateCalculation(original: string): "add" | "divide" | "split" | undefined {
  const kinds = rules(original);
  if (kinds.length !== 1 || /加减乘除|四则运算|加权均摊|按比例分摊|带余(?:数|除法)|多步运算/.test(original)) return;
  const [kind] = kinds;
  return kind === "add" || kind === "divide" || kind === "split" ? kind : undefined;
}
