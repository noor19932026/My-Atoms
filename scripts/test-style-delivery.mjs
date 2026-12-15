// 离线回归，仅检查公共编辑与浏览器判定逻辑，不作为模型交付证据。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { isolated, seed } from "./test-p04-fixtures.mjs";
process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(name))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, ctx);
} });
const [{ cosmeticEdit }, { applyEdits, applyStyles, webPrompt }, { normalizeDiagnosis }, { checkPaint }] =
  await Promise.all(["web/change-intent", "web/model", "debug/diagnosis", "qa/paint"].map(s => import("../src/lib/" + s + ".ts")));
hook.deregister();
const feedback = "打开详情的时候，空状态背景色太浅了，看不清。给面板增加一个外围边框。";
for (const text of [feedback, "把侧栏底色加深，增加边框", "列表没有记录时，背景太浅，外框需要加边框。"])
  assert.ok(cosmeticEdit(text, false), text);
for (const text of ["颜色改深，同时增加重置按钮", "背景改为蓝色，再修改计算公式", "样式调整，点击后没反应",
  "背景太暗，支持快捷键", "背景变红，并且标题改为演示", "文字颜色上次修改没有生效，仍然看不清"])
  assert.ok(!cosmeticEdit(text, true), text);

const css = [".panel {","  padding:10px;","}",".panel .item.missing {","  height:60px; background:rgba(220,220,220,.2);","}"].join("\n");
const app = await seed(env, "site", ["目录", feedback, [
  "export default function App(){const [on,show]=useState(false);return <main style={{backgroundColor:'white'}}>",
  "<button onClick={()=>show(true)}>详情</button>",
  "{on&&<section className='panel'><div className='item missing'/></section>}</main>}",
].join("\n"), {css}]);
const before = app.spec.web;
const req = { kind:"site", prompt:feedback, previous:before, adaptive:true, styleProbe:{ open:[] } };
for (const kind of ["game", "tool", "general", "site"]) {
  assert.equal(webPrompt({ ...req, kind, previous:{ ...before,kind } }).styleOnly, true);
  assert.equal(webPrompt({ ...req, kind, previous:{ ...before,kind }, prompt:"背景过浅，同时新增下载按钮" }).styleOnly, false);
}
assert.equal(webPrompt({...req, prompt:"背景浅，增加一个保存按钮"}).styleOnly,false);
const bad = { file:"css", startLine:3, endLine:3, lines:["  border:2px solid blue;"] };
for (const edits of [[bad],[bad,{file:"css", startLine:4,endLine:4,lines:[".item { background:gray; }"]}]])
  assert.throws(() => applyEdits({ summary:"改外观",edits }, before,true),/规则边界/);
assert.throws(() => applyStyles({summary:"错误规则",css:".panel { .item {height:2px;}"},before),/不完整/);
console.log("PASS 外观描述中的状态条件、混合功能、丢失括号和两处互相抵消的错误补丁");
const report = normalizeDiagnosis({ reproduction:"unverified", next:"已定位到相关源码，正在结合反馈检查修改。",
  evidence:[1,2].map(id=>({id:"s"+id,source:"source",summary:"对应源码",location:{file:"src/styles.css",line:3}})),
  findings:[{status:"suspected",summary:"背景实测对比度为1.74",evidenceIds:["s1"]},
    {status:"suspected",summary:"样式规则可能有影响",evidenceIds:["s2","s1"]}] },true);
assert.equal(report.next,undefined);
assert.equal(report.evidence.length,1);
assert.deepEqual(report.findings.map(f=>f.evidenceIds),[["s1"]]);
console.log("PASS 历史证据去重、引用重定向、清理结束态及缺乏目标依据的对比度结论");
async function verify(delta, open=["详情"]) {
  const web = applyStyles({summary:"改外观",css:delta},before);
  assert.equal(web.tsx,before.tsx);
  assert.ok(web.css.startsWith(css+"\n"));
  const artifact = await env.web.buildWeb(env.web.webFiles(web));
  return checkPaint(app,{spec:{ ...app.spec,web }, artifact},feedback,open);
}
const ok=".panel .item.missing { background:#889; } .panel {border:2px solid #444;}";
const actual=await verify(ok);
assert.equal(actual.length,2);
assert.ok(actual.every(r=>r.status==="passed"),JSON.stringify(actual));
assert.match(actual[1].actual,/0 → 2 px/);
assert.ok((await verify(ok,[])).every(r=>r.status==="passed"));
assert.ok((await verify(ok.replace(".item.missing",".unseen"),[])).some(r=>r.status==="needs_review"));
assert.equal((await verify(ok.replace("#889","#eee")))[0].status, "failed");
const failed=await verify(".panel .item.missing { background:white; } .panel { border:2px solid transparent; }");
assert.ok(failed.every(r=>r.status==="failed"),JSON.stringify(failed));
const touching=await verify(ok.replace("border:2px solid #444","padding:0;border:2px solid #889"));
assert.equal(touching[1].status,"failed");
const unknown=await verify(".panel .item.missing {background:linear-gradient(red,blue)} .panel {border:2px solid #555}");
assert.equal(unknown[0].status,"needs_review");
console.log("PASS 真实浏览器点击详情后复测半透明底色和四边，透明边框、渐变与未到达目标均不误报通过");
