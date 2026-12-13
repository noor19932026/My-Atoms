// Node 24 + Chromium。只编译内存中的受控测试源码，不启动网站、不读项目库、不调用模型。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

process.env.ATOMS_LLM_DISABLED = "1";
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
      name += name.endsWith("/modules") ? "/index.ts" : ".ts";
    return next(name, ctx);
  },
});
const [{ buildWeb, webFiles }, { prepareReplay, verifyReplay }, { PatchIssue }, { repairSummary },
  { checkMobileCandidate }] = await Promise.all([
  import("../src/lib/web/build.ts"), import("../src/lib/web/replay.ts"), import("../src/lib/web/repair-patch.ts"),
  import("../src/lib/orchestrator.ts"), import("../src/lib/qa/service.ts"),
]);
hook.deregister();

// 同一界面，只改变格式化逻辑。候选也要通过真实编译，避免把语法错误误当成回放失败。
const privateMarker = "ReplayPrivateDetail";
const parse = "const parsed = JSON.parse(text);";
const show = "setOutput(JSON.stringify(parsed, null, 2));";
const warn = 'setNotice("JSON 格式错误，请检查输入");';
const clear = 'setOutput("");';
const reset = 'setNotice("");';
const format = [parse, show, reset];
function guarded(onError, onSuccess = format) {
  return ["try {", ...onSuccess, "} catch {", ...onError, "}"];
}

async function fixture(lines) {
  const web = {
    title: "JSON 格式化工具", accent: "#136247", kind: "tool", summary: "格式化 JSON",
    css: "main { padding: 18px; }\npre { white-space: pre-wrap; }",
    tsx: [
      'import { useState } from "react";',
      "export default function App() {",
      '  const [text, setText] = useState("");',
      '  const [output, setOutput] = useState("");',
      '  const [notice, setNotice] = useState("");',
      "  function format() {",
      ...lines.map(line => "    " + line),
      "  }",
      "  return <main>",
      '    <textarea aria-label="JSON 输入" value={text} onChange={e => setText(e.target.value)}/>',
      "    <button onClick={format}>格式化</button>",
      '    {notice && <p role="alert">{notice}</p>}',
      "    <pre>{output}</pre>",
      "  </main>;",
      "}",
    ].join("\n"),
  };
  const artifact = await buildWeb(webFiles(web));
  assert.ok(artifact.previewMap?.files.includes("src/App.tsx"));
  return { artifact, web };
}

function safeDetail(detail) {
  assert.ok(typeof detail === "string" && detail.trim(), "缺少回放结论");
  for (const raw of [privateMarker, log.message, parse, process.cwd(), '{"value":42}', '{"next":73}']) {
    assert.ok(!detail.includes(raw), "回放结论泄露了原始日志、源码或本机路径");
  }
}

function parseFrame(app) {
  const source = app.web.tsx.split("\n");
  const line = source.findIndex(row => row.includes(parse)) + 1;
  assert.ok(line > 0);
  return { file: "src/App.tsx", line, column: source[line - 1].indexOf("parse(") + 1 };
}

const [original, fixed] = await Promise.all([fixture(format), fixture(guarded([clear, warn]))]);
const frame = parseFrame(original);
const log = { kind: "runtime", message: "", frames: [frame] };
try {
  JSON.parse("{");
} catch (error) {
  assert.ok(error instanceof SyntaxError);
  log.message = error.toString();
}
assert.match(log.message, /SyntaxError:.*JSON/);

const plan = await prepareReplay(original.artifact, original.web, log);
assert.equal(plan.status, "reproduced", "Chromium 必须先复现原版的解析异常");
const passed = await verifyReplay(plan, fixed.artifact, fixed.web);
assert.equal(passed.status, "passed");
safeDetail(passed.detail);
assert.ok(repairSummary({ replay: passed, verification: "请检查恢复操作" }).startsWith("修复已应用 · 已验证\n"));
assert.ok(repairSummary({ verification: "已验证" }).startsWith("修复已应用 · 待复测\n"));
console.log("PASS 真实构建与 Chromium 回放：原版复现异常，候选在错误时清除旧结果并提示，随后恢复正常输出");

for (const [label, app, evidence] of [
  ["非解析异常", original, { ...log, message: "TypeError: " + privateMarker }],
  ["无源码位置", original, { ...log, frames: [] }],
  ["错误源码行", original, { ...log, frames: [{ ...frame, line: 1, column: 1 }] }],
  ["故障无法重现", fixed, { ...log, frames: [parseFrame(fixed)] }],
]) {
  const unverified = await prepareReplay(app.artifact, app.web, evidence);
  assert.equal(unverified.status, "needs_review", label);
  safeDetail(unverified.detail);
  const result = await verifyReplay(unverified, fixed.artifact, fixed.web);
  assert.equal(result.status, "needs_review", label + "不能计为已通过");
  assert.ok(repairSummary({ verification: "已验证", replay: result }).startsWith("修复已应用 · 待复测\n"));
  safeDetail(result.detail);
}
console.log("PASS 错误类型或位置不符、原版无法复现均保留人工复核，候选通过也不冒充已验证");

// 拒绝理由也必须与被破坏的步骤相符，不能把浏览器故障或选择器失效计为成功拦截。
for (const [label, lines, reason] of [
  ["只检查空字符串", ["if (!text.trim()) return;", ...format], /运行异常|控制台错误/],
  ["吞掉异常而未提示", guarded([clear]), /可见错误提示/],
  ["提示但保留旧结果", guarded([warn]), /上一份|过期输出/],
  ["合法输入结果错误", guarded([clear, warn], [parse, 'setOutput("null");', reset]), /合法输入/],
  ["报错后无法再格式化", guarded([clear, warn], ["if (notice) return;", ...format]), /纠正输入|恢复/],
  ["恢复后错误提示残留", guarded([clear, warn], [parse, show]), /旧提示|恢复/],
  ["修复时引入新的异常", guarded(['throw new Error("' + privateMarker + '");']), /运行异常|控制台错误/],
]) {
  const candidate = await fixture(lines);
  await assert.rejects(verifyReplay(plan, candidate.artifact, candidate.web), error => {
    assert.ok(error instanceof PatchIssue, label + "必须作为可纠正的补丁错误返回");
    safeDetail(error.message);
    assert.match(error.message, reason, label + "的回放结果与预期不符");
    return true;
  }, label);
  console.log("PASS 拦截无效候选 · " + label);
}

// 编译成功的 CSS 可能仍然没有覆盖内联最小宽度。复用生产候选检查，不写入项目或验收记录。
const narrow = {
  ...fixed.web,
  tsx: fixed.web.tsx.replace("<main>", "<main style={{ minWidth: 900 }}>"),
  css: "main { box-sizing: border-box; max-width: 100%; }",
};
const overflow = await checkMobileCandidate(await buildWeb(webFiles(narrow)), narrow);
assert.equal(overflow.status, "failed");
assert.match(overflow.detail, /main 宽 900px，最小宽度 900px/);
narrow.css += "main { min-width: 0 !important; }";
assert.equal((await checkMobileCandidate(await buildWeb(webFiles(narrow)), narrow)).status, "passed");
console.log("PASS 窄屏候选检查识别内联最小宽度造成的溢出，并放行实际生效的样式");
