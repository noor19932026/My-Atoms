const preserved = /不变|照旧|(?:保留|保持|沿用|维持)(?:原有|原来|现有|既有|之前|当前|已有|目前|回车|enter|计算逻辑|功能)/;
const negative = /无需|无须|别改|避免|禁止|不(?:需|用|要|必|做|考虑|要求|再|支持|适配|兼容|修改|改|动|调整|新增|增加|添加|允许|提供|启用|处理|使用)/;
const preventOverflow = /(?:禁止|避免|不允许|不能|不要|不得|不应|防止).{0,6}(?:横向|水平|横)(?:溢出|滚)/;

// 按子句处理否定与保留要求。“保留两位小数”是格式要求，“禁止横滚”是布局要求。
export function changeClauses(prompt: string): string[] {
  const text = prompt.normalize("NFKC").replace(/[^\S\n]+/g, "").toLowerCase();
  if (/^(?:请|帮我|先|现在|直接)*(?:确认(?!按钮)|发布|回滚|撤销|恢复版本|恢复到|取消方案|重试|应用方案|应用到草稿|讨论|解释|为什么|如何|查看|分析|预览|对比版本)/.test(text)) return [];
  return text.split(/[,。;!\n]|(?=同时|另外|此外|并且|但|不过|还要|还需|然后|[并且](?:将|把|新增|增加|添加|改|修|让|保持|保留|支持|适配|原有|不改))|(?<=不变)|\+(?=手机|移动端|新增|增加|添加)/)
    .filter(part => part && !preserved.test(part) && (!negative.test(part) || preventOverflow.test(part)));
}

export function mobileIntent(prompt: string): boolean {
  const text = prompt.replace(/\s+/g, "");
  if (/(?:无需|无须|不用|不必|不要|不做|不考虑|不需要|不要求|不再|不)(?:适配|兼容|支持|处理)(?:手机(?!号)|移动端|小屏|窄屏|响应式)|(?:手机端?|移动端|窄屏|小屏)(?:无需|不用|不必|不要|不需要)(?:适配|兼容|支持|处理)/.test(text)) return false;
  const parts = changeClauses(prompt);
  if (parts.some(part => /(?:允许|可以|接受|可用)(?:出现|有|页面|手机端?|移动端)?(?:横向|水平|横)滚/.test(part) && !preventOverflow.test(part))) return false;
  return parts.some(part => {
    if (preventOverflow.test(part) || /响应式|横向溢出/.test(part)) return true;
    if (!/手机(?!号)|移动端|移动版|移动设备|窄屏|小屏|(?:3\d\d|4\d\d)px/.test(part)) return false;
    return /布局|排版|适配|自适应|兼容|(?:单|一|双|两|[12])(?:列|栏)|上下排|纵向排|垂直排|堆叠|宽度|挤压|超出屏幕|撑破|溢出/.test(part) ||
      /支持(?:平板[和与、])?(?:手机(?!号)|移动端|窄屏|小屏)|(?:手机端?|移动端|窄屏|小屏)样式/.test(part);
  });
}

// 只处理同时明确要求更新页面说明、且只有一个同单位数值变更的指令。
export function ruleCopy(prompt: string) {
  const parts = changeClauses(prompt);
  if (!parts.some(p => /(?:同步|更新|修改|补充|添加|显示|写明|标明)(?:更新|修改)?(?:页面|规则|计算规则)?(?:说明|提示文案|规则说明)/.test(p))) return;
  const values = parts.flatMap(p => [...p.matchAll(/\d+(?:\.\d+)?(页|分钟|秒|小时|次|张|元|天|份|个|人|%)(?:改为|改成|调整为|变为)[\u4e00-\u9fff]{0,8}(\d+(?:\.\d+)?)\1/g)]);
  if (values.length === 1) return values[0][2] + values[0][1];
}

function decimalPlaces(part: string) {
  if (/最多|至少|至多|不超过|最少|允许|输入限制/.test(part)) return;
  const value = /(?:保留|固定|显示|精确|格式化|改为|改成|输出|四舍五入)(?:显示|保留|为|到|成|至)*([零一二两三四五六七八九十]|\d{1,2})位小数/.exec(part)
    ?? /(?:小数点后(?:保留|固定|显示)|(?:保留|精确到|显示到|固定为)小数点后|小数位数(?:改成|改为|固定为))([零一二两三四五六七八九十]|\d{1,2})(?:位|$)/.exec(part);
  if (value) {
    const n = value[1];
    return /^\d+$/.test(n) ? Number(n) : "零一二三四五六七八九十".indexOf(n.replace("两", "二"));
  }
  const zeros = /整数(?:也|都)?(?:需要|要|应)?(?:显示|补齐|补上)为?\d*\.(0{1,99})(?!\d)/.exec(part);
  return zeros?.[1].length;
}

export function behaviorIntent(prompt: string): { required: boolean; enter: boolean; field?: 1 | 2; places?: number } {
  let required = false;
  const fields = new Set<1 | 2>();
  const formats = new Set<number>();
  for (const part of changeClauses(prompt)) {
    if (/样式|文案|文字|提示语|标题|按钮颜色|按钮名称|按钮文本|圆角|字号|配色|背景色|图标|按钮布局|按钮位置/.test(part)) continue;
    if (/(?:回车|enter)键?(?:之后|后|时|也|都|均|可|以|能|够|就|即|便|会|直接|自动|立即|触发|执行|开始|重新|进行|完成|提交|并)*(?:计算(?!按钮|器)|算出结果|求和)/.test(part)) {
      const first = /第[一1]个?(?:输入|数字|数值|框|栏|加数)|首个输入|左侧?输入|输入框[1a]/.test(part);
      const second = /第[二2]个?(?:输入|数字|数值|框|栏|加数)|右侧?输入|输入框[2b]/.test(part);
      // 未指定位置的回车快捷键应覆盖两个输入框，明确限定时只测试对应位置。
      if (first || !second) fields.add(1);
      if (second || !first) fields.add(2);
    }
    const places = decimalPlaces(part);
    if (places !== undefined) formats.add(places);
    if (/(?:新增|增加|添加|加上|实现|支持|启用|移除|删除|修改|更改|调整|修复|重写).{0,12}(?:功能|逻辑|公式|算法|计算方式|校验|快捷键|回车换行|自动计算|实时计算|非空行统计)/.test(part) ||
        /(?:新增|增加|添加|加上|实现|支持).{0,6}(?:计算按钮|重置按钮|统计|计数|求和)|(?:公式|算法|计算逻辑|计算方式)(?:改为|改成|换成)/.test(part)) required = true;
  }
  return { required: required || fields.size > 0 || formats.size > 0, enter: fields.size > 0,
    ...(fields.size === 1 && { field: [...fields][0] }), ...(formats.size === 1 && { places: [...formats][0] }) };
}

// 仅在所有目标都是现有 DOM 的外观时缩小编辑范围。混合需求仍可修改组件。
export function cosmeticEdit(prompt: string, presentation?: boolean) {
  const parts = changeClauses(prompt);
  if (!parts.length || behaviorIntent(prompt).required || mobileIntent(prompt)) return false;
  const paint = /颜色|背景|底色|配色|边框|边线|圆角|描边|字体|字号|字重|阴影|对比度|太浅|太淡|太暗|太深|看不清|透明度|色调|色彩|色值|前景色|文字色|加深|调亮|#[a-f0-9]{3,8}\b/i;
  if (!parts.some(s => paint.test(s)) ||
      /错位|消失|无效|没生效|仍然|还是没|未生效|溢出|遮挡|报错|没反应|失灵|卡住|计算错误|无法|不起作用|画布|canvas|svg/.test(prompt)) return false;
  if (parts.some(s => /(?:新增|增加|添加|加上|删掉|删除|实现|支持|改为|加入|启用|关闭|导出|下载|跳转|上传|显示|隐藏|点击|重置|计算|保存|切换|调整|改变|修复).{0,10}(?:按钮|功能|逻辑|数据|行为|文字内容|文案|链接|页面|交互|数值|快捷键|计分|步长|速度|公式|时间|记录)(?!的?(?:背景|底色|颜色|字号|边框|样式|圆角))|(?:标题|文案|名称|文字|文本|内容)(?:改成|改为|替换|换成)|点击.{0,10}(?:后|时)|计时|快捷键|按键/.test(s))) return false;
  // “在…时，…”是生效条件。前置条件本身没有要求增加功能，也不应覆盖后面的视觉目标。
  const onlyPaint = parts.every((part, index) => paint.test(part) ||
    (/(?:的时候|状态下|时|情况下|模式下)$/.test(part) && paint.test(parts[index + 1] ?? "")));
  return onlyPaint || presentation === true;
}
