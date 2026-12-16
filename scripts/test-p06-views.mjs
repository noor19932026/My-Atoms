import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { isolated, seed } from "./test-p04-fixtures.mjs";
process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_SHARED_DEMO = "0";
const env = await isolated();
const hook = registerHooks({resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
  return next(name, ctx);
}});
const { workspaceHeader, lightContext } = await import("../src/lib/agents/workspace.ts");
hook.deregister();
const a = await seed(env,"tool"), b = await seed(env,"game");
const { owner, pid } = a.scope;
const base = a.saved.draftVersionId;
const card = env.store.saveReview(pid, { baseVersionId: base, prompt: "修改工具标题", changes: [], unchanged: [],
  source: "llm", model: "fixture", spec: a.spec, ruleRevision: 0 });
const turn = (kind,ref) => ({question: "刚才那个呢？",...lightContext(workspaceHeader(pid,owner,{kind,ref}))});
const candidate = turn("candidate",card.id);
assert.equal(candidate.lastTask,"waiting");
assert.equal(candidate.view,"candidate");
assert.equal(turn("draft",base).view,"draft");
assert.deepEqual(turn("history",base),{question:candidate.question,view:"history",recent:[]});
assert.throws(()=>turn("history",b.saved.draftVersionId));
assert.doesNotMatch(JSON.stringify(candidate),/tsx|export default|artifactHash|\bowner\b/);
env.store.cancelReview(pid,card.id);
assert.throws(()=>turn("candidate",card.id));
console.log("PASS 同句指向候选、草稿和历史对象，过期和跨项目拒绝");
