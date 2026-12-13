// 仅验证逐行补丁及证据过滤，不启动应用、不调用模型。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.endsWith("/web/repair-patch.ts") && name === "../preview-log") name += ".ts";
    return next(name, ctx);
  },
});
const { applyRepair, numberedSource, PatchIssue } = await import("../src/lib/web/repair-patch.ts");
hook.deregister();

const original = Object.freeze({
  title: "A", kind: "general", accent: "#334455", summary: "initial", css: ".tag { color: red }",
  tsx: ["export default function App() {", "  const values = [];", "", "  return <p>{values[0].name}</p>;", "}"].join("\r\n"),
});
assert.equal(numberedSource(original.tsx).split("\n")[2], "3|");
const message = "TypeError: private-detail";
const details = { cause: message, summary: "空数组回退", verification: "检查空数组" };
const patch = (startLine, endLine, lines) => ({ startLine, endLine, lines });
const replace = patch(4, 4, ["  return <p>{name}</p>;"]);
const define = patch(2, 3, ["  const values = [];", "  const name = values[0]?.name ?? '-';", ""]);
const result = applyRepair(original, message, { ...details, edits: [replace, define] });
assert.equal(result.cause, "本次异常");
assert.deepEqual(result.web, {
  ...original, summary: details.summary,
  tsx: [original.tsx.split("\r\n")[0], ...define.lines, ...replace.lines, "}"].join("\r\n"),
});
assert.equal(original.tsx.split("\r\n").length, 5);
console.log("PASS 行号以原稿为准，多处乱序替换保留空行、换行符及样式，说明不回显原始异常");

for (const [edits, pattern] of [
  [[], /未提供/],
  [[patch(0, 1, ["x"])], /格式/],
  [[patch(4, 3, [])], /超出/],
  [[patch(4, 20, [])], /超出/],
  [[define, patch(3, 4, [])], /重叠/],
  [[patch(2, 2, ["2|  const values = [];"])], /前缀/],
  [[patch(2, 2, ["a\nb"])], /逐行/],
  [[patch(2, 2, ["  const values = [];"])], /有效源码变更/],
  [[{ ...define, file: "src/styles.css" }], /格式/],
]) {
  assert.throws(() => applyRepair(original, message, { ...details, edits }),
    err => err instanceof PatchIssue && pattern.test(err.message));
}
assert.throws(() => applyRepair(original, message, { ...details, edits: [define], css: "" }), PatchIssue);
console.log("PASS 空改动、非法字段、越界、重叠、附带行号的替换和跨文件修改全部拒绝");
