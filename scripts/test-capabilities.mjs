// Offline rule and diff checks. Never send model requests or write into a user's project.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-capabilities-"));
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
      name += name.endsWith("/modules") ? "/index.ts" : ".ts";
    return next(name, ctx);
  },
});
const [{ capabilityReply }, { limitRequest }, { noChangeFeedback }, { isAppQuestion }] = await Promise.all([
  import("../src/lib/chat/capabilities.ts"), import("../src/lib/web/intent.ts"),
  import("../src/lib/orchestrator.ts"), import("../src/lib/chat/answer.ts"),
]);
hook.deregister();

const question = "是否可以加入音乐效果。背景音乐和碰撞声音内容";
const scope = capabilityReply(question, "game");
assert.equal(scope.kind, "answer");
for (const term of ["碰撞", "主动操作", "有权使用", "本地音轨", "声音", "播放", "本次会话", "发布", "未修改草稿"]) {
  assert.ok(scope.text.includes(term), term);
}
for (const text of ["能否添加得分音效？", "能不能给游戏加音乐？", "如何加入背景音乐", "能否生成一首配乐？",
  "可以加入背景音乐和碰撞音效吗", "可不可以支持本地导入 BGM", "碰撞时能播放提示音吗？"]) {
  assert.equal(capabilityReply(text, "game")?.kind, "answer", text);
}
console.log("PASS 可行性咨询只解释能力、授权、用户操作及会话边界");

for (const text of ["帮我添加碰撞音效", "加入碰撞声音", "请增加本地自有音轨导入功能",
  "增加碰撞时的短促非音乐音效", "保持原有背景音乐，增加点击声", "添加非音乐的音频反馈",
  "加一个本地音乐选择和播放按钮", "支持选择有权使用的本地背景音乐，增加得分音效",
  "添加碰撞音效和本地音轨导入功能", "不要背景音乐，只加碰撞音效", "背景音乐不需要，添加碰撞音效", "不要接入支付和实时对战",
  "禁止生成音乐，增加得分音效", "无背景音乐，只加点击声", "移除所有声音", "不要接入微信支付，增加商品展示",
  "支持本地音频选择，不上传到服务器，不自动播放，不随发布传播", "只改主题色，保留原有音效"]) {
  assert.equal(capabilityReply(text, "game"), null, text);
  assert.equal(limitRequest(text), null, text);
  assert.equal(isAppQuestion(text), false, text);
}
console.log("PASS 明确音效、本地音轨导入、排除项及静音修改可继续原有审查");

for (const text of ["加入背景音乐和碰撞音效", "增加背景音乐，可以调音量", "生成一段游戏背景音乐",
  "帮我从外链加载背景音乐", "把本地音轨随游戏一起发布", "加载后自动播放用户选择的本地背景音乐",
  "给游戏配一段背景音乐", "创建一个带背景音乐的游戏", "自带BGM和撞击音效",
  "加入得分音效，同时接入微信支付", "接入在线支付", "加入实时对战"]) {
  const result = capabilityReply(text, "game");
  assert.equal(result?.kind, "unsupported", text);
  assert.match(result.text, /草稿保持不变/);
  assert.ok(limitRequest(text), text);
}
const mixed = capabilityReply("请添加背景音乐和碰撞音效", "game").text;
assert.match(mixed, /碰撞/);
assert.match(mixed, /本地.*导入/);
assert.match(mixed, /未执行修改/);
assert.match(capabilityReply("添加碰撞音效", "site").text, /仅面向 H5 游戏/);
console.log("PASS 混合需求不静默丢项，缺素材、外链、自动播放和随发布传播均先说明限制");

for (const text of ["那它每四轮会自动进入长休息吗？", "这个版本支持碰撞音效吗？", "为什么播放后没有声音？",
  "我的背景音乐在哪里关闭？", "帮我改成每三轮长休息", "做一个音乐节的宣传网站", "添加背景音乐字段",
  "把按钮文案改成背景音乐", "修改音效图标的颜色"]) {
  assert.equal(capabilityReply(text, "game"), null, text);
}
console.log("PASS 当前功能、使用方法、普通修改及文字标签留给项目路由");

const current = { web: { tsx: "a", css: "b" }, collections: [], pages: [] };
const unchanged = noChangeFeedback(current, undefined, false, false);
assert.match(unchanged, /当前草稿.*差异.*未创建新版本/);
assert.doesNotMatch(unchanged, /拒绝|额度|违规|已经实现|模型未/);
assert.match(noChangeFeedback(current, current, true, true), /待确认方案.*均已保留/);
assert.equal(noChangeFeedback({ ...current, web: { ...current.web, css: "c" } }, current, true, true), null);
assert.match(noChangeFeedback({ collections: [], pages: [] }, undefined, false, false), /模块、字段/);
console.log("PASS 区分与草稿或待确认方案无差异，提供重述建议，不推测模型原因");
