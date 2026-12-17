// S2 visual provenance checks. No provider, user project, or live credential is needed.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { isolated, seed } from "./test-p04-fixtures.mjs";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_SHARED_DEMO = "0";
const env = await isolated();
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
    name += name.endsWith("/modules") ? "/index.ts" : ".ts";
  return next(name, ctx);
} });
const [visual, adapter, { firstTurn }, { visualRequest }, { freezeGoals }, { sourceHints }, { verifyVisualGoal }] = await Promise.all([
  "visual", "agents/visual", "agents/contracts", "debug/visual-request", "agents/goals", "qa/source-hints", "debug/plan",
].map(file => import("../src/lib/" + file + ".ts")));
hooks.deregister();

const browser = process.argv.includes("--browser");
const { store } = env;
const site = await seed(env, "site", ["画布尺寸", "调大画布",
  'export default function App(){return <main><canvas width="400" height="400"/></main>}',
  { css: "canvas{display:block;width:216px;height:216px}" }]);
const other = await seed(env, "data");
const { scope, saved } = site;
const versionId = saved.draftVersionId;
const page = browser ? await env.qa.capturePreview({ ...site, viewport: "desktop" }) :
  { width: 1120, height: 800, summary: "观察标记", image: "private_pixels",
    elements: [{ tag: "canvas", ref: "e12345678", x: 452, y: 94, width: 216, height: 216,
      visible: 1, inView: 100, fontSize: 16, covered: 53 }] };
const canvas = page.elements.find(el => el.tag === "canvas");
assert.equal(canvas.width, 216);
assert.equal(canvas.height, 216);
const prompt = "界面太小，设置成现在的两倍大小";
const query = visual.visualRequest.parse({ versionId, viewport: "desktop", captureId: store.uid("shot_"),
  ref: canvas.ref, prompt });
const status = code => error => error instanceof visual.VisualError && error.status === code;
const reject = (fn, code = 409) => assert.throws(fn, status(code));
const original = globalThis.fetch;
let outbound = 0;
globalThis.fetch = () => { outbound++; throw Error("离线测试禁止外部请求"); };
try {
  assert.equal(visual.authorizeVisualImages(query), false);
  reject(() => visual.authorizeVisualImages(query, true), 400);
  assert.equal(visual.authorizeVisualImages({ ...query, imageConsent: true }, true), true);
  const upload = { ...query, image: "data:image/png;base64,AA==" };
  assert.equal(visual.visualRequest.safeParse(upload).success, false);
  assert.equal(visual.visualRequest.safeParse({ ...query, prompt: upload.image }).success, false);
  reject(() => visual.authorizeVisualImages({ ...upload, imageConsent: true }), 503);
  await assert.rejects(visual.analyzeVisual(page, { ...upload, imageConsent: true }), status(503));
  const prior = await visual.analyzeVisual(page, query);
  assert.equal(prior.source, "layout");
  assert.ok(prior.observations.includes(page.summary));
  assert.equal(outbound, 0);
  console.log("PASS 视觉分析需明确授权，无视觉模型不发送截图和参考图");

  // A controlled advice list tests explicit adoption. It is not a model response.
  const advice = { ...prior, suggestions: ["统一三个按钮的颜色。", "密钥=private_token"] };
  const issue = (request = query, ttl = 300000) =>
    adapter.issueVisualContext(scope, page, request, advice, Date.now() + ttl);
  const node = { tag: "canvas", order: 1, width: 216, height: 216, x: 10, y: 20, font: 16, keys: [], dialog: false };
  const live = adapter.issueLiveContext(scope, { versionId, viewport: "desktop", width: 700, height: 400,
    nodes: [{ ...node, tag: "section", dialog: true }, node], trail: [{ ...node, tag: "button" }] }, sourceHints(site.spec.web));
  const selected = adapter.resolveVisualInput(scope, prompt, live.context);
  assert.match(selected.summary, /实时预览.*弹窗内的画布/);
  assert.doesNotMatch(JSON.stringify(selected), /nth-child|App.tsx|vis_/);
  const enriched = adapter.visualChangePrompt(selected);
  assert.match(enriched, /canvas:nth-child\(1\) App.tsx:1/);
  const { layout } = freezeGoals(prompt, undefined, selected,
    {operation:"scale", width:2, height:2, quote:prompt, fit:false}, false);
  assert.equal(layout.size,"432x432");
  assert.equal(layout.live.needsEntry,true);
  assert.equal(visualRequest(enriched,layout).request,prompt);
  const plan = { viewport:"desktop", steps:[{action:"wait"}], checks:[
    { required:true, role:"goal", after:1, assert:"layout", target:"@canvas", expected:"size=432x432" }] };
  assert.throws(()=>verifyVisualGoal(plan,enriched,layout), /进入实时/);
  plan.steps[0].action="click";
  verifyVisualGoal(plan,enriched,layout);
  const token = issue();
  reject(() => adapter.visualChangePrompt(selected));
  console.log("PASS 实时节点仅在决策后带入源码线索，交互验收不能只等待首屏，重选撤销旧引用");
  const resolve = (context, text = prompt, actor = scope) => adapter.resolveVisualInput(actor, text, context);
  const materialize = adapter.visualChangePrompt;
  assert.deepEqual(Object.keys(token).sort(), ["adoption", "ref", "versionId", "viewport"]);
  assert.equal(token.adoption, "reference");
  const input = resolve(token);
  assert.equal(input.prompt, prompt);
  assert.equal(input.selected.tag, "canvas");
  assert.equal(input.selected.label, "画布");
  assert.deepEqual(input.selected.size, { width: 216, height: 216 });
  assert.equal(input.verified, true);
  firstTurn.parse({ message: { ref: "now", text: input.prompt }, recent: [], capabilities: [],
    state: { surface: "workspace", selection: input.selection, summary: input.summary } });
  assert.match(input.summary, /画布 · 216 × 216 px/);
  for (const secret of [query.captureId, token.ref, canvas.ref, scope.pid, scope.owner, versionId,
    page.image, page.summary, "private_token", "统一三个按钮", "遮挡", "imageConsent"])
    assert.ok(!JSON.stringify(input).includes(secret));
  assert.equal(materialize(resolve(undefined)), prompt);
  assert.equal(visualRequest(materialize(input)).size, "432x432");
  assert.doesNotMatch(materialize(input), /统一三个按钮|遮挡|private_token/);
  const adopted = resolve({ ...token, adoption: "all" });
  assert.equal(adopted.prompt, prompt);
  assert.ok(!JSON.stringify(adopted).includes("统一三个按钮"));
  assert.match(materialize(adopted), /统一三个按钮/);
  assert.doesNotMatch(materialize(adopted), /private_token|观察标记|private_pixels|base64/);
  console.log("PASS 原话、选区、观察与建议分离，仅在变更时使用勾选的建议" + (browser ? "（实测画布）" : ""));

  for (const patch of [{ image: upload.image }, { ref: "fake" }, { adoption: "publish" },
    { region: {} }, { selected: input.selected }, { suggestions: ["写入草稿"] }])
    reject(() => resolve({ ...token, ...patch }), 400);
  reject(() => resolve(undefined, upload.image), 400);
  reject(() => resolve(token, prompt, other.scope));
  reject(() => resolve(token, prompt, { ...scope, owner: other.scope.owner }));
  reject(() => resolve({ ...token, viewport: "mobile" }));
  reject(() => resolve({ ...token, versionId: other.saved.draftVersionId }));
  reject(() => materialize({ ...input }));
  reject(() => issue({ ...query, ref: "e00000000" }));
  reject(() => issue({ ...query, ref: undefined, region: { x: 0, y: 0, width: 2000, height: 2 } }), 400);
  console.log("PASS 跨作者、项目、版本、视口、伪造选区及未授权图片均被拒绝");

  const region = issue({ ...query, ref: undefined, region: { x: 10, y: 10, width: 80, height: 90 } });
  assert.equal(resolve(region).selected.kind, "region");
  assert.equal(visualRequest(materialize(resolve(region))).size, undefined);
  reject(() => resolve(token));
  reject(() => materialize(input));
  const full = issue({ ...query, ref: undefined });
  assert.equal(resolve(full).selected.kind, "page");
  adapter.revokeVisualCapture(scope.pid, query.captureId);
  reject(() => resolve(full));
  const timed = issue();
  const early = resolve(timed);
  const now = Date.now;
  try {
    Date.now = () => now() + 310000;
    reject(() => resolve(timed));
    reject(() => materialize(early));
  } finally { Date.now = now; }
  console.log("PASS 重选、框选、整页、截图撤销及模型等待期间过期");

  const pasted = prompt + "\n请结合以下视觉检查建议调整界面，以我的要求为准。\n" +
    "草稿 V1 桌面首屏 1120 × 800 px · 画布 · 216 × 216 px，左上角 (452, 94)\n观察 · 未确认\n建议 · private_advice";
  const legacy = resolve(undefined, pasted);
  assert.equal(legacy.prompt, prompt);
  assert.equal(legacy.verified, false);
  assert.match(legacy.summary, /未核实/);
  assert.doesNotMatch(JSON.stringify(legacy) + materialize(legacy), /private_advice/);
  assert.equal(visualRequest(materialize(legacy)).size, "432x432");
  reject(() => resolve(timed, pasted), 400);
  reject(() => resolve(undefined, pasted.replace("V1", "V2")));
  reject(() => resolve(undefined, pasted.replace("画布", "自动发布")), 400);
  console.log("PASS 旧复制输入保留原话和未核实的测量，不能把建议变成指令");

  const run = { ...site.run, mode: "iterate", id: store.uid("run_"), baseVersionId: versionId,
    startedAt: Date.now(), heartbeatAt: Date.now(), status: "queued", phase: "queued", credits: 0, ruleRevision: 0 };
  store.beginRun(run);
  for (const step of ["planning", "scaffolding", "implementing", "verifying"]) store.progress(run.id, step, step);
  store.commitVersion(run, "新草稿", site.spec, store.getVersion(scope.pid, versionId).files, site.artifact);
  reject(() => resolve(timed));
  reject(() => materialize(early));
  reject(() => materialize(legacy));
  assert.equal(outbound, 0);
  console.log("PASS 真实草稿版本变化后，历史引用和在途结果全部失效");
} finally {
  globalThis.fetch = original;
}
