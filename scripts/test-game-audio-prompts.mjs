// 只验证指引、意图和调用证据。测试片段不运行，不读写项目，不访问模型或音频素材。
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-audio-prompts-"));
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
      name += name.endsWith("/modules") ? "/index.ts" : ".ts";
    return next(name, ctx);
  },
});
const [{ gameAudioIntent, discussion }, { webPrompt, boundaries, WebOutputError },
  { verifyGameAudio, verifyCandidate, generationIssue, gameSummary, webSummary }] = await Promise.all([
  import("../src/lib/web/directions/game.ts"), import("../src/lib/web/model.ts"), import("../src/lib/web/engine.ts"),
]);
hook.deregister();

const prompt = "做一个单机游戏，支持背景音乐和碰撞音效";
const plan = (input, previous, kind = "game") => webPrompt({ kind, prompt: input, previous });
const initial = plan(prompt);
assert.ok(initial.system.includes(boundaries));
assert.match(initial.system, /无需 import/);
assert.match(initial.system, /gameAudio\.play\('collision'\)/);
assert.match(initial.system, /先触发碰撞反馈，再调用 gameAudio\.stop/);
assert.match(initial.system, /不随发布/);
assert.match(discussion, /本地文件/);
assert.match(discussion, /缺少音轨仍可玩/);
assert.doesNotMatch(plan("做一个碰撞得分游戏").system, /gameAudio\./);
assert.doesNotMatch(plan("不要任何声音").system, /gameAudio\./);
assert.doesNotMatch(plan(prompt, undefined, "site").system, /gameAudio\./);
assert.equal(gameAudioIntent("不要背景音乐，只加碰撞音效").track, false);
assert.deepEqual([...gameAudioIntent("点击、碰撞和得分都需要音效").events].sort(), ["click", "collision", "score"]);
assert.deepEqual([...gameAudioIntent("碰撞、点击、得分音效").events].sort(), ["click", "collision", "score"]);
assert.deepEqual([...gameAudioIntent("点击开始、得分后触发碰撞音效").events], ["collision"]);
assert.equal(gameAudioIntent("不需要声音，也不要背景音乐").silent, true);
assert.equal(gameAudioIntent("改为静音模式").silent, true);
assert.equal(gameAudioIntent("背景音乐不需要，添加碰撞音效").track, false);
assert.equal(gameAudioIntent("无背景音乐，只加点击声").track, false);
assert.equal(gameAudioIntent("禁止生成音乐，增加得分音效").effects, true);
assert.equal(gameAudioIntent("背景音乐，吃物品和撞墙都有音效").track, true);
assert.equal(gameAudioIntent("添加本地音频导入功能").track, true);
assert.equal(gameAudioIntent("提供静音开关").silent, false);
assert.deepEqual([...gameAudioIntent("背景音乐，吃物品和撞墙都有音效").events].sort(), ["collision", "score"]);
console.log("PASS 区分游戏声音、静音、未请求、背景音轨及明确的交互事件");

const game = { kind: "game", title: "验收", accent: "#347638", summary: "已生成并内置音乐。", css: "main{}", tsx: "" };
const controls = ["start", "pause", "resume", "restart", "stop"].map(key => "gameAudio." + key + "();");
const track = { ...game, tsx: controls.join("\n") };
const wired = { ...track, tsx: track.tsx + "\ngameAudio.play('collision');" };
const sfx = "增加碰撞声音";
verifyGameAudio(game, "不要声音");
verifyGameAudio(game, "碰撞时加分");
verifyGameAudio(track, "支持导入自己的背景音轨");
verifyGameAudio(track, "不要音效，只要背景音乐");
verifyGameAudio(wired, prompt);
verifyGameAudio(wired, "保留原有音效，只改样式", wired);
verifyGameAudio(game, "移除声音", wired);
verifyGameAudio(wired, "增加游戏音效");
function fail(candidate, request, previous) {
  assert.throws(() => verifyGameAudio(candidate, request, previous), error => {
    assert.ok(error instanceof WebOutputError);
    const issue = generationIssue(error);
    assert.equal(issue.code, "behavior");
    assert.ok(!issue.message.includes("PrivateSource"));
    return true;
  });
}
for (const call of controls) {
  assert.ok(initial.system.includes(call.slice(0, -1)));
  fail({ ...wired, tsx: wired.tsx.replace(call, "") }, prompt);
}
fail(wired, "不要任何声音");
fail(wired, "做一个单机游戏");
fail(wired, "只加背景音轨");
fail(wired, "不要音效，只要背景音乐", wired);
fail(wired, "移除碰撞音效", wired);
fail(track, sfx);
fail(track, "增加声音");
fail(game, "支持 BGM");
fail(wired, "增加碰撞、得分音效");
fail({ ...track, tsx: track.tsx + "\n// PrivateSource gameAudio.play('collision')\n\"gameAudio.play('collision')\";" }, sfx);
await assert.rejects(verifyCandidate(game, { ...game, summary: "有碰撞音效", css: "main{color:red}" }, sfx, {}),
  error => error.code === "behavior" && error.message.includes("collision"));
console.log("PASS 创建和修改都核对生命周期与事件调用，注释、字符串和纯说明不能冒充接线");

assert.equal(plan("仅改手机布局，保留原有音效", wired).styleOnly, true);
assert.equal(plan("手机改为单列，同时增加碰撞音效", game).mixed, true);
assert.equal(plan("仅修改布局，另外需要碰撞声音", game).styleOnly, false);
const summary = webSummary({ web: wired }, prompt, false);
const proposal = gameSummary(wired, prompt, true);
assert.doesNotMatch(proposal, /已生成并内置音乐/);
assert.match(proposal, /确认使用权/);
assert.equal(webSummary({ web: { ...wired, summary: proposal } }, prompt, false), summary);
for (const text of ["碰撞", "声音", "确认有权使用", "选择本地音轨", "播放", "刷新", "不随发布或分享", "没有音轨也能玩"])
  assert.ok(summary.includes(text), text);
assert.doesNotMatch(summary, /已生成并内置音乐/);
assert.doesNotMatch(webSummary({ web: game }, "不要声音", false), /播放|内置音乐/);
assert.doesNotMatch(webSummary({ web: track }, "导入音轨", true), /已接入.*音效/);
console.log("PASS 保留布局与混合修改分流，反馈说明本地音轨授权、手动播放及不随发布传播");
