import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runChecks } from "./debug";
import { validPlan, validatePlan } from "../debug/plan";
import type { DebugPlan } from "../debug/types";
import { digest, getArtifact, getRun, getVersion, readTransaction } from "../store";
import { getFrozenPrompt } from "../design/store";
import { webResponse } from "../web/render";
import { browserEnvironment, pythonExecutable } from "./python";
import { acquireBrowser } from "./browser";
import type { BuildArtifact } from "../builder";

const names = {
  explanation: "核对页面规则说明",
  behavior: "核对修改后的计算行为",
  load: "应用加载", cue: "切换提词并返回", paper: "核对用纸量", add: "核对加法", split: "核对均摊金额", divide: "核对除法",
  examples: "方案示例独立复算", precision: "精度与舍入边界", invalid: "无效输入与纠正", reset: "重置状态",
  json: "格式化、错误提示与恢复", chars: "字符计数与清空",
  flip: "翻牌与还原", unknown: "核心操作", mobile: "手机布局", runtime: "运行异常",
};
export type Rule = keyof typeof names;
type Check = { id: Rule | `replay_${string}`; title: string; status: "pending" | "passed" | "failed" | "skipped"; detail?: string };
type Report = {
  id: string; versionId: string; status: "queued" | "running" | "passed" | "failed" | "needs_review" | "superseded" | "timed_out";
  checks: Check[]; startedAt: number; finishedAt?: number;
};

import { rules } from "./calculation";

type Numeric = { kind: string; constraints: string[]; examples: string[] };
function numericSpec(selected: Set<Rule>, prompts: string[], approved?: string): Numeric | undefined {
  const kinds = [...selected].filter(r => r === "add" || r === "split" || r === "divide");
  if (!kinds.length) return;
  const lines = (approved ?? "").split("\n");
  const examples = lines.filter(line => /\d/.test(line) && /验收|例如|示例|[=→]/.test(line));
  // 按新到旧保留每一轮（含空约束），确认示例仅属于最早一轮，不能与后续修订混算。
  const constraints = prompts.map(p => p.split("\n")
    .filter(s => !/^验收时/.test(s) && /小数|取整|舍入|四舍|银行家|截断|截尾|精确到|进一|round|decimal|floor|ceil|half[-_ ]?(?:up|even)|truncate/i.test(s))
    .join(" "));
  const compound = prompts.some(p => /加减乘除|四则运算|加权均摊|按比例分摊|带余(?:数|除法)|多步运算/.test(p));
  const kind = kinds.length === 1 && !selected.has("paper") && !compound ? kinds[0] : "ambiguous";
  if (examples.length) selected.add("examples");
  if (constraints.some(Boolean) || examples.some(s => /小数|舍入|四舍/.test(s))) selected.add("precision");
  selected.add("invalid");
  selected.add("reset");
  return { kind, constraints, examples };
}

// 只沿实际草稿的继承链，恢复版本跳到恢复源。未确认的提案和废弃分支不参与回归。
function plan(pid: string, version: string, approved?: string) {
  const selected = new Set<Rule>();
  const prompts: string[] = [];
  let cursor: string | undefined = version;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const v = getVersion(pid, cursor);
    if (!v?.spec.web) break;
    const task = getRun(v.runId);
    if (task?.projectId === pid && task.status === "ready" && task.source === "llm") {
      const input = task.mode === "create" ? approved ?? task.prompt : task.prompt;
      prompts.push(input);
      for (const rule of rules(input)) selected.add(rule);
    }
    cursor = v.restoredFrom ?? v.parentVersionId;
  }
  if (!selected.size) selected.add("unknown");
  const numeric = numericSpec(selected, prompts, approved);
  const checks = (["load", ...selected, "mobile", "runtime"] as Rule[]).map((id): Check =>
    ({ id, title: names[id], status: "pending" }));
  return { checks, numeric };
}

function transaction<T>(fn: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(path.join(process.env.ATOMS_DATA_DIR || ".data", "platform.sqlite"));
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS qa_reports(
        owner TEXT, pid TEXT, version TEXT, job TEXT UNIQUE, body TEXT NOT NULL,
        PRIMARY KEY(owner,pid,version));
      BEGIN IMMEDIATE;`);
    settleInactive(db);
    const value = fn(db);
    db.exec("COMMIT");
    return value;
  } finally {
    db.close();
  }
}

function draft(db: DatabaseSync, owner: string, pid: string) {
  return db.prepare("SELECT json_extract(body,'$.draftVersionId') AS version FROM projects WHERE owner=? AND id=?")
    .get(owner, pid);
}

function finish(job: Report, checks: Check[]): Report {
  const status = checks.some(c => c.status === "failed") ? "failed" :
    checks.some(c => c.status !== "passed") ? "needs_review" : "passed";
  return { ...job, status, checks, finishedAt: Date.now() };
}

function unavailable(job: Report, detail: string) {
  return finish(job, job.checks.map(c => ({ ...c, status: "skipped", detail })));
}

const leaseMs = 60_000;
class BrowserTimeout extends Error {}

function interrupted(report: Report, status: "superseded" | "timed_out"): Report {
  const detail = status === "superseded" ? "草稿已更新，旧版验收停止" : "验收超时或中断，请重新运行";
  return { ...unavailable(report, detail), status };
}

// 在读取、抢占名额和回写结果前清理，包括重启前留下的其他版本。
// 版本变更优先于超时。只更新仍然持有原任务 ID 的记录，绝不转存到新草稿。
function settleInactive(db: DatabaseSync) {
  const now = Date.now();
  const active = db.prepare(`SELECT q.owner,q.pid,q.version,q.job,q.body,
    CASE WHEN json_valid(p.body) THEN json_extract(p.body,'$.draftVersionId') END AS currentVersion
    FROM qa_reports q LEFT JOIN projects p ON p.id=q.pid AND p.owner=q.owner
    WHERE CASE WHEN json_valid(q.body) THEN json_extract(q.body,'$.status') END IN ('queued','running')`).all();
  for (const row of active) {
    const report: Report = JSON.parse(String(row.body));
    const stale = row.version !== row.currentVersion;
    if (!stale && Number.isFinite(report.startedAt) && now - report.startedAt < leaseMs) continue;
    const closed = interrupted(report, stale ? "superseded" : "timed_out");
    db.prepare("UPDATE qa_reports SET body=? WHERE owner=? AND pid=? AND version=? AND job=?")
      .run(JSON.stringify(closed), row.owner, row.pid, row.version, row.job);
  }
}
function save(owner: string, pid: string, next: Report) {
  return transaction(db => {
    if (draft(db, owner, pid)?.version !== next.versionId) return false;
    return db.prepare(`UPDATE qa_reports SET body=? WHERE owner=? AND pid=? AND version=? AND job=?
      AND json_extract(body,'$.finishedAt') IS NULL`)
      .run(JSON.stringify(next), owner, pid, next.versionId, next.id).changes === 1;
  });
}

// 只把 Web 产物和受控的规则编号传入临时浏览器，不传用户会话或模型密钥。
type CandidateChecks = {
  explanation?: string;
  mobile: boolean;
  stackInputs?: boolean;
  candidate?: { kind: "add" | "divide" | "split"; enter: boolean; field?: 1 | 2; places?: number };
};

async function runBrowser(html: string, policy: string, checks: Check[], numeric?: Numeric, edit?: CandidateChecks): Promise<Check[]> {
  const env = browserEnvironment();
  const permit = await acquireBrowser(45_000);
  if (!permit) throw new BrowserTimeout();
  return new Promise<Check[]>((resolve, reject) => {
    const child = spawn(pythonExecutable(),
      ["-X", "utf8", path.join(process.cwd(), "src/lib/qa/runner.py")],
      { env, windowsHide: true, timeout: permit.remaining, killSignal: "SIGKILL", stdio: ["pipe", "pipe", "ignore"] });
    let output = "";
    child.on("error", reject);
    child.stdin.on("error", () => { if (!child.killed) child.kill("SIGKILL"); });
    child.stdout.setEncoding("utf8").on("data", part => {
      output += part;
      if (output.length > 8192) child.kill("SIGKILL");
    });
    child.on("close", code => {
      if (child.killed) return reject(new BrowserTimeout());
      try {
        if (code !== 0) throw Error();
        const rows = JSON.parse(output);
        resolve(checks.map(c => {
          const row = rows[c.id];
          if (!["passed", "failed", "skipped"].includes(row?.status) || typeof row.detail !== "string") throw Error();
          return { ...c, status: row.status, detail: row.detail.slice(0, 160) };
        }));
      } catch { reject(new Error("浏览器不可用")); }
    });
    child.stdin.end(JSON.stringify({ html, policy, numeric, checks: checks.map(c => c.id),
      candidate: edit?.candidate, stackInputs: edit?.stackInputs, explanation: edit?.explanation }));
  }).finally(permit.release);
}

// 仅检查未确认的内存产物。不创建报告，不写入当前草稿，也不读取项目数据。
export async function checkEditCandidate(artifact: BuildArtifact, web: { title: string; accent: string }, edit: CandidateChecks) {
  const page = webResponse({ artifact, title: web.title, accent: web.accent }, true);
  const policy = page.headers.get("content-security-policy");
  if (!page.ok || !policy) return null;
  // 先切换视口，再操作控件，让混合修改在目标宽度下接受同一轮真实浏览器检查。
  const ids: Rule[] = ["load"];
  if (edit.mobile) ids.push("mobile");
  if (edit.explanation) ids.push("explanation");
  if (edit.candidate) ids.push("behavior");
  ids.push("runtime");
  const requested: Check[] = ids.map(id => ({ id, title: names[id], status: "pending" }));
  return runBrowser(await page.text(), policy, requested, undefined, edit).catch(() => null);
}

export async function checkMobileCandidate(artifact: BuildArtifact, web: { title: string; accent: string }) {
  const checks = await checkEditCandidate(artifact, web, { mobile: true });
  if (!checks) return null;
  return checks[0].status === "passed" ? checks[1] : checks[0];
}

export { candidateCalculation } from "./calculation";

async function execute(owner: string, pid: string, job: Report, numeric?: Numeric) {
  if (!save(owner, pid, { ...job, status: "running" })) return;
  const v = getVersion(pid, job.versionId);
  if (!v) return save(owner, pid, unavailable(job, "版本不可读取"));
  const artifact = getArtifact(pid, v.artifactHash);
  if (!artifact || !!artifact.web !== !!v.spec.web || artifact.hash !== digest(JSON.stringify(v.files))) {
    return save(owner, pid, unavailable(job, "构建产物不可用或与版本源码不一致"));
  }
  const suites = readTransaction(db => db.prepare(`WITH RECURSIVE lineage(id,n) AS (
    VALUES(?,0) UNION ALL SELECT coalesce(json_extract(v.summary,'$.restoredFrom'),json_extract(v.summary,'$.parentVersionId')),n+1
    FROM versions v JOIN lineage l ON l.id=v.id WHERE v.pid=? AND n<64)
    SELECT s.body,l.n FROM lineage l JOIN qa_suites s ON s.pid=? AND s.ref=l.id ORDER BY n LIMIT 3`)
    .all(job.versionId,pid,pid));
  const extra: Check[] = [];
  const seen = new Set<string>();
  const deadline=job.startedAt + leaseMs - 1500;
  let current = false;
  for (const row of suites) {
    const plan:DebugPlan = JSON.parse(String(row.body));
    if (!validPlan(plan) || seen.has(plan.digest)) continue;
    seen.add(plan.digest);
    const prior = !!row.n;
    if (!prior) current=true;
    const profiles:DebugPlan[]=[plan];
    if (!prior && plan.viewport==="desktop" && plan.steps.some(s=>s.action==="click") &&
        !plan.checks.some(c=>c.assert==="layout" || (c.assert==="grid" && c.expected?.includes("@")))) {
      profiles.push(validatePlan({goal:plan.goal,viewport:"mobile",checks:plan.checks,
        steps:plan.steps.map(s=>s.action==="click"?{action:"tap",target:s.target}:s)}));
    }
    for (const profile of profiles) {
      const rows=await runChecks({plan:profile,artifact,spec:v.spec,timeoutMs:Math.min(14000,deadline-Date.now())});
      for (const result of rows) {
        const c=profile.checks.find(c=>c.id===result.id);
        if (!c || (c.assert==="noError" && result.status==="passed")) continue;
        // A previous requirement may have been deliberately replaced. Flag a change, never rewrite the new goal.
        const status=result.status==="passed"?"passed":result.status==="failed"&&!prior?"failed":"skipped";
        extra.push({id:`replay_${plan.digest.slice(0,12)}_${profile.viewport}_${c.id}`,status,
          title:(prior?"历史回归 · ":"本版 · ")+(profile.viewport==="mobile"?"手机 · ":"桌面 · ")+c.title,
          detail:(prior && result.status==="failed"?"与历史预期不同，请核对是否主动调整。":"")+result.actual});
      }
    }
  }
  if (!v.spec.web) {
    if (!current || !extra.length) extra.push({id:"unknown",title:"数据操作",status:"skipped",detail:"没有可回放的数据操作，未访问业务记录。"});
    return save(owner,pid,finish(job,extra));
  }
  const page = webResponse({ artifact, title: v.spec.appName, accent: v.spec.accent }, true);
  const policy = page.headers.get("content-security-policy");
  if (!page.ok || !policy) throw Error();
  const checks = await runBrowser(await page.text(), policy, job.checks, numeric);
  const verified = current && extra.some(c=>c.title.startsWith("本版") && c.status==="passed");
  save(owner, pid, finish(job, [...checks.filter(c=>!verified || c.id!=="unknown"),...extra]));
}

export function afterCommit(pid:string,runId:string) {
  // Report failures must not undo an already committed draft or debit a new model request.
  const schedule=(retry:number) => {
    try {
      const row=readTransaction(db=>db.prepare(`SELECT p.owner, v.id FROM projects p JOIN versions v
        ON p.id=v.pid AND json_extract(p.body,'$.draftVersionId')=v.id WHERE v.pid=? AND v.run=?`).get(pid,runId));
      if (!row) return;
      const result=acceptance(String(row.owner),pid,String(row.id),true);
      if (result && "error" in result && retry<6) setTimeout(()=>schedule(retry+1),5000).unref();
    } catch { console.warn("本版自动验收未能启动，可从工作台重新运行。"); }
  };
  schedule(0);
}

export function acceptance(owner: string, pid: string, expected?: string, auto=false) {
  const approved = expected ? getFrozenPrompt(owner, pid)?.prompt : undefined;
  let start: Report | undefined;
  let numeric: Numeric | undefined;
  const response = transaction(db => {
    const project = draft(db, owner, pid);
    if (!project) return null;
    const versionId = project.version;
    if (expected && expected !== versionId) return { error: "草稿已变化，请刷新后重新验收" };
    if (typeof versionId !== "string") return { report: null };
    const row = db.prepare("SELECT body FROM qa_reports WHERE owner=? AND pid=? AND version=?")
      .get(owner, pid, versionId);
    const report: Report | null = row ? JSON.parse(String(row.body)) : null;
    if (!expected || (report && (auto || !report.finishedAt))) return { report };
    const busy = db.prepare(`SELECT count(*) n FROM qa_reports
      WHERE CASE WHEN json_valid(body) THEN json_extract(body,'$.status') END IN ('queued','running')`).get();
    if (Number(busy?.n) >= 2) return { error: "浏览器正在验收其他项目，请稍后重试" };
    const suite = plan(pid, versionId, approved);
    numeric = suite.numeric;
    start = { id: randomUUID(), versionId, status: "queued", startedAt: Date.now(), checks: suite.checks };
    db.prepare("INSERT OR REPLACE INTO qa_reports VALUES(?,?,?,?,?)")
      .run(owner, pid, versionId, start.id, JSON.stringify(start));
    return { report: start };
  });
  const job = start;
  if (job) {
    const timeout = setTimeout(() => {
      try { save(owner, pid, interrupted(job, "timed_out")); } catch { /* 下次读取时重试清理 */ }
    }, leaseMs);
    timeout.unref();
    void execute(owner, pid, job, numeric).catch(error => {
      save(owner, pid, error instanceof BrowserTimeout ? interrupted(job, "timed_out") :
        unavailable(job, "请检查 Python、Playwright 和 Chromium 是否可用"));
    }).then(() => clearTimeout(timeout)).catch(() => { /* 写入中断由计时器或下次读取收尾 */ });
  }
  return response;
}
