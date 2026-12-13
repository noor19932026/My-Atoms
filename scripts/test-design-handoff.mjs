// Exercise the real initial-run transaction against a throwaway database, without any model calls.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-design-handoff-"));
process.env.ATOMS_REQUESTS_PER_MINUTE = "1";
process.env.ATOMS_CONCURRENCY = "1";
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) {
      name += name.endsWith("/modules") ? "/index.ts" : ".ts";
    }
    return next(name, ctx);
  },
});
const [{ shouldPlan }, { handoff }, store] = await Promise.all([
  import("../src/lib/design/intent.ts"), import("../src/lib/design/handoff.ts"),
  import("../src/lib/store.ts"),
]);
hook.deregister();
for (const prompt of ["我想做一个游戏，但是还没有想好具体玩法，你帮我分析一下", "先别写代码，我们讨论一下",
  "做一个 H5 游戏", "请帮我规划一下我的个人官网", "做个网站", "我想做个小工具"]) {
  assert.equal(shouldPlan(prompt), true, prompt);
}
for (const prompt of ["做一个健身房预约系统", "做一个贪吃蛇游戏，手机滑动，支持暂停",
  "生成一个摄影作品集网站，按类别筛选", "做一个25分钟番茄钟", "做个费用分摊工具", "开发一款数据分析工具，绘制柱形图"]) {
  assert.equal(shouldPlan(prompt), false, prompt);
}
console.log("PASS 需求讨论意图、模糊想法和直接生成分流");

// 无模型时不得从旧讨论、离线卡或普通创建入口启动构建。
const owner = "offline";
const { createInitial } = await import("../src/lib/design/handoff.ts");
for (const prompt of ["做一个单屏贪吃蛇游戏", "做一个相册网站", "做倒计时工具", "做一个会员管理系统"]) {
  await assert.rejects(createInitial(owner, prompt), { status: 503 });
}
await assert.rejects(handoff(owner, { source: "rules" }, "游戏", () => assert.fail("不能绑定")), { status: 422 });
assert.equal(store.listProjects(owner).length, 0);
assert.equal(store.getBalance(owner), 100);
console.log("PASS 未配置模型时拒绝创建和旧规则交接，不创建项目或扣分");
