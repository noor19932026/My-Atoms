import assert from "node:assert/strict";
import { registerHooks } from "node:module";
const hook=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name+=".ts";
  return next(name,ctx);
}});
const { inTurn, reuse }=await import("../src/lib/agents/turn-cache.ts");
hook.deregister();
let count=0;
const load=(key="a")=>reuse("build",key,async()=>({n:++count}),()=>true);
await inTurn(async()=>{
  const [a,b]=await Promise.all([load(),load()]);
  assert.equal(a.n,b.n);
  a.n=88;
  assert.equal((await load()).n,1);
  assert.equal((await load("b")).n,2);
  await assert.rejects(reuse("build","err",async()=>{throw Error("err");},()=>true));
  assert.equal((await load("err")).n,3);
  const c=new AbortController();
  c.abort();
  await assert.rejects(reuse("build","a",async()=>1,()=>true,c.signal));
});
assert.equal((await inTurn(()=>load())).n,4);
console.log("PASS 同轮并发取证合并，版本、失败、取消、跨轮与可变结果隔离");
