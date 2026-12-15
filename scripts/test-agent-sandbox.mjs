import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { isolated, seed } from "./test-p04-fixtures.mjs";

process.env.ATOMS_LLM_DISABLED="1";
const docker=process.argv.includes("--docker");
process.env.ATOMS_TEST_RUNNER=docker?"docker":"wasm";
const env=await isolated();
const hook=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes("/src/lib/")&&name.startsWith(".")&&!name.endsWith(".ts"))name+=".ts";
  return next(name,ctx);
}});
const [{testProgram,containerArgs},{workbench}]=await Promise.all([
  import("../src/lib/qa/test-sandbox.ts"),import("../src/lib/debug/workbench.ts"),
]);
hook.deregister();
const id="atoms-check-00000000-0000-0000-0000-000000000000";
const args=containerArgs(id,"node:24-alpine");
for(const option of ["--read-only","--network=none","--cap-drop=ALL","--pull=never","--user=65534:65534","--rm"])
  assert.ok(args.includes(option));
assert.throws(()=>containerArgs(id,"--privileged"));
const sample=await seed(env,"site",["纸笺","标题上方留白",
  "export default function App(){return <main><h1>纸笺</h1><p>今日记录</p></main>}",
  {css:"main{padding:36px}h1{font-size:28px}p{font-size:14px}"}]);
const input={spec:sample.spec,artifact:sample.artifact};
const page=await env.qa.inspectPreview(input);
assert.ok(page.ready);
const run=(program,signal)=>testProgram({id:"order",title:"标题在段落上方",program},page,signal);
const test='const a=facts.elements.find(x=>x.tag==="h1"),b=facts.elements.find(x=>x.tag==="p");return a&&b?a.y<b.y:null;';
assert.equal((await run(test)).status,"passed");
assert.equal((await run(test.replace("<b.y",">b.y"))).status,"failed");
assert.equal((await run("return facts.elements.find(e=>e.ref==='absent');")).status,"needs_review");
assert.equal((await run(test,AbortSignal.abort())).status,"needs_review");
if(!docker) {
  assert.equal((await run("const n=facts.elements.length;while(n){}")).status,"needs_review");
  assert.equal((await run("return facts.elements.length>0 && typeof process==='undefined' && typeof require==='undefined' && typeof fetch==='undefined';")).status,"passed");
}
const bench=workbench(input,env.web.webFiles(sample.spec.web));
assert.ok(await bench.execute({tool:"test",id:"custom",title:"段落位置",viewport:"desktop",program:test}));
assert.equal(bench.measures[0].results[0].status,"passed");
assert.ok(!JSON.stringify(bench.history).includes(test));
const web={...input.spec.web,css:"main{display:flex;flex-direction:column-reverse}"};
const changed=await bench.recheck({spec:{...input.spec,web},artifact:await env.web.buildWeb(env.web.webFiles(web))});
assert.equal(changed.checks[0].status,"failed");
process.env.ATOMS_TEST_RUNNER="off";
assert.equal((await run(test)).status,"needs_review");
console.log("PASS",docker?"Docker":"Wasm","独立程序实际执行、隔离与异常处理、使用修改前同一程序检查候选布局");
