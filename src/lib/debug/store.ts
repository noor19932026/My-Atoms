import type { DatabaseSync } from "node:sqlite";
import * as core from "../store";
import { normalizeDiagnosis } from "./diagnosis";
import type { Project } from "../types";
import type { DebugDiagnosis, DebugJob } from "./types";

export type Scope = { pid: string; owner: string };
export type Command = { requestId: string; prompt: string; baseVersionId: string; mode: "repair" | "reproduce"; issueId?: string };
export type Ticket = Scope & { id: string; preparation: string; revision: number; deadline: number };
export class DebugError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const stale = () => new DebugError(409, "调试所用草稿或问题已变化，请刷新后再试。");
const leaseMs = 30_000;

function bounded(key: string, max: number, fallback = max) {
  const n = Number(process.env[key]);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

export function limits() {
  return { total: bounded("ATOMS_DEBUG_TIMEOUT_MS", 1_200_000, 600_000), check: bounded("ATOMS_DEBUG_CHECK_TIMEOUT_MS", 45_000),
    reproduceOnly: process.env.ATOMS_DEBUG_REPRODUCE_ONLY === "1" };
}

function decode(row?: Record<string, unknown>): DebugJob | null {
  if (!row) return null;
  try {
    const job = JSON.parse(String(row.body)) as DebugJob;
    if (job.id === row.id && typeof job.issueId === "string" && typeof job.prompt === "string" &&
        typeof job.baseVersionId === "string" && Array.isArray(job.attempts)) {
      if (job.diagnosis) job.diagnosis = normalizeDiagnosis(job.diagnosis, !!job.finishedAt);
      if ("callLimit" in job && job.finishedAt && /调用预算|预算用尽/.test(job.message))
        job.message = "这次历史任务因旧版调用上限而停止。现在已取消该上限，可以重新发送需求。";
      Reflect.deleteProperty(job, "callLimit");
      return job;
    }
  } catch { /* 损坏记录不能用作重试依据。 */ }
  throw new DebugError(409, "调试记录不完整，请重新排查。");
}

// 只有有效租约可以写入。进程退出后仅收回任务，绝不重放模型调用。
function recover(sql: DatabaseSync, now: number) {
  const interrupted = sql.prepare(`SELECT j.id,j.preparation,j.body,
    p.owner IS j.owner AND (CASE WHEN json_valid(p.body) THEN json_extract(p.body,'$.draftVersionId') END)
      IS (CASE WHEN json_valid(j.body) THEN json_extract(j.body,'$.baseVersionId') END)
      AND j.revision=COALESCE(r.revision,0) AS current
    FROM debug_jobs j LEFT JOIN web_preparations w ON j.pid=w.pid AND w.id=j.preparation
    LEFT JOIN projects p ON p.id=j.pid LEFT JOIN protections r ON r.pid=j.pid
    WHERE j.preparation IS NOT NULL AND (NOT current OR j.deadline<=? OR w.id IS NULL OR w.expires<=?)`).all(now, now);
  for (const row of interrupted) {
    sql.prepare(`UPDATE debug_jobs SET preparation=NULL,body=CASE WHEN json_valid(body) THEN
      json_set(body,'$.status',?,'$.message',?,'$.finishedAt',?) ELSE body END WHERE id=?`)
      .run(row.current ? "timed_out" : "superseded", row.current ? "调试超时或中断，草稿未变。" :
        "版本、授权或保护规则已变化，已终止调试。", now, String(row.id));
    core.finishWebPreparation(String(row.preparation));
  }
}

export function getJob(scope: Scope, id?: string) {
  return core.debugTransaction(sql => {
    recover(sql, Date.now());
    const { pid, owner } = scope;
    if (!core.ownedProject(owner, pid)) return null;
    return decode(id === undefined
      ? sql.prepare("SELECT id,body FROM debug_jobs WHERE pid=? AND owner=? ORDER BY rowid DESC LIMIT 1").get(pid, owner)
      : sql.prepare("SELECT id,body FROM debug_jobs WHERE pid=? AND owner=? AND id=?").get(pid, owner, id));
  });
}

export function debugBrowserBusy() {
  return core.debugTransaction(sql => {
    recover(sql, Date.now());
    return !!sql.prepare("SELECT 1 FROM debug_jobs WHERE preparation IS NOT NULL").get();
  });
}

function signature(cmd: Command) {
  return core.digest(JSON.stringify([cmd.prompt, cmd.mode, cmd.baseVersionId, cmd.issueId ?? null]));
}

function existing(sql: DatabaseSync, { pid, owner }: Scope, cmd: Command) {
  const row = sql.prepare("SELECT id,signature,body FROM debug_jobs WHERE pid=? AND owner=? AND request_key=?")
    .get(pid, owner, cmd.requestId);
  if (row && row.signature !== signature(cmd)) throw new DebugError(409, "请求号已用于其他调试请求。");
  return decode(row);
}

export function replay(scope: Scope, cmd: Command) {
  return core.debugTransaction(sql => {
    recover(sql, Date.now());
    if (!core.ownedProject(scope.owner, scope.pid)) throw new DebugError(404, "项目不存在。");
    return existing(sql, scope, cmd);
  });
}

// 恢复操作沿 restoredFrom 追溯，跳过已回退分支。Remix 的 pid 和作者均独立。
export function previousIssues(scope: Scope, project: Project) {
  return core.debugTransaction(sql => {
    const { pid, owner } = scope;
    if (project.id !== pid || !core.ownedProject(owner, pid)) return [];
    const versions = new Map(core.listVersions(pid).map(v => [v.id, v]));
    const chain = new Set<string>();
    let id = project.draftVersionId;
    while (id && !chain.has(id)) {
      const v = versions.get(id);
      if (!v) break;
      chain.add(v.id);
      id = v.restoredFrom ?? v.parentVersionId;
    }
    const relevant = new Map<string, DebugJob>();
    const rows = sql.prepare("SELECT id,body FROM debug_jobs WHERE pid=? AND owner=? ORDER BY rowid DESC LIMIT 64")
      .all(pid, owner);
    for (const row of rows) {
      const job = decode(row);
      if (!job || relevant.has(job.issueId) || !chain.has(job.versionId ?? job.baseVersionId)) continue;
      relevant.set(job.issueId, job);
    }
    return [...relevant.values()].filter(j => !["cancelled", "superseded", "not_reproduced"].includes(j.status));
  });
}

export function currentDiagnosis(scope: Scope, baseVersionId: string, prompt: string): DebugDiagnosis | null {
  if (!/原因|为什么|为何|怎么回事|排查|诊断|上次|刚才|失败|没修好|复测|故障|报错|不动|没反应|没有反应/.test(prompt))
    return null;
  return core.debugTransaction(sql => {
    if (core.ownedProject(scope.owner, scope.pid)?.draftVersionId !== baseVersionId) return null;
    const rows = sql.prepare("SELECT id,body FROM debug_jobs WHERE pid=? AND owner=? ORDER BY rowid DESC LIMIT 20")
      .all(scope.pid, scope.owner);
    const words = (s: string) => {
      const parts = s.toLowerCase().match(/[\p{Script=Han}]{2,}|[a-z\d]{3,}/gu) ?? [];
      return new Set(parts.flatMap(v => /^[a-z\d]/.test(v) ? [v] :
        Array.from({ length: v.length - 1 }, (_, i) => v.slice(i, i + 2))));
    };
    const ignored = new Set(["原因", "什么", "为什么", "为什", "怎么", "刚才", "上次", "这个", "问题", "失败", "修复", "复测", "诊断", "故障", "排查", "当前", "还是", "没有"]);
    const asked = [...words(prompt)].filter(w => !ignored.has(w));
    const refers = /^(?:那|它|这个|这里)?(?:刚才|上次|本次|之前|调试|复测)|为什么(?:还是|没修好)|失败的原因/.test(prompt);
    let best: { diagnosis: DebugDiagnosis; score: number } | undefined;
    for (const row of rows) {
      let job: DebugJob | null;
      try { job = decode(row); } catch { continue; }
      if (!job?.diagnosis || job.baseVersionId !== baseVersionId || !job.finishedAt ||
          ["cancelled", "superseded"].includes(job.status)) continue;
      const corpus = words(job.prompt + " " + (job.plan?.goal ?? "") + " " +
        job.diagnosis.findings.map(f => f.summary).join(" "));
      const score = asked.filter(w => corpus.has(w)).length;
      if ((score >= 2 || (refers && !best)) && (!best || score > best.score))
        best = { diagnosis: job.diagnosis, score };
    }
    return best?.diagnosis ?? null;
  });
}

export function enqueue(scope: Scope, cmd: Command, prompt: string, issueId?: string, intentCalls = 0,
  task?: DebugJob["task"]): { job: DebugJob; ticket?: Ticket } {
  return core.debugTransaction((sql, acquire) => {
    const { pid, owner } = scope;
    const now = Date.now();
    recover(sql, now);
    const project = core.ownedProject(owner, pid);
    if (!project) throw new DebugError(404, "项目不存在。");
    const prior = existing(sql, scope, cmd);
    if (prior) return { job: prior };
    if (!project.spec || project.draftVersionId !== cmd.baseVersionId) throw stale();
    if (core.pendingReview(pid)) throw new DebugError(409, "请先确认或取消待处理方案，再排查已保存的草稿。");
    if (sql.prepare("SELECT 1 FROM debug_jobs WHERE preparation IS NOT NULL").get())
      throw new DebugError(409, "正在进行另一项调试，请稍后重试。");
    if (sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qa_reports'").get() &&
        Number(sql.prepare(`SELECT count(*) AS n FROM qa_reports WHERE CASE WHEN json_valid(body) THEN
          json_extract(body,'$.status') IN ('queued','running') AND json_extract(body,'$.startedAt')>? END`)
          .get(now - 60_000)?.n) >= 2) throw new DebugError(409, "浏览器验收繁忙，请稍后再试。");
    const deadline = now + limits().total;
    const preparation = acquire(pid, cmd.baseVersionId, Math.min(now + leaseMs, deadline));
    if (!preparation) throw new DebugError(409, "正在处理其他任务，请稍后再试。");
    const revision = core.protection(pid).revision;
    const job: DebugJob = { id: core.uid("dbg_"), issueId: issueId ?? core.uid("issue_"),
      prompt, task, modelCalls: intentCalls, baseVersionId: cmd.baseVersionId, attempts: [], startedAt: now, status: "queued", message: "已接收，等待排查。" };
    // 已应用的记录与待确认凭据保留，其他历史只保留最近 20 条。
    sql.prepare(`DELETE FROM debug_jobs WHERE rowid IN (SELECT rowid FROM debug_jobs
      WHERE pid=? AND owner=? AND preparation IS NULL AND CASE WHEN json_valid(body)
      THEN json_extract(body,'$.status') NOT IN ('applied','pending_confirmation') END
      ORDER BY rowid DESC LIMIT -1 OFFSET 20)`).run(pid, owner);
    sql.prepare(`INSERT INTO debug_jobs(id,pid,owner,request_key,signature,revision,preparation,deadline,calls,body)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(job.id, pid, owner, cmd.requestId, signature(cmd), revision, preparation, deadline, intentCalls, JSON.stringify(job));
    return { job, ticket: { ...scope, id: job.id, preparation, revision, deadline } };
  });
}

// 心跳、模型计数及进度均在同一个版本/授权/租约围栏内完成。
export function checkpoint(ticket: Ticket, job?: DebugJob, call?: "product" | "plan" | "replan" | "diagnosis" | "repair" | "review") {
  const { owner, pid, id, preparation, deadline } = ticket;
  const saved = core.debugTransaction((sql, _, reserve) => {
    const now = Date.now();
    recover(sql, now);
    const row = sql.prepare("SELECT id,body,calls FROM debug_jobs WHERE pid=? AND owner=? AND id=? AND preparation=?")
      .get(pid, owner, id, preparation);
    if (!row) return false;
    if (job && (job.id !== id || job.baseVersionId !== decode(row)?.baseVersionId)) return false;
    if (call) {
      if (call === "repair" && limits().reproduceOnly)
        throw new DebugError(409, "当前只允许复现，未生成修改。");
      const error = reserve(owner, true, preparation);
      if (error) throw new DebugError(429, error);
    }
    if (job) job.modelCalls = Number(row.calls) + Number(!!call);
    if (job?.finishedAt) core.finishWebPreparation(preparation);
    else sql.prepare("UPDATE web_preparations SET expires=? WHERE id=? AND pid=?")
      .run(Math.min(now + leaseMs, deadline), preparation, pid);
    sql.prepare("UPDATE debug_jobs SET body=?, preparation=?, calls=calls+? WHERE id=?")
      .run(job ? JSON.stringify(job) : String(row.body), job?.finishedAt ? null : preparation, Number(!!call), id);
    return true;
  });
  if (!saved) throw stale();
}

export function cancelJob(scope: Scope, id: string) {
  const job = getJob(scope, id);
  if (!job) return null;
  const { pid, owner } = scope;
  if (job.status === "pending_confirmation" && job.proposalId) {
    const entry = core.proposalEntry(pid, job.proposalId);
    if (entry?.run) throw new DebugError(409, "已开始应用方案，请在工作台停止生成任务。");
    core.cancelReview(pid, job.proposalId);
  } else if (!job.finishedAt) {
    core.debugTransaction(sql => {
      const row = sql.prepare("SELECT preparation FROM debug_jobs WHERE id=? AND pid=? AND owner=?").get(id, pid, owner);
      if (!row?.preparation) throw stale();
      core.finishWebPreparation(String(row.preparation));
      sql.prepare(`UPDATE debug_jobs SET preparation=NULL,body=json_set(body,'$.status','cancelled',
        '$.finishedAt',?,'$.message','已取消，草稿和线上版本保持不变。') WHERE id=?`).run(Date.now(), id);
    });
  }
  return getJob(scope, id);
}
