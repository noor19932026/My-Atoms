// Node 24。临时项目与真实构建。仅在无服务器测试中提供请求 Cookie，不替换作者鉴权或上下文。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-insights-"));
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (name === "next/headers") return { shortCircuit: true, url: "data:text/javascript," +
      encodeURIComponent("export const cookies=async()=>({get:()=>({value:globalThis.insightCookie})}),headers=async()=>new Headers()") };
    if (name.startsWith("@/")) name = pathToFileURL(join("src", name.slice(2) + ".ts")).href;
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const [store, { POST }, { buildWeb, webFiles }, { webResponse }, { report }, { readInspection }, python] = await Promise.all([
  import("../src/lib/store.ts"), import("../src/app/api/projects/[id]/insights/route.ts"),
  import("../src/lib/web/build.ts"), import("../src/lib/web/render.ts"),
  import("../src/lib/insights/report.ts"), import("../src/lib/insights/preview.ts"), import("../src/lib/qa/python.ts"),
]);
const { generateApp } = await import("../src/lib/codegen.ts");
hook.deregister();
const id = "local", stamp = Date.now();
const project = { id, slug: id, name: "测试", prompt: "输入数量并预览", status: "draft", spec: null, createdAt: stamp, updatedAt: stamp };
const run = { id: store.uid("run_"), projectId: id, prompt: project.prompt, status: "queued", phase: "queued",
  mode: "create", credits: 0, startedAt: stamp, heartbeatAt: stamp };
globalThis.insightCookie = "a".repeat(64);
const owner = store.digest("atoms_author:" + globalThis.insightCookie);
store.beginRun(run, { owner, project });
for (const stage of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(run.id, stage, stage);
const web = { title: "数量", summary: "核对数量", accent: "#115599", kind: "tool",
  tsx: `export default function App(){
    const [qty, setQty] = useState(3);
    const [other, setOther] = useState(5);
    function update() { if (other) setQty(42); }
    function unused() { setOther(44); }
    return <main><h2>明细</h2><label>数量<input value={qty} onChange={e=>setQty(e.target.value)}/></label>
    <label>数量<input value={other} onChange={e=>setOther(e.target.value)}/></label>
    <button onClick={()=>update()}>更新</button><button disabled>提交</button>
    <input type="password" placeholder="private-marker"/></main>
  }`, css: "main{min-width:900px}button,input{padding:10px}" };
const spec = { web, appName: web.title, tagline: web.summary, accent: web.accent, collections: [], pages: [] };
const files = webFiles(web);
const artifact = await buildWeb(files);
store.commitVersion(run, "首版", spec, files, artifact);
const current = store.ownedProject(owner, id);
const version = current.draftVersionId;
const before = () => JSON.stringify([store.listRuns(id), store.listVersions(id), store.listExchanges(id)]);
const initial = before();
const request = (query, v = version, origin = "https://test.invalid") =>
  POST(new Request("https://test.invalid/api/projects/local/insights", { method:"POST", headers:{origin, host:"test.invalid"},
    body: JSON.stringify({ version:v, query }) }), { params: Promise.resolve({id}) });
assert.equal((await request("","old")).status, 409);
assert.equal((await request("x".repeat(81))).status, 400);
assert.equal((await request("",version,"https://other.invalid")).status, 404);
globalThis.insightCookie = "b".repeat(64);
assert.equal((await request("")).status, 404);
globalThis.insightCookie = "a".repeat(64);
const main = await request("");
assert.equal(main.status, 200);
assert.match(main.headers.get("cache-control"), /no-store/);
const info = await main.json();
assert.match(JSON.stringify(info.modules), /qty/);
assert.match(JSON.stringify(info.findings), /同名/);
const path = info.paths.find(item => item.trigger === "更新");
assert.equal(path.effects.length,1);
assert.equal(path.effects[0].target,"写入状态 qty");
assert.deepEqual(path.effects[0].via,["update"]);
assert.equal(path.effects[0].branch,true);
assert.match(path.source, /^src\/App\.tsx:\d+$/);
assert.doesNotMatch(JSON.stringify(info), /private-marker|useState|setQty|export default|atoms_author|unused/);
const search = await (await request("更新")).json();
assert.ok(search.results.length && search.results.every(row => row.text.includes("更新")));
assert.equal(initial,before());
console.log("PASS 作者鉴权、拒绝跨站和过期草稿、真实项目上下文检索、零写入及重复绑定提示");
const fields = [{label:"选项",name:"item",type:"select",required:true}];
const data = { ...current, spec:{...spec, web:undefined, pages:[{title:"录入",collection:"t"}],collections:[{label:"表",name:"t",fields}]} };
const result = report(data, {components:[{label:"选项",type:"select"}],originalRequest:"password: private-marker",
  plan:{goal:"private-marker@example.com"}, constraints:["保留「缺失项」"],recent:[],changes:[]}, "",
  [{id:"r",kind:"type",fieldType:"number",collection:"t",field:"item",label:"选项应为数字"}]);
assert.equal(result.modules.length,1);
assert.equal(result.findings.length,3);
assert.ok(result.findings.some(item => item.title.includes("保护规则")));
const records = report(data,{components:[],changes:[],constraints:[],recent:[],originalRequest:""},"",[],generateApp(data.spec));
const submit = records.paths.find(row => row.event === "提交");
for (const op of ["新增记录","更新记录"]) assert.ok(submit.effects.some(e => e.target === op + " · t" && e.branch));
assert.ok(records.paths.some(row => row.effects.some(e => e.target === "删除记录 · t")));
console.log("PASS 真实源码追踪内联事件、局部函数、分支和状态写入，数据应用新增、更新和删除路径");
const defaults = report(current, { components:[{label:"数量",binding:"qty",type:"number",initial:"3"}],
  constraints:["「数量」默认值为5"],changes:[],recent:[],originalRequest:"" }, "");
assert.ok(defaults.findings.some(item => item.title.includes("默认值")));
const memory = report(current, { components:[],constraints:[],changes:[],recent:[],originalRequest:"",
  plan:{ decisions:[{question:"显示方式", answer:"保留明细", status:"confirmed"},
    {question:"显示方式", answer:"旧方式", status:"superseded"}]} }, "显示方式");
assert.deepEqual(memory.results,[{source:"讨论决策",text:"显示方式 · 保留明细"}]);
assert.doesNotMatch(JSON.stringify(result), /private-marker/);
const raw = {type:"atoms:inspection",id:"once",width:400,height:400,overflow:false,disabled:0,types:["button"]};
assert.equal(readInspection(raw,"stale"),undefined);
assert.equal(readInspection({...raw,types:["__proto__"]},"once"),undefined);
assert.equal(readInspection({...raw,selected:{tag:"button",order:99}},"once"),undefined);
assert.doesNotMatch(JSON.stringify(readInspection({...raw,text:"private-marker"},"once")),/private-marker/);
console.log("PASS 数据字段去重、选项缺失、保留要求、敏感内容与探针白名单");
if (process.argv.includes("--browser")) {
  const preview = webResponse({artifact,title:web.title,accent:web.accent,diagnostics:true},true);
  const visitor = webResponse({artifact,title:web.title,accent:web.accent},false);
  assert.doesNotMatch(await visitor.text(),/atoms:inspection/);
  const bundle = await build({stdin:{contents:`
    import {createRoot} from "react-dom/client";
    import "./src/app/globals.css";
    import PreviewPane from "./src/components/PreviewPane";
    import "./src/app/workspace.css";
    createRoot(document.querySelector("#test")).render(<PreviewPane url="/draft" webLabel="测试" insights={{
      url:"/api/projects/local",version:${JSON.stringify(version)},number:1,enabled:true,blocked:false,remaining:4000,
      locate:(file,line)=>document.body.dataset.source=file+":"+line,
      insert:text=>document.querySelector("textarea").value=text
    }}/>);`,loader:"tsx",resolveDir:process.cwd()},bundle:true,write:false,outdir:"out",jsx:"automatic",
    define:{"process.env.NODE_ENV":'"production"'},tsconfigRaw:{compilerOptions:{baseUrl:".",paths:{"@/*":["src/*"]}}}});
  const task = spawnSync(python.pythonExecutable(), ["-X","utf8","-B","scripts/test-insights-browser.py"], {
    input:JSON.stringify({html:await preview.text(),headers:Object.fromEntries(preview.headers),info,search,
      js:bundle.outputFiles.find(file=>file.path.endsWith(".js")).text,css:bundle.outputFiles.find(file=>file.path.endsWith(".css")).text}),
    encoding:"utf8",timeout:45000,windowsHide:true,env:{ ...python.browserEnvironment(),
      ATOMS_DATA_DIR:process.env.ATOMS_DATA_DIR, ATOMS_LLM_DISABLED:"1" } });
  console.log("浏览器验收目录", process.env.ATOMS_DATA_DIR);
  process.stdout.write(task.stdout || "");
  process.stderr.write(task.stderr || "");
  assert.equal(task.status,0);
}
