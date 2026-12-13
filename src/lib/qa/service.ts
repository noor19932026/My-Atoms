import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { digest, getArtifact, getRun, getVersion } from "../store";
import { getFrozenPrompt } from "../design/store";
import { webResponse } from "../web/render";

const names = {
  load: "应用加载", cue: "切换提词并返回", paper: "核对用纸量", add: "核对两次加法",
  flip: "翻牌与还原", unknown: "核心操作", mobile: "手机布局", runtime: "运行异常",
};
type Rule = keyof typeof names;
type Check = { id: Rule; title: string; status: "pending" | "passed" | "failed" | "skipped"; detail?: string };
type Report = {
  id: string; versionId: string; status: "queued" | "running" | "passed" | "failed" | "needs_review";
  checks: Check[]; startedAt: number; finishedAt?: number;
};

function rules(text: string): Rule[] {
  const found: Rule[] = [];
  if (/提词|演讲卡|提示卡|cue card/i.test(text)) found.push("cue");
  if (/页数/.test(text) && /份数/.test(text) && /(?:4|四)\s*页|页数.{0,4}(?:4|四)/.test(text) &&
      /向上取整|不足.{0,5}页|单独装订/.test(text)) found.push("paper");
  if (/加法|两数之和|两个数.{0,4}相加/.test(text)) found.push("add");
  if (/翻牌|翻面|翻转卡|正反面|闪卡|flashcard/i.test(text)) found.push("flip");
  return found;
}

// 只沿实际草稿的继承链，恢复版本跳到恢复源。未确认的提案和废弃分支不参与回归。
function plan(pid: string, version: string, approved?: string) {
  const selected = new Set<Rule>();
  let cursor: string | undefined = version;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const v = getVersion(pid, cursor);
    if (!v?.spec.web) break;
    const task = getRun(v.runId);
    if (task?.projectId === pid && task.status === "ready" && task.source === "llm") {
      const input = task.mode === "create" ? approved ?? task.prompt : task.prompt;
      for (const rule of rules(input)) selected.add(rule);
    }
    cursor = v.restoredFrom ?? v.parentVersionId;
  }
  if (!selected.size) selected.add("unknown");
  return (["load", ...selected, "mobile", "runtime"] as Rule[]).map((id): Check =>
    ({ id, title: names[id], status: "pending" }));
}

function transaction<T>(fn: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(path.join(process.env.ATOMS_DATA_DIR || ".data", "platform.sqlite"));
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS qa_reports(
        owner TEXT, pid TEXT, version TEXT, job TEXT UNIQUE, body TEXT NOT NULL,
        PRIMARY KEY(owner,pid,version));
      BEGIN IMMEDIATE;`);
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

// Compare-and-set by job ID and draft inside the same database transaction as the project check.
function save(owner: string, pid: string, next: Report) {
  return transaction(db => {
    if (draft(db, owner, pid)?.version !== next.versionId) return false;
    return db.prepare(`UPDATE qa_reports SET body=? WHERE owner=? AND pid=? AND version=? AND job=?
      AND json_extract(body,'$.finishedAt') IS NULL`)
      .run(JSON.stringify(next), owner, pid, next.versionId, next.id).changes === 1;
  });
}

// 只把 Web 产物和受控的规则编号传入临时浏览器，不传用户会话或模型密钥。
function runBrowser(html: string, policy: string, checks: Check[]): Promise<Check[]> {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const key of ["PATH", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "SYSTEMROOT",
    "TEMP", "TMP", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH", "XDG_CACHE_HOME", "LANG"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.platform === "win32" ? "python" : "python3",
      ["-X", "utf8", path.join(process.cwd(), "src/lib/qa/runner.py")],
      { env, windowsHide: true, timeout: 45000, killSignal: "SIGKILL", stdio: ["pipe", "pipe", "ignore"] });
    let output = "";
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.stdout.setEncoding("utf8").on("data", part => {
      output += part;
      if (output.length > 8192) child.kill("SIGKILL");
    });
    child.on("close", code => {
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
    child.stdin.end(JSON.stringify({ html, policy, checks: checks.map(c => c.id) }));
  });
}

async function execute(owner: string, pid: string, job: Report) {
  if (!save(owner, pid, { ...job, status: "running" })) return;
  const v = getVersion(pid, job.versionId);
  if (!v) return save(owner, pid, unavailable(job, "版本不可读取"));
  if (!v.spec.web) return save(owner, pid, unavailable(job, "数据应用需人工验收，未访问业务数据"));
  const artifact = getArtifact(pid, v.artifactHash);
  if (!artifact?.web || artifact.hash !== digest(JSON.stringify(v.files))) {
    return save(owner, pid, unavailable(job, "构建产物不可用或与版本源码不一致"));
  }
  const page = webResponse({ artifact, title: v.spec.appName, accent: v.spec.accent }, true);
  const policy = page.headers.get("content-security-policy");
  if (!page.ok || !policy) throw Error();
  const checks = await runBrowser(await page.text(), policy, job.checks);
  save(owner, pid, finish(job, checks));
}

export function acceptance(owner: string, pid: string, expected?: string) {
  const approved = expected ? getFrozenPrompt(owner, pid)?.prompt : undefined;
  let start: Report | undefined;
  const response = transaction(db => {
    const project = draft(db, owner, pid);
    if (!project) return null;
    const versionId = project.version;
    if (expected && expected !== versionId) return { error: "草稿已变化，请刷新后重新验收" };
    if (typeof versionId !== "string") return { report: null };
    const row = db.prepare("SELECT body FROM qa_reports WHERE owner=? AND pid=? AND version=?")
      .get(owner, pid, versionId);
    let report: Report | null = row ? JSON.parse(String(row.body)) : null;
    if (report && !report.finishedAt) {
      if (Date.now() - report.startedAt < 60000) return { report };
      report = unavailable(report, "验收已中断，请重新运行");
      db.prepare("UPDATE qa_reports SET body=? WHERE job=?").run(JSON.stringify(report), report.id);
    }
    if (!expected) return { report };
    const busy = db.prepare(`SELECT count(*) n FROM qa_reports WHERE json_extract(body,'$.finishedAt') IS NULL
      AND json_extract(body,'$.startedAt')>?`).get(Date.now() - 60000);
    if (Number(busy?.n) >= 2) return { error: "浏览器正在验收其他项目，请稍后重试" };
    start = { id: randomUUID(), versionId, status: "queued", startedAt: Date.now(),
      checks: plan(pid, versionId, approved) };
    db.prepare("INSERT OR REPLACE INTO qa_reports VALUES(?,?,?,?,?)")
      .run(owner, pid, versionId, start.id, JSON.stringify(start));
    return { report: start };
  });
  const job = start;
  if (job) void execute(owner, pid, job).catch(() => {
    save(owner, pid, unavailable(job, "请检查 Python、Playwright 和 Chromium 是否可用，或重试超时任务"));
  }).catch(() => { /* A failed database write expires on the next read. */ });
  return response;
}
