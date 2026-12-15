// 离线真实 Chromium。只在内存比较截图，不写文件、不输出图像内容。
import assert from "node:assert/strict";
import { isolated, seed } from "./test-p04-fixtures.mjs";

process.env.ATOMS_LLM_DISABLED = "1";
const env = await isolated();
const { capturePreview, inspectPreview, runChecks } = env.qa;
const shot = async (sample, viewport = "desktop") => {
  const result = await capturePreview({ ...sample, viewport });
  assert.ok(result.image.startsWith("data:image/png;base64,"));
  assert.ok(result.image.length < 3_740_000);
  const png = Buffer.from(result.image.slice(22), "base64");
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [result.width, result.height]);
  assert.deepEqual([result.width, result.height], viewport === "desktop" ? [1120, 800] : [390, 844]);
  assert.ok(result.elements.length && result.elements.length <= 600);
  assert.equal(new Set(result.elements.map(e => e.ref)).size, result.elements.length);
  assert.ok(result.elements.every(e => e.inView > 0 && e.visible && e.x < result.width && e.y < result.height));
  assert.doesNotMatch(JSON.stringify(result.elements) + result.summary, /private-marker|example\.invalid|blob:|https?:/);
  return result;
};
const sample = async (secret, extra = "") => seed(env, "site", ["展示", "检查标题和控件",
  [
    "export default function App(){return <main>",
    "<h1>信息概览</h1><section>",
    "<button>查看</button><aside>遮挡区域</aside></section>",
    "<input defaultValue='" + secret + "'/><textarea defaultValue='" + secret + "'/>",
    "<input type='password' defaultValue='" + secret + "'/><select><option>" + secret + "</option></select>",
    "<p>" + secret + "@example.invalid</p><p>token: " + secret + "</p>",
    "<p data-private='true'>" + secret + "</p><p contentEditable>{'" + secret + "'}</p>",
    "</main>}",
  ].join("\n"), { css:[
    "h1 {font-size:28px;line-height:42px;font-weight:700;color:#111;background:#fff;margin:0}",
    "input,textarea,select,p {width:230px;height:28px;margin:0;display:block;box-sizing:border-box}",
    "section {position:relative; width:240px; height:80px}",
    "button,aside {position:absolute;left:24px;top:8px;width:100px;height:40px;padding:0}",
    "aside {background:#bbb;z-index:2}",
    "@media(max-width:430px) {h1 {font-size:21px}}", extra,
  ].join("\n") }]);

const base = await sample("private-marker-A");
const first = await shot(base);
const second = await shot(await sample("private-marker-B"));
assert.ok(first.image === second.image, "仅更换敏感内容时画面应一致");
const button = first.elements.find(e=>e.tag==="button");
assert.deepEqual([button.x,button.y,button.width,button.height], [24,50,100,40]);
assert.equal(button.covered,100);
assert.equal(button.overlap,100);
const title = first.elements.find(e=>e.tag==="h1");
assert.deepEqual([title.lines,title.fontSize,title.fontWeight,title.lineHeight], [1,28,700,42]);
assert.match(first.summary,/遮挡/);
const mobile = await shot(base,"mobile");
assert.equal(mobile.elements.find(e=>e.tag==="h1").fontSize,21);
assert.equal(mobile.elements.find(e=>e.tag==="button").ref,button.ref);
const checks = [
  {id:"canHit",ref:button.ref,metric:"covered",op:"=",value:0},
  {id:"overlap",ref:button.ref,metric:"overlap",op:"=",value:0},
  {id:"readable",ref:title.ref,metric:"lineHeight",op:">=",value:32},
];
const marked = await inspectPreview({...base,tests:checks});
assert.deepEqual(marked.checks.map(c=>c.status),["failed","failed","passed"]);
assert.ok(!("image" in marked) && !JSON.stringify(marked).includes("data:image/"));
const repaired = await sample("private-marker-C", "aside {left:130px}");
const updated = await shot(repaired);
assert.ok(first.image !== updated.image, "调整可见布局应产生不同截图");
assert.deepEqual((await inspectPreview({...repaired,tests:checks})).checks.map(c=>c.status),checks.map(()=>"passed"));
await assert.rejects(capturePreview({...base,signal:AbortSignal.abort()}),/取消/);
await assert.rejects(capturePreview({...base,timeoutMs:0}),/未取得/);
console.log("PASS 首屏脱敏、视口坐标、移动布局、控件遮挡实测和同引用复测，普通观察不携带像素");

for (const kind of ["tool","general","data"]) {
  const app = await seed(env,kind);
  const screen = await shot(app);
  assert.ok(screen.elements.some(e=>e.target?.startsWith("@button:")));
}
console.log("PASS 交互工具、通用前端和隔离数据应用的实际首屏");

const scene = secondObject => [
  "export default function App(){const ref=useRef<HTMLCanvasElement>(null);",
  "useEffect(()=>{const c=ref.current!.getContext('2d')!;let x=10;",
  "function paint(){c.fillStyle='#eee'; c.fillRect(0,0,360,220); c.fillStyle='#222';",
  "c.fillRect(x,20,20,20);"+(secondObject ? "c.fillRect(310-x,140,20,20);" : "")+"x+=6}",
  "paint();const t=setInterval(paint,80);return ()=>clearInterval(t)},[]);",
  "return <main><canvas ref={ref} width={360} height={220}/></main>}",
].join("\n");
const plan = {goal:"检查连续位移",digest:"motion",viewport:"desktop",steps:[{action:"wait",ms:800}],
  checks:[{id:"motion",assert:"motion",target:"@canvas",after:1,role:"goal",title:"连续位移",required:true}]};
const multi = await seed(env,"game",["动画","多个移动对象",scene(true)]);
assert.ok((await shot(multi)).elements.some(e=>e.tag==="canvas"&&e.width===360));
const ambiguous = (await runChecks({...multi,plan}))[0];
assert.equal(ambiguous.status,"needs_review");
assert.match(ambiguous.actual,/帧内容变化 [1-9]\d* 次.*2 个对象.*无法锁定唯一运动轨迹/);
const single = await seed(env,"game",["动画","单个对象",scene(false)]);
assert.equal((await runChecks({...single,plan}))[0].status,"passed");
console.log("PASS 游戏画布单目标连续运动与多目标歧义，帧变化不代替位移证明");
