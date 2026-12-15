import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { isolated, seed } from "./test-p04-fixtures.mjs";

const live = process.argv.includes("--live");
if (!live) process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
  return next(name, ctx);
} });
const { analyzeVisual, normalizeUpload, selectionOf } = await import("../src/lib/visual.ts");
hook.deregister();
const app = await seed(env, "site", ["色彩样张","识别阅读体验",
  "export default function App(){return <main><h1>周末工坊</h1><p>手作与自然</p><button>查看安排</button></main>}",
  { css:"main{background:#fff;padding:60px}h1{font-size:32px;color:#eee}p{font-size:16px;color:#333}button{background:#178481;color:#fff;padding:16px}" }]);
const shot = await env.qa.capturePreview({ spec:app.spec, artifact:app.artifact });
const query = { viewport:"desktop", ref:shot.elements.find(e=>e.tag==="h1").ref,
  prompt:"先看标题和浅底的可读性，再对照参考图给出改善建议。保留字号。" };
assert.throws(()=>selectionOf(shot,{region:{x:0,y:0,width:10000,height:5}}));
assert.throws(()=>selectionOf(shot,{ref:"e00000000"}));
assert.ok((await normalizeUpload(shot.image)).startsWith("data:image/jpeg;base64,"));
await assert.rejects(normalizeUpload("data:image/jpeg;base64,SGVsbG8="));
if (!live) {
  const report = await analyzeVisual(shot,query);
  assert.equal(report.source,"layout");
  assert.match(report.text,/对比度/);
  await assert.rejects(analyzeVisual(shot,{ ...query,image:shot.image }),/未配置/);
  console.log("PASS 本机选区边界、低对比度、无模型不发送上传图片及非法图片拒绝");
} else {
  const model = env.llm.visionStatus();
  assert.ok(model.enabled && model.provider === "DASHSCOPE" && model.model === process.env.LLM_VISION_MODEL);
  const reference = await env.qa.capturePreview({ spec:app.spec, artifact:app.artifact, viewport:"mobile" });
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (url, init) => {
    const request=JSON.parse(init.body);
    assert.equal(request.model,model.model);
    assert.equal(request.messages[1].content.filter(x=>x.type==="image_url").length,2);
    assert.equal(++calls,1);
    return original(url,init);
  };
  try {
    const result = await analyzeVisual(shot,{...query,image:reference.image});
    assert.equal(result.source,"vision");
    assert.match(result.text,/标题|对比|文字/);
    console.log("PASS",result.model, result.text.slice(0,240));
  } finally { console.log("VISION CALLS",calls); globalThis.fetch=original; }
}
assert.equal(env.store.listVersions(app.scope.pid).length,1);
assert.equal(env.store.pendingReview(app.scope.pid),null);
