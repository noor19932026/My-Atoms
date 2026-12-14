import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const hook = registerHooks({ resolve(name, context, next) {
  if (context.parentURL?.includes("/src/lib/") && name.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(name)) name += ".ts";
  return next(name, context);
} });
const [{ repairRange }, { sourceObservations }, { applyEdits, webPrompt }, { normalizeClockOrder },
  { normalizeFrameContinuity }] = await Promise.all([
  import("../src/lib/debug/repair-scope.ts"), import("../src/lib/debug/source-observations.ts"), import("../src/lib/web/model.ts"),
  import("../src/lib/debug/clock-order.ts"),
  import("../src/lib/debug/frame-continuity.ts"),
]);
hook.deregister();

const source = `export default function App(){
  const canvas = useRef(null), clock = useRef(0);
  const [active] = useState(false);
  const tick = useCallback((now) => {
    if (!active) return;
    const elapsed = now - clock.current;
    clock.current = now;
    if (elapsed < 95) return;
  }, []);
  useEffect(()=>{requestAnimationFrame(tick)}, [tick]);
  useEffect(()=>{canvas.current.getContext("2d").fillRect(0,0,10,10)}, []);
  return <canvas ref={canvas}/>;
}`;
const receipt = [
  { id:"frame", source:"browser", code:"frame", step:1, summary:"动画帧回调执行 1 次" },
  { id:"draw", source:"browser", code:"draw", step:0, summary:"画布只在初始化绘制" },
];
const evidence=sourceObservations({"src/App.tsx":source},receipt);
assert.ok(evidence.some(e=>e.code==="frame.premature-clock-reset"&&e.location.line===7));
assert.ok(evidence.some(e=>e.code==="callback.state-dependency"));
assert.ok(evidence.some(e=>e.code==="draw.mount-effect"));
const range=repairRange(source,evidence);
assert.deepEqual(range,{startLine:4,endLine:11});
assert.equal(repairRange(source,[...evidence,{source:"source",code:"draw.location",
  location:{file:"src/App.tsx",line:12}}]),undefined);
const web={kind:"general",tsx:source,css:"canvas{display:block}",title:"测试",summary:"测试",accent:"#243655"};
const prompt=webPrompt({kind:web.kind,previous:web,prompt:"修复运行路径",diagnosticRepair:true,diagnosticRange:range});
assert.match(prompt.system,/summary, replacement/);
assert.doesNotMatch(prompt.system,/"edits"/);
const rows=source.split("\n").slice(range.startLine-1,range.endLine);
rows.splice(3,2,rows[4],rows[3]);
const revised=applyEdits({summary:"修正时钟的更新顺序",edits:[{file:"tsx",...range,lines:rows}]},web,true);
const newEvidence=sourceObservations({"src/App.tsx":revised.tsx},receipt);
assert.ok(!newEvidence.some(e=>e.code==="frame.premature-clock-reset"));
assert.equal(revised.css,web.css);
assert.equal(revised.tsx.split("\n").slice(11).join("\n"),source.split("\n").slice(11).join("\n"));
console.log("PASS 诊断识别过早更新时间基准，作用域覆盖相联故障并保留界面及其余源码");
const normalized=normalizeClockOrder(source);
assert.equal(normalized.fixes,1);
assert.ok(normalized.source.indexOf("clock.current = now")>normalized.source.indexOf("if (elapsed < 95) return"));
assert.equal(normalizeClockOrder(normalized.source).fixes,0);
assert.equal(normalizeClockOrder(source.replace("if (elapsed < 95) return;", "if (elapsed < 95) { save(); return; }")).fixes,0);
assert.equal(normalizeClockOrder(source.replace("if (elapsed < 95) return;", "if (elapsed < 95) { requestAnimationFrame(tick); return; }")).fixes,1);
console.log("PASS 只纠正相邻且可确定的候选时钟错误，保留带业务副作用的条件分支");

const scheduled = `export default function App(){
  const surface=useRef(null), position=useRef(0), clock=useRef(0), frame=useRef(0);
  const [active]=useState(true);
  const tick=useCallback((now)=>{
    const delta=now-clock.current;
    if(delta<90){frame.current=requestAnimationFrame(tick);return;}
    clock.current=now;
    position.current+=3;
  },[]);
  useEffect(()=>{
    frame.current=requestAnimationFrame(tick);
    return ()=>cancelAnimationFrame(frame.current);
  },[tick]);
  const paint=useCallback(()=>{surface.current.getContext("2d").fillRect(position.current,12,10,10)},[]);
  useEffect(()=>{if(active){paint()}},[active,paint]);
  return <canvas ref={surface}/>;
}`;
const continuous=normalizeFrameContinuity(scheduled,true);
assert.equal(continuous.fixes,2);
assert.match(continuous.source,/position\.current\+=3;\s*paint\(\);\s*frame\.current=requestAnimationFrame\(tick\);/);
assert.match(continuous.source,/useEffect\(\(\)=>\{paint\(\)\},\[active,paint\]\)/);
assert.equal(normalizeFrameContinuity(continuous.source,true).fixes,0);
const noCleanup=normalizeFrameContinuity(scheduled.replace("cancelAnimationFrame(frame.current)","cancelAnimationFrame(99)"),true);
assert.equal((noCleanup.source.match(/requestAnimationFrame\(tick\)/g)||[]).length,2);
assert.equal(normalizeFrameContinuity(scheduled.replace("surface.current.getContext", "track();surface.current.getContext"),true).fixes,1);
assert.equal(normalizeFrameContinuity(scheduled.replace("surface.current.getContext", "position.current++;surface.current.getContext"),true).fixes,1);
const twoEffects=scheduled.replace("position.current+=3;","position.current+=3;\n    frame.current=requestAnimationFrame(tick);")
  .replace("return <canvas","useEffect(()=>{paint()},[paint]);\n  return <canvas");
const reused=normalizeFrameContinuity(twoEffects,true);
assert.equal(reused.fixes,1);
assert.equal((reused.source.match(/requestAnimationFrame\(tick\)/g)||[]).length,3);
assert.match(reused.source,/position\.current\+=3;\s*paint\(\);\s*frame\.current=requestAnimationFrame\(tick\);/);
const erased=continuous.source.replace("  useEffect(()=>{paint()},[active,paint]);\n","");
const restored=normalizeFrameContinuity(erased,true);
assert.equal(restored.fixes,1);
assert.match(restored.source,/useEffect\(\(\) => \{ paint\(\); \}, \[paint\]\)/);
assert.equal(normalizeFrameContinuity(erased,false).fixes,0);
console.log("PASS 本轮确认的候选帧尾、纯绘制和初始画面连接，保留有副作用的其他代码");
