// Node 24. Run from the project root. Offline S2 runner only. No service, model or existing database.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { cases, fixture, variants } from "./debug-matrix/cases.mjs";

const hash = text => createHash("sha256").update(text).digest("hex");
const source = file => pathToFileURL(resolve("src/lib", file + ".ts")).href;
const buildOnly = process.argv.includes("--build-only");
const temp = await mkdtemp(join(tmpdir(), "atoms-matrix-"));
process.env.ATOMS_DATA_DIR = temp;
process.env.ATOMS_LLM_DISABLED = "1";
for (const key of Object.keys(process.env)) {
  if (/(_API_KEY|_PASSWORD|_TOKEN)$/.test(key)) delete process.env[key];
}
const hook = registerHooks({ resolve(name, ctx, next) {
  if (ctx.parentURL?.includes("/src/lib/") && name.startsWith(".") && !name.endsWith(".ts")) name += ".ts";
  if (name.startsWith("@/lib/")) name = source(name.slice(6));
  return next(name, ctx);
} });
const { webFiles, buildWeb } = await import(source("web/build"));
const { buildProject } = await import(source("builder"));
const { DB_TS, MAIN_TSX } = await import(source("platform"));
const { validatePlan, validPlan } = await import(source("debug/plan"));
const runChecks = buildOnly ? null : (await import(source("qa/debug"))).runChecks;
hook.deregister();

const guard = new DatabaseSync(join(temp, "platform.sqlite"));
guard.exec("CREATE TABLE witness (id INTEGER PRIMARY KEY, label TEXT); INSERT INTO witness VALUES(1,'untouched')");
guard.close();
async function fingerprint() {
  const files = await readdir(temp, { recursive: true });
  const entries = [];
  for (const file of files.sort()) {
    const bytes = await readFile(join(temp, file)).catch(e => {
      if (e.code !== "EISDIR") throw e;
    });
    entries.push([file, bytes && hash(bytes)]);
  }
  return hash(JSON.stringify(entries));
}

const before = await fingerprint();
const counts = Object.create(null);
const results = [];
const controls = new Map();
const errors = [];
function freeze(item) {
  const checks = [...item.checks, { role:"regression", after:item.steps.length, assert:"noError",
    target:"@page", required:true }].map((c, i) => ({
    ...c, id: item.id + "-" + (i + 1), title: item.title + " " + c.assert + " #" + (i + 1),
  }));
  const plan = { goal: item.goal, steps: item.steps, checks, viewport: item.mobile ? "mobile" : "desktop" };
  assert(checks.some(c => c.role === "goal"));
  assert(checks.some(c => c.role === "regression"));
  for (const check of checks) {
    assert(check.required && check.after > 0 && check.after <= plan.steps.length);
    if (check.from) assert(plan.steps.slice(0, check.after).some(s => s.as === check.from));
  }
  const frozen = validatePlan(plan);
  assert(validPlan(frozen));
  return frozen;
}

async function compile(item, variant) {
  const { spec, tsx, css } = fixture(item, variant);
  const files = spec.web ? webFiles(spec.web) :
    { "src/main.tsx": MAIN_TSX, "src/db.ts": DB_TS, "src/App.tsx": tsx, "src/styles.css": css };
  const artifact = await (spec.web ? buildWeb(files) : buildProject(files));
  assert.equal(artifact.hash, hash(JSON.stringify(files)));
  assert.equal(!!artifact.web, !!spec.web);
  return { spec, artifact };
}

function valid(plan, rows) {
  return Array.isArray(rows) && rows.length === plan.checks.length &&
    plan.checks.every(c => rows.filter(r => r.id === c.id).length === 1) &&
    rows.every(r => ["failed","passed","skipped","needs_review"].includes(r.status) &&
      ["detail","actual","expected"].every(k => typeof r[k] === "string"));
}

async function run(item, variant, plan, sample) {
  const start = performance.now();
  const summary = { id: item.id, kind: item.kind, variant, plan: plan.digest,
    source: sample.artifact.hash, bundle: hash(sample.artifact.js + "\n" + sample.artifact.css) };
  if (buildOnly) return summary;
  const rows = await runChecks({ ...sample, plan: structuredClone(plan), timeoutMs: 24000 });
  assert(valid(plan, rows), "缺失、重复或格式错误的观测");
  const goals = rows.filter(r => plan.checks.some(c => c.id === r.id && c.role === "goal"));
  const clean = rows[rows.length - 1].status === "passed";
  const reproduced = clean && goals.some(r => r.status === "failed" && r.actual.trim() && r.detail.trim());
  const passed = rows.every(r => r.status === "passed");
  const ok = variant === "control" ? passed : reproduced;
  console.log(ok ? "PASS" : "FAIL", item.id, variant, rows.map(r => r.status).join(","));
  if (!ok) {
    errors.push(item.id + "/" + variant);
    console.log(JSON.stringify(rows).slice(0, 740));
  }
  return { ...summary, ms: Math.round(performance.now() - start), ok, reproduced, passed, rows };
}

const plans = cases.map(freeze);
const fixtures = hash(JSON.stringify(cases.map(c => variants.map(v => fixture(c,v)))));
console.log("S0 fixture hash", fixtures, "plan hash", hash(JSON.stringify(plans)));
for (const [index, item] of cases.entries()) {
  const plan = plans[index];
  const digests = new Set();
  for (const variant of variants) {
    try {
      const sample = await compile(item, variant);
      if (variant === "control") controls.set(item.id, sample);
      const row = await run(item, variant, plan, sample);
      results.push(row);
      digests.add(row.bundle);
    } catch (err) {
      console.error("ERROR", item.id, variant, err.message.slice(0, 230), err.issues?.[0]?.message);
      errors.push(item.id + "/" + variant + " exception");
    }
  }
  if (digests.size !== 3) errors.push(item.id + " 未完成三次不同构建");
  counts[item.kind] = (counts[item.kind] || 0) + 1;
}
assert.equal(Object.keys(counts).length, 5);
assert(Object.values(counts).every(n => n === 2));
assert.equal(new Set(cases.map(c => c.id)).size, 10);
const probes = [];
if (!buildOnly && controls.has("turn")) {
  // 两个按钮在正常对照中均能被准确操作。不能把定位失败、超时或随机背景视为目标成功。
  const ambiguous = { id: "ambiguity", kind: "general", title: "同名入口", goal: "不可猜测",
    source: () => 'const [s,set]=useState("未选"); return <><button onClick={()=>set("甲")}>选择</button><button onClick={()=>set("乙")}>选择</button><output>{s}</output></>' };
  const noise = { id: "noise", kind: "game", title: "无目标噪声", goal: "随机闪点不能证明定向移动",
    source: () => `
      const ref=useRef(null);
      useEffect(()=>{
        const ctx=ref.current.getContext("2d");
        const id=setInterval(()=>{
          ctx.clearRect(0,0,260,130);
          for(let i=0;i<100;i++) ctx.fillRect(Math.random()*250, Math.random()*120, 5, 5);
        },40);
        return ()=>clearInterval(id);
      },[]);
      return <canvas ref={ref} width="260" height="130"/>;` };
  const probesToRun = [
    ["missing", controls.get("turn"), [{action:"click",target:"不存在的入口"}], "contains", "@page","蓝方"],
    ["duplicate", await compile(ambiguous, "control"), [{action:"observe",target:"@output",as:"start"},{action:"click",target:"选择"}],"changed","@output"],
    ["deadline", controls.get("turn"), [{action:"wait",ms:800}], "contains","@page","蓝方",1],
    ["noise", await compile(noise, "control"), [{action:"observe",target:"@canvas",as:"start"},{action:"wait",ms:760}],
      "direction","@canvas","right"],
  ];
  for (const [id, sample, steps, assertion, target, expected, timeoutMs] of probesToRun) {
    const check = { id, title:id, role:"goal", required:true, after:steps.length, assert:assertion, target };
    if (id === "noise" || id === "duplicate") check.from = "start";
    if (expected) check.expected = expected;
    const plan = validatePlan({goal:id,viewport:"desktop",steps,checks:[check]});
    const rows = await runChecks({ ...sample, plan, timeoutMs: timeoutMs ?? 12000 });
    const ok = valid(plan, rows) && rows[0].status !== "passed";
    if (!ok) errors.push(id + " 非确定条件被误判或缺少证据");
    probes.push({ id, ok, plan, source:sample.artifact.hash, rows });
    console.log(ok ? "PASS" : "FAIL", id, rows[0]?.status);
  }
}
const after = await fingerprint();
if (before !== after) errors.push("隔离库外层哨兵被写入");
const report = { fixtures, planHash:hash(JSON.stringify(plans)), mode: buildOnly ? "compile" : "executor", before, after, counts, plans, results, probes, errors };
console.log("SUMMARY", results.length, "matrix runs", probes.length, "additional checks", "storage intact:", before === after, errors);
if (process.argv.includes("--record") && !buildOnly) {
  const content = JSON.stringify(report, null, 2);
  assert(!/atoms_author|x-app-token|Bearer |[A-Za-z]:\\\\Users\\\\/i.test(content));
  await writeFile(new URL("./debug-matrix/report.json", import.meta.url), content + "\n");
}
if (results.length !== 30 || errors.length) process.exitCode = 1;
