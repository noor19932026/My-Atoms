const names = {
  button: "按钮", input: "输入框", textarea: "多行输入框", select: "下拉框", a: "链接", canvas: "画布",
  svg: "矢量图", form: "表单", h1: "一级标题", h2: "二级标题", h3: "三级标题", img: "图片", table: "表格",
  output: "输出区", p: "段落",
};
type Tag = keyof typeof names;
const tag = (v: unknown): v is Tag => typeof v === "string" && Object.hasOwn(names, v);
const size = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 100000;

export function readInspection(value: unknown, id: string) {
  const data = value as { type: string; id: string; width: number; height: number; types: Tag[];
    disabled: number; overflow: boolean; selected?: { tag: Tag; order: number; width: number; height: number; disabled: boolean } };
  if (!id || data?.type !== "atoms:inspection" || data.id !== id || !Array.isArray(data.types) ||
      data.types.length > 600 || !data.types.every(tag) || !size(data.width) || !size(data.height) ||
      !data.width || !data.height || !size(data.disabled) || data.disabled > data.types.length ||
      typeof data.overflow !== "boolean") return;
  const counts = new Map<Tag, number>();
  for (const key of data.types) counts.set(key, (counts.get(key) || 0) + 1);
  const item = data.selected;
  let selected;
  if (item) {
    if (!tag(item.tag) || !size(item.order) || item.order < 1 || item.order > (counts.get(item.tag) ?? 0) ||
        !size(item.width) || !size(item.height) || typeof item.disabled !== "boolean") return;
    selected = { tag: item.tag, order: item.order, total: counts.get(item.tag),
      label: "第 " + item.order + " 个" + names[item.tag], size: item.width + " × " + item.height,
      disabled: item.disabled };
  }
  return { viewport: data.width + " × " + data.height, overflow: data.overflow, disabled: data.disabled, selected,
    groups: [...counts].map(([key, count]) => names[key] + " " + count) };
}
export type Snapshot = NonNullable<ReturnType<typeof readInspection>>;
