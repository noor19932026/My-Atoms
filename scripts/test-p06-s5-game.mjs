// Opt-in disposable S5 game. Only the natural language turns may contact qwen-plus.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { browserEnvironment, pythonExecutable } from "../src/lib/qa/python.ts";
import { local } from "./p06-local.mjs";

if (!process.argv.includes("--live")) throw Error("本机隔离游戏验收需明确 --live");
const create = "直接开发一个原创单人 H5 闯关游戏，标题“星桥小跳”。回合制，玩家操纵星星向左或右跳过三层平台。固定正确顺序为左、右、左，界面不提前揭示顺序。点“开始游戏”从得分 0 开始，点“左跳”或“右跳”移动，方向正确加 1 分，连续答对三次显示“闯关成功”，任一步选错立即显示“落水失败”。得分始终用页面文字“得分：0”这种格式显示。游戏中能点“暂停”和“继续”。结束后点“重新开始”直接开始新一局并清零。上述按钮标签严格使用引号内的中文，HTML 原生按钮。键盘方向键和手机触摸可用。用简洁清晰的深蓝星空和亮色平台，角色位置表现进度，桌面手机一屏可玩，不要联网或音频。";
const change = "给星桥小跳的初始界面新增“查看路线”按钮。点击才显示文字“路线：左、右、左”，按钮变成“收起路线”；点击收起后隐藏路线并恢复原按钮。保持原有游戏规则、按钮文字、得分、暂停继续、成功失败和重新开始行为。请直接准备修改方案。";
const reuse = process.argv.find(arg => arg.startsWith("--reuse="))?.slice(8);
const keyboard = process.argv.includes("--repair-keyboard");
assert.ok(!keyboard || reuse, "方向键复验需要 --reuse 指向已发布的 V2 临时样本");
const from = keyboard ? 2 : 1;

// Resume a real V1/V2, never a bundled example. Copy already committed artifacts verbatim
// into this fresh test database, assigning it to the ephemeral browser author for this run.
async function restoreGame(store, owner, directory) {
  assert.match(directory, /^atoms-p04-[a-zA-Z0-9_-]+$/);
  const dir = join(tmpdir(), directory);
  const stages = JSON.parse(await readFile(join(dir, "game-stages.json"), "utf8"));
  assert.ok(stages.some(row => row.name === (keyboard ? "change" : "create") && row.requests > 0 && row.success));
  const source = new DatabaseSync(join(dir, "platform.sqlite"), { readOnly: true });
  try {
    const rows = source.prepare("SELECT * FROM projects").all();
    assert.equal(rows.length, 1);
    const project = JSON.parse(rows[0].body);
    assert.equal(project.prompt, create);
    assert.equal(project.spec.web.kind, "game");
    assert.equal(!!project.publishedVersionId, keyboard);
    const records = ["runs", "artifacts", "versions", "events", "deployments"].map(table =>
      [table, source.prepare("SELECT * FROM " + table + " ORDER BY rowid").all()]);
    for (const [, rows] of records.slice(0, 3)) assert.equal(rows.length, from);
    assert.equal(records[4][1].length, from - 1);
    const run = JSON.parse(records[0][1][0].body);
    assert.ok(run.source === "llm" && run.model === "qwen-plus" && run.status === "ready");
    store.agentTransaction(sql => {
      assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM projects").get().n, 0);
      sql.prepare("INSERT INTO projects(id,slug,owner,body) VALUES(?,?,?,?)")
        .run(project.id, project.slug, owner, rows[0].body);
      for (const [table, entries] of records) {
        for (const item of entries) {
          const values = Object.values(item);
          sql.prepare("INSERT INTO " + table + " VALUES(" + values.map(() => "?").join(",") + ")").run(...values);
        }
      }
    });
    const original = store.getVersion(project.id, project.draftVersionId);
    const artifact = store.getArtifact(project.id, original.artifactHash);
    assert.equal(store.digest(JSON.stringify(original.files)), artifact.hash);
    console.log("Real V" + from + " hash", original.artifactHash, "prior stage requests", stages.at(-1).total);
    return { project, run };
  } finally { source.close(); }
}

await local(async ({ env, author, meter, base, sleep }) => {
  const { api, raw, owner } = author();
  const dir = process.env.ATOMS_DATA_DIR;
  const helper = "scripts/test-p06-s5-game.py";
  assert.equal(env.llm.llmStatus("TASK").model, "qwen-plus");
  assert.equal(env.llm.llmStatus("DEVELOPMENT").model, "qwen-plus");
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+/.test(base));
  const timings = [];
  async function step(name, work) {
    const before = meter.length, start = performance.now();
    let success = false;
    try {
      const value = await work();
      success = true;
      return value;
    } finally {
      const record = { name, success, ms: Math.round(performance.now() - start),
        requests: meter.length - before, total: meter.length };
      timings.push(record);
      console.log(JSON.stringify(record));
      await writeFile(join(dir, "game-stages.json"), JSON.stringify(timings, null, 2));
    }
  }
  console.log("Game test output", dir);
  const created = await step(reuse ? "reuse-v" + from : "create", async () => {
    if (reuse) return restoreGame(env.store, owner, reuse);
    const result = await api("projects", { prompt: create, requestId: "s5-game-create" });
    assert.ok(result.project && result.run, "没有进入开发");
    const end = Date.now() + 480000;
    while (Date.now() < end) {
      const run = env.store.getRun(result.run.id);
      if (run?.finishedAt) {
        assert.equal(run.status, "ready", run.error || run.status);
        assert.equal(run.source, "llm");
        assert.equal(run.model, "qwen-plus");
        return result;
      }
      await sleep(1100);
    }
    throw Error("首版未按时完成");
  });
  const { id: pid, slug } = created.project;
  const path = "projects/" + pid;
  const project = () => env.store.ownedProject(owner, pid);
  const versions = () => env.store.listVersions(pid);
  assert.equal(project().spec.web.kind, "game");
  assert.equal(versions().length, from);
  const baseline = versions()[0].id;

  // An optional wait for a changed browser check keeps this server, DB and session alive.
  // Never repeat a natural-language turn to retry UI instrumentation.
  async function browser(phase, proposal = "") {
    const watch = process.argv.includes("--watch");
    const before = meter.length;
    let previous;
    for (;;) {
      const until = Date.now() + 180000;
      let revision;
      do {
        revision = (await stat(helper).catch(() => null))?.mtimeMs;
        if (revision && revision !== previous) break;
        if (!watch || Date.now() >= until) throw Error("未取得更新后的浏览器检查");
        await sleep(1500);
      } while (true);
      previous = revision;
      const child = spawn(pythonExecutable(), ["-X", "utf8", helper, phase], {
        windowsHide: true, stdio: ["ignore", "inherit", "inherit"],
        env: { ...browserEnvironment(), ATOMS_BASE_URL: base, ATOMS_DATA_DIR: dir, P06_GAME_PROJECT: pid,
          P06_GAME_SLUG: slug, P06_GAME_AUTHOR: raw, P06_GAME_PROPOSAL: proposal, P06_GAME_FROM: String(from) },
      });
      const [code] = await once(child, "exit");
      assert.equal(meter.length, before, "浏览器复验不应触发模型");
      if (code === 0) return;
      if (!watch) throw Error(phase + " 浏览器复验失败");
      console.log("Waiting for a corrected browser check", phase);
    }
  }

  await step("play-v" + from, () => browser("draft"));
  const pending = await step("change", async () => {
    const prompt = reuse ? "请修改现有游戏，只在 App 组件内做最小局部改动，保留组件定义和文件末尾的 export default App。初始界面新增“查看路线”按钮，点击才显示“路线：左、右、左”，按钮变成“收起路线”，点击后恢复隐藏。点“重新开始”后直接以零分进入游戏，方向键每次按最新步数判定。保留其他所有中文按钮、暂停继续、左跳右跳、原有计分与胜负规则。不改样式和标题。请生成待确认候选。" : change;
    const instruction = keyboard ? "请做一次局部代码调整，生成普通修改方案。桌面键盘也要能按左、右、左依次跳到 1、2、3 分过关。只改注册 keydown 监听器的第一个 useEffect，把依赖数组从 [gameState] 改成 [gameState, currentStep]，让按键每次使用正确的最新步数。保留动画 effect、文件末尾的 export default App、全部样式、按钮、查看和收起路线、点击和触摸跳跃、得分、重新开始、暂停继续和胜负规则。" : prompt;
    const response = await api(path + "/runs", { requestId: keyboard ? "s5-keyboard" : reuse ? "s5-game-update-2" : "s5-game-update", prompt: instruction,
      baseVersionId: baseline, debug: true, discuss: false, view: { kind: "draft", ref: baseline } });
    if (response.debugJob) {
      for (let i = 0; i < 420; i++) {
        if (env.jobs.getJob({ owner, pid }, response.debugJob.id)?.finishedAt) break;
        await sleep(1000);
      }
    }
    const proposal = (await api(path)).proposal;
    assert.ok(proposal, "未取得候选，响应字段 " + Object.keys(response).join(","));
    assert.equal(proposal.source, "llm");
    assert.equal(proposal.baseVersionId, baseline);
    assert.equal(versions().length, from);
    assert.equal(project().publishedVersionId, keyboard ? baseline : undefined);
    assert.notEqual(proposal.evidence?.state, "blocked");
    console.log("candidate", proposal.evidence?.state, proposal.verification?.outcome);
    return proposal;
  });
  await step("trial-confirm", () => browser("candidate", pending.id));
  assert.equal(versions().length, from + 1);
  assert.equal(versions()[1].id, baseline);
  assert.equal(project().publishedVersionId, keyboard ? baseline : undefined);
  assert.ok(!(await api(path)).proposal);
  const latest = versions()[0].id;
  assert.equal(project().draftVersionId, latest);
  await step("publish-and-visitors", () => browser("visitors"));
  assert.equal(project().publishedVersionId, latest);
  assert.equal(versions().length, from + 1);
  assert.ok((reuse || timings[0].requests) && timings[2].requests);
  console.log("PASS game qwen-plus, proposed update, V" + from + " retained, published V" + (from + 1) + ", independent visitors");
});
