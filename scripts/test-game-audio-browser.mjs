// Node 24。离线游戏夹具走真实 Web 构建和响应策略，不启动站点，不调用模型。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.ATOMS_LLM_DISABLED = "1";
process.env.ATOMS_DATA_DIR = mkdtempSync(path.join(tmpdir(), "atoms-game-audio-"));
const log = path.join(process.env.ATOMS_DATA_DIR, "browser.log");
console.log("离线游戏验收日志", log);
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts"))
      name += name.endsWith("/modules") ? "/index.ts" : ".ts";
    return next(name, ctx);
  },
});
const [{ buildWeb, webFiles }, { webResponse }, { browserEnvironment, pythonExecutable }] = await Promise.all([
  import("../src/lib/web/build.ts"), import("../src/lib/web/render.ts"), import("../src/lib/qa/python.ts"),
]);
hook.deregister();

// 岩石阻挡，普通移动触发点击声，捡星得分，到达出口获胜。声音面板由游戏宿主提供。
const game = {
  kind: "game", title: "星港短途", accent: "#146759", summary: "绕开岩石，收集星星后走到出口。",
  tsx: `
export default function App() {
  const [phase, setPhase] = useState("ready");
  const [place, setPlace] = useState(1);
  const [score, setScore] = useState(0);
  const [hint, setHint] = useState(false);
  function begin(again: boolean) {
    if (again) gameAudio.restart(); else gameAudio.start();
    setPlace(1); setScore(0); setPhase("running");
  }
  function finish(won: boolean) {
    gameAudio.stop();
    setPhase(won ? "won" : "over");
  }
  function move(step: number) {
    if (phase !== "running") return;
    const next = place + step;
    if (next === 0) { gameAudio.play("collision"); return; }
    setPlace(next);
    if (next === 3 && score === 0) {
      setScore(10);
      gameAudio.play("score");
    } else if (next === 4) {
      finish(true);
    } else {
      gameAudio.play("click");
    }
  }
  return <main data-phase={phase} data-place={place}>
    <h1>星港短途</h1>
    <output>得分 {score}</output>
    <section>{["岩", "", "", score ? "" : "星", "港"].map((tile, i) =>
      <span key={i}>{i === place ? "船" : tile}</span>)}</section>
    <button disabled={phase !== "running"} onClick={() => move(-1)}>向左</button>
    <button disabled={phase !== "running"} onClick={() => move(1)}>向右</button>
    <button onClick={() => { setHint(!hint); gameAudio.play("click"); }}>规则</button>
    {hint && <p>避开左侧的岩石，拾星后前往右侧的港口。</p>}
    <div>
      {phase === "ready" && <button onClick={() => begin(false)}>开始</button>}
      {phase === "running" && <button onClick={() => { gameAudio.pause(); setPhase("paused"); }}>暂停</button>}
      {phase === "paused" && <button onClick={() => { gameAudio.resume(); setPhase("running"); }}>继续</button>}
      {phase !== "ready" && <button onClick={() => begin(true)}>重开</button>}
      {phase === "running" && <button onClick={() => finish(false)}>结束</button>}
    </div>
    {phase === "won" && <p>顺利返港</p>}
  </main>;
}`,
  css: `main { padding: 1rem; max-width: 320px; font: 18px system-ui }
    section { display: flex; gap: 3px; margin: 16px 0 }
    span { width: 50px; line-height: 50px; background: #dfefe8; text-align: center }
    button { margin: 4px; padding: 10px; font: inherit }`,
};

const artifact = await buildWeb(webFiles(game));
async function render(diagnostics) {
  const page = webResponse({ ...game, diagnostics, artifact }, diagnostics);
  assert.equal(page.status, 200);
  const headers = Object.fromEntries(page.headers);
  const policy = headers["content-security-policy"].split(";").map(part => part.trim());
  for (const directive of ["sandbox allow-scripts", "connect-src 'none'", "default-src 'none'", "frame-src 'none'"])
    assert.ok(policy.includes(directive), directive);
  return { html: await page.text(), headers };
}
const [preview, published] = await Promise.all([render(true), render(false)]);
const script = fileURLToPath(new URL("./test-game-audio-browser.py", import.meta.url));
const result = spawnSync(pythonExecutable(), ["-X", "utf8", "-B", script], {
  input: JSON.stringify({ preview, published }), encoding: "utf8", windowsHide: true, timeout: 75000,
  env: { ...browserEnvironment(), ATOMS_LLM_DISABLED: "1", ATOMS_DATA_DIR: process.env.ATOMS_DATA_DIR },
});
writeFileSync(log, (result.stdout ?? "") + (result.stderr ?? ""), "utf8");
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
