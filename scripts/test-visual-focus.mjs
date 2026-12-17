import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import sharp from "sharp";
import { isolated, seed } from "./test-p04-fixtures.mjs";
import { ancestors,atPoint,regionTargets } from "../src/lib/visual-target.ts";

process.env.ATOMS_LLM_DISABLED="1";
const env=await isolated();
const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name+=".ts";
  return next(name,ctx);
}});
const [{selectionImages},{issueVisualContext,resolveVisualInput,visualChangePrompt},{freezeGoals}]=await Promise.all([
  import("../src/lib/visual.ts"),import("../src/lib/agents/visual.ts"),import("../src/lib/agents/goals.ts")
]);
hooks.deregister();
const source=extra=>`export default function App(){
  return <main>
    ${extra}
    <section className="actions">
      <button id="begin">开始</button><button>暂停</button>
    </section>
    <canvas width="210" height="120"/>
    <svg width="110" height="110"><circle cx="45" cy="45" r="28"/></svg>
    <div className="front"/>
  </main>
}`;
const css="body{margin:0}\n.actions{display:flex;gap:10px;width:240px;height:60px}\nbutton{width:90px;height:40px}\n.front{position:absolute;top:0;left:0;width:96px;height:44px;background:green}";
const item=await seed(env,"general",["局部检查","控制区",source(""),{css}]);
const page=await env.qa.capturePreview(item);
const first=page.elements.find(e=>e.tag==="button");
assert.equal(first.sourceLine,5);
assert.ok(first.cssLines.includes(3));
assert.equal(atPoint(page.elements,30,20)[0].sourceLine,9);
assert.equal(ancestors(page.elements,first).at(-2).tag,"section");
assert.equal(page.elements.some(e=>"paintKeys" in e),false);
const second=await seed(env,"site",["测试","换位",source("<h1>欢迎</h1>"),{css}]);
const moved=await env.qa.capturePreview(second);
assert.equal(moved.elements.find(e=>e.tag==="button").ref,first.ref);
const row=moved.elements.find(e=>e.tag==="section");
const group=regionTargets(moved.elements,{x:row.x,y:row.y,width:191,height:41});
assert.equal(group.common?.tag,"section");
assert.equal(group.group.length,2);
console.log("PASS 真实命中采样避开遮挡，结构层级、组件行号、样式行号、共同父级与跨结构 ID");
for (const tag of ["canvas","svg"]) {
  const target=page.elements.find(e=>e.tag===tag);
  const region={x:target.x+10,y:target.y+10,width:60,height:52};
  const images=await selectionImages(page,region);
  const metadata=await sharp(Buffer.from(images[1].split(",")[1],"base64")).metadata();
  assert.deepEqual([metadata.width,metadata.height],[60,52]);
  assert.equal(images.length,2);
  const query={captureId:"test",versionId:item.saved.draftVersionId,viewport:"desktop",prompt:"放大两倍",region};
  const issue=box=>issueVisualContext(item.scope,page,{...query,region:box},
    {source:"layout",observations:[],suggestions:[],text:""},Date.now()+10000);
  const resolve=box=>resolveVisualInput(item.scope,"放大两倍",issue(box));
  const input=resolve(region);
  const plan=selected=>freezeGoals(input.prompt,{goals:[input.prompt],preserve:[]},selected,
    {operation:"scale",width:2,height:2,quote:"放大两倍",fit:false},false);
  assert.equal(input.selected.kind,"region");
  assert.equal(plan(input).layout.size,undefined);
  assert.ok(visualChangePrompt(input).includes("src/App.tsx"));
  const exact=resolve(target);
  assert.equal(exact.selected.kind,"element");
  assert.equal(plan(exact).layout.size,target.width*2+"x"+target.height*2);
}
const regionOnly={...page,elements:[]};
const context=issueVisualContext(item.scope,regionOnly,{captureId:"empty",versionId:item.saved.draftVersionId,
  viewport:"desktop",region:{x:2,y:4,width:60,height:50},prompt:"调整"},
  {source:"vision",focus:"左侧图案",observations:[],suggestions:[],text:""},Date.now()+10000);
assert.match(visualChangePrompt(resolveVisualInput(item.scope,"调整",context)),/左侧图案/);
console.log("PASS 无 DOM 信息时视觉定位线索仍可传递");
console.log("PASS Canvas 和 SVG 局部裁剪尺寸正确，内部选区不冒充元素，完整框选按实际布局换算");
