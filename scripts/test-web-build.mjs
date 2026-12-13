// Node 24. 只操作临时 SQLite，浏览器验证可加 --browser，不启动服务或调用模型。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { pythonExecutable } from "../src/lib/qa/python.ts";

process.env.ATOMS_DATA_DIR = await mkdtemp(join(tmpdir(), "atoms-web-check-"));
process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_CONCURRENCY = "4";
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
    return next(name, ctx);
  },
});
const { webFiles, buildWeb, legacyPreview } = await import("../src/lib/web/build.ts");
const { webResponse } = await import("../src/lib/web/render.ts");
const { BuildError, buildProject } = await import("../src/lib/builder.ts");
const { DB_TS } = await import("../src/lib/platform.ts");
const { applicationPage, historyPage, resourcePage } = await import("../src/lib/app-page.ts");
const store = await import("../src/lib/store.ts");
hook.deregister();

const web = {
  title: "画布 & 计数", kind: "tool", summary: "本地交互", accent: "#137b58",
  css: "button { color:var(--accent) } svg { fill: url(#fill) }",
  tsx: [
    'import {useEffect as mounted} from "react";',
    'export default function App() {',
    '  const [n, set] = useState(0);',
    '  const [broken, setBroken] = useState(false);',
    '  const marker = React.useRef<HTMLInputElement>(null);',
    '  const canvas = React.useRef<HTMLCanvasElement>(null);',
    '  mounted(() => { const c = canvas.current?.getContext("2d"); c?.fillRect(1,1,4,4); }, []);',
    '  if (broken) throw new Error("渲染中断");',
    '  return <main><button id="count" onClick={() => {',
    '    const context = new AudioContext(); context.close();',
    '    window.setTimeout(() => set(n+1), 15);',
    '  }}>计数 {n}</button><canvas ref={canvas}/>',
    '    <svg><defs><linearGradient id="fill"><stop stopColor="red"/></linearGradient></defs><circle r="10"/></svg>',
    '    <span>{"</ScRiPt>"}</span>',
    '    <input aria-label="测试标记" ref={marker}/>',
    '    <button onClick={() => {',
    '      console.info("计数信息", n);',
    '      console.warn("计数警告 token=" + marker.current?.value);',
    '    }}>写日志</button>',
    '    <button onClick={() => { throw new Error("点击中断"); }}>触发事件错误</button>',
    '    <button onClick={() => { void Promise.reject(new Error("异步中断")); }}>触发异步错误</button>',
    '    <button onClick={() => setBroken(true)}>触发渲染错误</button>',
    '  </main>;',
    '}',
  ].join("\n"),
};
const files = webFiles(web);
assert.deepEqual(Object.keys(files), ["src/main.tsx", "src/App.tsx", "src/styles.css"]);
const artifact = await buildWeb(files);
assert.equal(artifact.web, true);
assert.equal(artifact.hash, store.digest(JSON.stringify(files)));
assert.ok(artifact.js.length && artifact.css.length);
assert.ok(artifact.previewMap.files.includes("src/App.tsx"));
assert.ok(artifact.previewMap.files.every(f => f.startsWith("src/")));
assert.doesNotMatch(artifact.js, /sourceMappingURL/);
const oldFiles = { ...files, "src/main.tsx": files["src/main.tsx"].replace(
  /onUncaughtError\(error\).*?fail\(\); \}/, "onUncaughtError: fail") };
const old = { web: true, hash: store.digest(JSON.stringify(oldFiles)), js: "void 0", css: "", ms: 0 };
assert.equal((await legacyPreview(oldFiles, old)).js, artifact.js);
assert.equal((await legacyPreview(files, old)), old);
assert.equal(await legacyPreview({ ...oldFiles, "src/App.tsx": "mismatch" }, old), old);
console.log("PASS 旧入口仅对匹配的 Web 源码补建预览，校验失败保留原产物");
const simple = webFiles({ ...web, tsx: "export default () => <strong>独立 JSX</strong>", css: "" });
assert.equal((await buildWeb(simple)).web, true);
assert.equal((await buildWeb({ ...files, "src/App.tsx":
  'import React from "react"; export default function App(){ return <span>{React.version}</span> }' })).web, true);
console.log("PASS 固定入口、React 自动 JSX、hooks、CSS、版本哈希和零样式构建");

async function refuse(changes, expected, line) {
  await assert.rejects(buildWeb({ ...files, ...changes }), error => {
    assert.ok(error instanceof BuildError);
    const item = error.issues[0];
    assert.equal(item.file, "src/" + expected, item.message);
    if (line) assert.equal(item.line, line);
    assert.ok(item.message.length > 0 && item.message.length <= 320);
    assert.ok(!item.message.includes(process.cwd()));
    return true;
  });
}
await refuse({ "src/main.tsx": "export default 1" }, "main.tsx");
await refuse({ "src/extra.ts": "" }, "main.tsx");
await refuse({ "src/App.tsx": "x".repeat(132000) }, "App.tsx");
await refuse({ "src/App.tsx": "export default function App(){\nreturn <strong>;\n}" }, "App.tsx");
await refuse({ "src/App.tsx": "const App = () => <p/>" }, "App.tsx");
for (const line of [
  'import {createRoot} from "react-dom/client"', 'import "./styles.css"', 'import "node:fs"',
  'import("missing")', 'require("missing")', 'fetch("/api")', 'window.localStorage.getItem("a")',
  'window.parent.postMessage({}, "*")', 'window.open("#")', 'alert("no")', 'eval("1")', 'location.href = "/"',
  'document.createElement("script")', 'const element = <iframe/>', 'const pic = <img src="/offsite.png"/>',
]) {
  await refuse({ "src/App.tsx": "export default function App(){return <div/>}\n" + line }, "App.tsx", 2);
}
for (const css of ['@import "other.css";', 'body{background:url("/asset.png")}']) {
  await refuse({ "src/styles.css": css }, "styles.css");
}
console.log("PASS 非法入口、包、文件、网络、存储、脚本和嵌入被拒绝，构建错误包含源码位置");

const tricky = webResponse({
  title: "</title><script>untrusted()</script>", accent: "</style>", artifact: {
    ...artifact, css: 'p::before{content:"</style>"}', js: 'console.log("</sCrIpT>")\r\n',
  },
}, true);
const html = await tricky.text();
assert.equal((html.match(/<script>/gi) ?? []).length, 1);
assert.equal((html.match(/<\/script>/gi) ?? []).length, 1);
assert.equal((html.match(/<\/style>/gi) ?? []).length, 2);
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
assert.ok(tricky.headers.get("content-security-policy").includes(
  "'sha256-" + createHash("sha256").update(script).digest("base64") + "'"));

const owner = "test-owner";
function seed(w, source, result) {
  const id = store.uid("p_");
  const now = Date.now();
  const p = { id, name: "项目", slug: store.uid("app"), prompt: "示例", spec: null,
    status: "draft", createdAt: now, updatedAt: now };
  const task = { id: store.uid("run_"), projectId: id, mode: "create", status: "queued", phase: "queued",
    prompt: "示例", model: "test", credits: 0, costUsd: 0, repairRound: 0, cancelRequested: false,
    startedAt: now, heartbeatAt: now };
  store.beginRun(task, { owner, project: p });
  for (const phase of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(task.id, phase, phase);
  store.commitVersion(task, "首版", { appName: w?.title ?? "示例", tagline: w?.summary ?? "示例", accent: web.accent, pages: [],
    collections: [], ...(w ? { web: w } : {}) }, source, result);
  const v = store.listVersions(id)[0].id;
  const live = store.publish(id, v, null);
  const share = store.changeShare(id, owner, { action: "share", expectedRevision: null,
    expectedDeploymentId: live.deploymentId, title: "示例", author: "测试", description: "", category: "工具", allowRemix: true });
  const project = store.ownedProject(owner, id);
  return [
    applicationPage(project, owner, "preview"), historyPage(project, owner, v),
    applicationPage(project, "visitor", "live"), resourcePage(share.id, "visitor"),
  ];
}

const pages = seed(web, files, artifact);
const database = new DatabaseSync(join(process.env.ATOMS_DATA_DIR, "platform.sqlite"), { readOnly: true });
const grants = () => database.prepare("SELECT count(*) AS n FROM grants").get().n;
assert.equal(grants(), 0);
let preview;
for (const [i, page] of pages.entries()) {
  assert.equal(page.status, 200);
  const csp = page.headers.get("content-security-policy");
  assert.match(csp, /sandbox allow-scripts;/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /script-src 'sha256-/);
  assert.doesNotMatch(csp, /allow-same-origin|allow-forms|allow-modals|unsafe-eval/);
  assert.ok(csp.includes(i === 2 ? "frame-ancestors 'none'" : "frame-ancestors 'self'"));
  const body = await page.text();
  assert.equal(body.includes("atoms:log"), i === 0);
  const inline = body.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\r\n?/g, "\n");
  assert.ok(csp.includes("'sha256-" + createHash("sha256").update(inline).digest("base64") + "'"),
    "浏览器换行规范化后，内联脚本必须与页面摘要一致");
  assert.doesNotMatch(body, /window\.__ATOMS__|token: "[0-9a-f]{64}"/);
  if (!i) preview = { html: body, headers: Object.fromEntries(page.headers) };
}
const original = {
  "src/db.ts": DB_TS,
  "src/styles.css": "button { padding: 10px; }\nbody { margin: 0; }",
  "src/main.tsx": [
    'import "./styles.css";',
    'import { db } from "./db";',
    'const button = document.createElement("button");',
    'button.textContent = "检查数据请求";',
    'button.onclick = () => {',
    '  console.warn("数据请求开始");',
    '  void db.list("missing").catch(() => {});',
    '};',
    'document.getElementById("root")!.append(button);',
  ].join("\n"),
};
const dataArtifact = await buildProject(original);
assert.ok(dataArtifact.previewMap.files.includes("src/main.tsx"));
for (const [i, page] of seed(null, original, dataArtifact).entries()) {
  assert.equal(page.status, 200);
  const dataHtml = await page.text();
  assert.equal(dataHtml.includes("atoms:log"), i === 0);
  assert.match(dataHtml, /token: "[0-9a-f]{64}"/);
  assert.match(page.headers.get("content-security-policy"), /connect-src 'self'/);
}
assert.equal(grants(), 4);
database.close();
console.log("PASS 草稿、历史、线上和社区均无 Web 令牌，四种旧应用授权保留，转义与脚本摘要一致");

if (process.argv.includes("--browser")) {
  const result = spawnSync(pythonExecutable(), ["-X", "utf8", "-c", [
    "import sys, json",
    "from playwright.sync_api import sync_playwright, expect",
    "fixture = json.load(sys.stdin)",
    "with sync_playwright() as p:",
    "    b = p.chromium.launch(headless=True)",
    "    page = b.new_page()",
    "    page.set_default_timeout(6000)",
    "    errors, requests = [], []",
    "    page.on('pageerror', lambda e: errors.append(str(e)))",
    "    def route(r):",
    "        path = r.request.url",
    "        if path == 'http://127.0.0.1/':",
    "            r.fulfill(content_type='text/html', body='<script>window.events=[];onmessage=e=>events.push(e.data.type)</script><iframe src=\"/app\" sandbox=\"allow-scripts\"></iframe>')",
    "        elif path == 'http://127.0.0.1/app':",
    "            r.fulfill(headers=fixture['headers'], body=fixture['html'])",
    "        else:",
    "            requests.append(path)",
    "            r.abort()",
    "    page.route('**/*', route)",
    "    page.goto('http://127.0.0.1/')",
    "    frame = page.frames[1]",
    "    page.wait_for_function(\"events.includes('atoms:ready')\")",
    "    assert frame.evaluate('window.origin') == 'null'",
    "    assert frame.evaluate('typeof window.__ATOMS__') == 'undefined'",
    "    assert frame.locator('canvas').evaluate(\"c => c.getContext('2d').getImageData(1,1,1,1).data[3]\") == 255",
    "    expect(frame.locator('svg circle')).to_be_visible()",
    "    expect(frame.locator('#count')).to_have_css('color', 'rgb(19, 123, 88)')",
    "    frame.locator('#count').click()",
    "    expect(frame.locator('#count')).to_have_text('计数 1')",
    "    assert page.evaluate('events') == ['atoms:ready']",
    "    assert not errors and not requests, (errors, requests)",
    "    b.close()",
  ].join("\n")], { input: JSON.stringify(preview), encoding: "utf8", timeout: 30_000, windowsHide: true });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  console.log("PASS Chromium 不透明来源、就绪消息、Canvas、SVG、AudioContext、计时与点击，未发外部请求");
}
