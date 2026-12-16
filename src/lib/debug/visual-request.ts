// VisualCheck 回填的首屏描述和建议属于参考资料。用户自己写下的约束优先。
export function visualRequest(prompt: string) {
  const marker = /(?:^|\n)请结合以下(?:视觉|布局)检查建议调整界面，以我的要求为准。\r?\n(草稿 V\d+ (桌面|手机)首屏 [^\n]+)/.exec(prompt);
  if (!marker) return;
  const request = prompt.slice(0, marker.index).trim();
  if (!request || /(?:按|采纳|应用|执行|落实).{0,10}(?:建议|全部|所有)/.test(request)) return;
  const scope = marker[1].trim();
  const selection = / · ([^ ·]+) · (\d+) × (\d+) px，左上角 \((-?\d+), (-?\d+)\)/.exec(scope);
  const viewport: "mobile" | "desktop" = marker[2] === "手机" ? "mobile" : "desktop";
  const explicit = /(?:放大到|放大至|缩小到|缩小至|改为|改成|设为|设置成|变成|调整为|调整到|变为)\s*([1-9]\d{0,3})\s*[×xX]\s*([1-9]\d{0,3})\s*(?:px|像素)/.exec(request);
  const twice = request.split(/[，,。；;\n]/).some(clause =>
    /(?:放大到|放大至|改为|改成|设为|设置成|变成|调整为|调整到|变为)(?:现在|当前|原来|原始)?的?\s*(?:两|二|2)\s*倍/.test(clause) &&
    !/字号|字体|宽度|高度|仅宽|仅高|只改宽|只改高|倍速|分辨率|不要|别改/.test(clause));
  const size = selection && selection[1] !== "选区" && !/不要.{0,6}(?:放大|缩小|改为)|别改/.test(request)
    ? explicit ? [Number(explicit[1]), Number(explicit[2])] :
      twice ? [Number(selection[2]) * 2, Number(selection[3]) * 2] : undefined
    : undefined;
  return { request, scope, viewport, size: size?.every(n => n > 0 && n < 10000) ? size.join("x") : undefined,
    selected: selection?.[1] };
}
