// 离线只检查拒绝策略，真实讨论与生成请使用 test-live-*.py --live。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

process.env.ATOMS_LLM_DISABLED = "1";
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const { discuss } = await import("../src/lib/design/agent.ts");
hook.deregister();
for (const model of [false, true]) {
  for (const prompt of ["我想做一款游戏", "我要更换产品方向", "做一个摄影作品集", "做一个番茄钟", "管理客户记录"]) {
    await assert.rejects(discuss({ prompt, plan: false, model }), /模型/);
  }
}
console.log("PASS 无模型时禁止使用硬编码的方案或问题列表");
