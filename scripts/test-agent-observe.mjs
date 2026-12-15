// 本地隔离的观察器回归，只验证工具行为。不会连接模型或启动平台服务。
import assert from "node:assert/strict";
import { isolated, seed } from "./test-p04-fixtures.mjs";

process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const { inspectPreview, validPreviewTests } = env.qa;
const tsx = [
  "export default function App(){",
  "  return <main>",
  "    <h1>private-marker</h1><section>{[0,1,2].map(r=><div key={r}>",
  "      {[0,1,2,3,4].map(c=><span key={c}>{r*5+c}</span>)}",
  "    </div>)}</section>",
  "    <button disabled>private-marker</button><input type='password' defaultValue='private-marker'/>",
  "    <input defaultValue='private-marker'/><p hidden>private-marker</p>",
  "  </main>",
  "}",
].join("\n");
const css = [
  "main { background:white } h1 { color:#fefefe; font-size:38px }",
  "section { display:grid; grid-template-columns:repeat(5,1fr); grid-template-rows:repeat(3,1fr); width:500px; height:300px }",
  "section div { display:flex } section span { flex:1; border:1px solid #aaa }",
].join("\n");
const base = await seed(env, "tool", ["矩阵", "检查排列及可读性", tsx, { css }]);
const inspect = async (app, options) => {
  const before = JSON.stringify(app.artifact);
  const result = await inspectPreview({ spec:app.spec, artifact:app.artifact, ...options });
  assert.equal(JSON.stringify(app.artifact), before);
  assert.doesNotMatch(JSON.stringify(result), /private-marker|data:image|blob:|file:\/\/|debug\.invalid/);
  return result;
};
const first = await inspect(base);
assert.equal(first.status, "ready", first.summary);
assert.match(first.screenshotHash, /^[0-9a-f]{64}$/);
const find = tag => first.elements.find(el => el.tag === tag);
assert.equal(first.elements.filter(el => el.tag === "input").length, 1);
assert.equal(find("button").disabled, true);
assert.equal(find("button").target, "@button:1");
assert.equal(find("input").target, "@input:1");
assert.equal(find("p").visible, 0);
assert.equal(find("h1").fontSize, 38);
assert.ok(find("h1").contrast < 1.1);
assert.equal(find("section").rows, 1);
assert.equal(find("section").cols, 15);
assert.equal(find("section").cells, 15);
console.log("PASS 首屏布局、样式、控件、截图摘要和隐私过滤");

const tests = [
  { id:"contrast", ref:find("h1").ref, metric:"contrast", op:">=", value:4.5 },
  { id:"lines", ref:find("section").ref, metric:"rows", op:"=", value:3 },
  { id:"columns", ref:find("section").ref, metric:"cols", op:"=", value:5 },
  { id:"width", ref:find("section").ref, metric:"width", op:"<=", value:500 },
  { id:"horizontal", ref:find("root").ref, metric:"overflowX", op:"=", value:0 },
  { id:"hidden", ref:find("p").ref, metric:"visible", op:"=", value:0 },
];
assert.ok(validPreviewTests(tests));
const check = async (app, viewport="desktop") => (await inspect(app,{ tests, viewport })).checks.map(r=>r.status);
assert.deepEqual(await check(base,"mobile"), ["failed","failed","failed","passed","failed","passed"]);
const fixed = await seed(env, "tool", ["矩阵", "调整排版", tsx,
  { css:css+"\nsection div{display:contents} section{max-width:100%} h1{color:#222}" }]);
const after = await inspect(fixed, { tests });
assert.equal(after.status, "ready");
assert.equal(after.elements.find(e => e.tag==="section").regular, 1);
assert.deepEqual(after.checks.map(c=>c.status), tests.map(()=>"passed"));
assert.notEqual(after.screenshotHash, first.screenshotHash);
assert.deepEqual(await check(fixed,"mobile"), tests.map(()=>"passed"));
console.log("PASS 自定义断言检测三行五列排版、对比度和手机溢出，并在样式修改后复测");

const test = tests[0];
for (const invalid of [[test,test],Array(7).fill(test),null,{},[{...test,op:"||"}],[{...test,value:Infinity}],
  [{...test,ref:".any"}],[{...test,metric:"outerHTML"}],[{...test,js:"alert(1)"}],[{...test,id:"a<script>"}]]) {
  assert.equal(validPreviewTests(invalid),false);
  const report = await inspect(base,{tests:invalid});
  assert.equal(report.status,"unavailable");
  assert.ok(!report.screenshotHash);
}
const changed = await seed(env, "site", ["文章", "切换内容", tsx.replace("<h1>", "<h2>").replace("</h1>", "</h2>"), { css }]);
assert.equal((await inspect(changed,{tests:[test]})).checks[0].status,"needs_review");
const unknown = await seed(env, "site", ["文章", "渐变背景", tsx,
  { css:css+"\nmain { background:linear-gradient(to right, #999, #aaa) }" }]);
assert.equal((await inspect(unknown,{tests:[test]})).checks[0].status,"needs_review");
assert.equal((await inspect(base,{signal:AbortSignal.abort()})).status,"unavailable");
assert.equal((await inspect(base,{timeoutMs:0})).status,"unavailable");
console.log("PASS 非法测试、失效目标、不可测样式、取消与超时均不能判为通过");

const crash = await seed(env,"site",["故障", "验证首屏", [
  "export default function App(){",
  "  const [n]=useState(read()); const start=3;",
  "  function read(){return start}",
  "  return <h1>private-marker {n}</h1>",
  "}",
].join("\n")]);
const failed = await inspect(crash,{tests:[test]});
assert.equal(failed.status,"failed",failed.summary);
assert.ok(failed.evidence.some(row=>row.code==="runtime"&&row.location?.file==="src/App.tsx"));
assert.equal(failed.checks[0].status,"needs_review");
const startup = await seed(env,"site",["加载", "验证模块初始化",
  'const title = read(); function read():string { throw new Error("private-marker") } export default function App(){ return <h1>{title}</h1> }']);
const startupReport = await inspect(startup);
assert.equal(startupReport.status,"failed",startupReport.summary);
assert.ok(startupReport.evidence.some(e=>e.code==="runtime" && e.location?.file==="src/App.tsx"));
const blank = await inspect(await seed(env,"site",["空白", "检测空白页","export default function App(){ return null }"]));
assert.equal(blank.status,"failed");
assert.match(blank.summary,/首屏未显示内容/);
const data = await inspect(await seed(env,"data"));
assert.equal(data.status,"ready",data.summary);
assert.ok(data.elements.some(e=>e.tag==="button"));
console.log("PASS 区分预览运行异常和工具不可用，保留源码位置，数据应用使用隔离记录库");
