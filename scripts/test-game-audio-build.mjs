// Node 24。仅编译内存源码并核对响应，不运行生成脚本，不加载媒体或访问服务。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-game-audio-build-"));
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const [{ webFiles, buildWeb, legacyPreview }, { webResponse }, { BuildError }] = await Promise.all([
  import("../src/lib/web/build.ts"), import("../src/lib/web/render.ts"), import("../src/lib/builder.ts"),
]);
hook.deregister();

const app = "src/App.tsx";
const main = "src/main.tsx";
const digest = files => createHash("sha256").update(JSON.stringify(files)).digest("hex");
const base = { title: "点击测试", summary: "交互音效", accent: "#186c4a", css: "button{color:var(--accent)}" };
function filesFor(kind, body) {
  const tsx = [
    "export default function App() {",
    "  function handleClick() {",
    "    " + body,
    "  }",
    "  return <button onClick={handleClick}>开始</button>;",
    "}",
  ].join("\n");
  const files = webFiles({ ...base, kind, tsx });
  assert.equal(files[app], tsx, "应用源码应保持原样，能力绑定由固定入口完成");
  return files;
}

async function checkPage(artifact, preview) {
  const page = webResponse({ ...base, artifact, diagnostics: preview }, preview);
  assert.equal(page.status, 200);
  const html = await page.text();
  const policy = page.headers.get("content-security-policy").split(";").map(part => part.trim());
  for (const required of [
    "sandbox allow-scripts", "default-src 'none'", "connect-src 'none'", "object-src 'none'",
    "frame-src 'none'", "worker-src 'none'", "form-action 'none'", "script-src-attr 'none'",
    preview ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
  ]) assert.ok(policy.includes(required), required);
  const media = policy.filter(rule => rule.startsWith("media-src "));
  assert.ok(media.every(rule => ["media-src 'none'", "media-src blob:"].includes(rule)),
    "媒体不得允许远程地址或内嵌音轨");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  const hash = createHash("sha256").update(scripts[0][1]).digest("base64");
  assert.ok(policy.includes("script-src 'sha256-" + hash + "'"), "CSP 摘要需覆盖实际内联脚本");
  assert.doesNotMatch(html, /window\.__ATOMS__|x-app-token|data:audio\//i);
  assert.doesNotMatch(html, /(?:window|globalThis|self)\s*(?:\.gameAudio|\[['"]gameAudio['"]\])\s*=/);
}

const lifecycle = ["start", "pause", "resume", "restart", "stop"];
const effects = ["collision", "click", "score"];
const valid = filesFor("game", [
  ...lifecycle.map(name => "gameAudio." + name + "();"),
  ...effects.map(name => "gameAudio.play('" + name + "');"),
].join("\n    "));
const built = await buildWeb(valid);
assert.equal(built.web, true);
assert.equal(built.hash, digest(valid));
assert.ok(built.previewMap?.files.includes(app));
assert.ok(built.js.includes("data-atoms-sound"), "有效音效调用应包含宿主声音控件");
assert.ok(!Object.values(valid).some(source => source.includes("data-atoms-sound")), "宿主实现不写入应用文件");
assert.doesNotMatch(built.js, /\bgameAudio\.(?:start|pause|resume|restart|stop|play)\(/,
  "压缩产物不可残留未绑定的 gameAudio 调用");
await Promise.all([checkPage(built, true), checkPage(built, false)]);
console.log("PASS 游戏生命周期与三类音效由宿主绑定，预览和发布页保留沙箱及脚本摘要");

async function reject(files, label) {
  await assert.rejects(buildWeb(files), error => {
    assert.ok(error instanceof BuildError, label);
    assert.equal(error.issues[0]?.file, app, label);
    assert.ok(error.issues[0].line > 0, label);
    assert.doesNotMatch(JSON.stringify(error.issues), /media\.invalid|data:audio/i);
    return true;
  }, label);
}

const invalidCalls = [
  "const audio = gameAudio; audio.start();",
  "const play = gameAudio.play; play('score');",
  "const { play } = gameAudio; play('click');",
  "const gameAudio = { start() {} }; gameAudio.start();",
  "const key = 'play'; gameAudio[key]('click');",
  "gameAudio['play']('click');",
  "const effect = 'collision'; gameAudio.play(effect);",
  "gameAudio.play('unknown');",
  "gameAudio.play();",
  "gameAudio.play('score', 1);",
  "gameAudio.play(1);",
  "gameAudio.start('click');",
  "gameAudio.mute();",
  "gameAudio.play?.('collision');",
  "window.gameAudio.start();",
];
for (const body of invalidCalls) await reject(filesFor("game", body), body);
for (const kind of ["tool", "site", "general"]) {
  await reject(filesFor(kind, "gameAudio.play('click');"), kind);
}
console.log("PASS 非游戏越界引用、别名、动态访问、未知方法和错误参数均被拒绝");

// 只含无效或空的资源引用。没有音轨字节，且不会执行这些构建输入。
const unsupported = [
  "new AudioContext().close();",
  "new Audio();",
  "new window.AudioContext();",
  "const offline = OfflineAudioContext;",
  "const oscillator = OscillatorNode;",
  "const synth = ctx => ctx.createOscillator();",
  "const audio = <audio controls/>;",
  "const audio = document.createElement('audio');",
  "const upload = new FileReader();",
  "const link = <a href='https://media.invalid/sample'>试听</a>;",
  "const value = 'data:audio/wav;base64,';",
  "const upload = <input type='file'/>;",
  'const upload = <input type={"file"} accept="audio/*"/>;',
];
for (const body of unsupported) await reject(filesFor("game", body), body);
console.log("PASS 生成组件不能自建音频、加载外链或内嵌音轨，也不能自建文件选择器");

const plain = filesFor("tool", "new AudioContext().close();");
const tool = await buildWeb(plain);
assert.equal(tool.hash, digest(plain));
assert.ok(!tool.js.includes("data-atoms-sound"));
await checkPage(tool, false);
const silent = filesFor("game", "const points = 1;");
const quiet = await buildWeb(silent);
assert.equal(quiet.hash, digest(silent));
assert.ok(!quiet.js.includes("data-atoms-sound"), "无音效调用的游戏无需挂载声音控件");
const oldFiles = { ...plain, [main]: plain[main].replace(/onUncaughtError\(error\).*?fail\(\); \}/, "onUncaughtError: fail") };
assert.notEqual(oldFiles[main], plain[main]);
const saved = { web: true, js: "void 0", css: "", ms: 0, hash: digest(oldFiles) };
const rebuilt = await legacyPreview(oldFiles, saved);
assert.equal(rebuilt.js, tool.js, "旧版入口补建预览应沿用无游戏音频的工具路径");
assert.equal(saved.js, "void 0");
await checkPage(rebuilt, true);
console.log("PASS 无音效游戏与非游戏工具兼容，旧版入口只补建预览并保留快照");
