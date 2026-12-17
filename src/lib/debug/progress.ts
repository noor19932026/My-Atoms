import { agentTransaction, digest, readTransaction } from "../store";
import { webFiles } from "../web/build";
import type { Spec } from "../types";
import type { DebugAttempt, DebugJob, DebugPlan } from "./types";
import type { Ticket } from "./store";

// A stronger checkpoint keeps every already verified goal, with no missing preservation checks.
export function improves(plan:DebugPlan, previous:DebugAttempt | undefined, next:DebugAttempt) {
  if (!next.digest || next.checks.length !== plan.checks.length) return false;
  let gained = false;
  for (const c of plan.checks) {
    const rows = next.checks.filter(r=>r.id===c.id);
    if (rows.length !== 1 || !rows[0].actual.trim()) return false;
    const passed = rows[0].status === "passed";
    const held = previous?.checks.some(r=>r.id===c.id && r.status==="passed");
    if ((held || c.role==="regression") && !passed) return false;
    if (c.role==="goal" && passed && !held) gained=true;
  }
  return gained;
}

// Checkpoints can only be used as input to another isolated edit. No proposal or preview grant is created.
export function retain(ticket:Ticket, job:DebugJob, attempt:DebugAttempt, spec:Spec) {
  if (!job.plan || !spec.web || attempt.digest!==digest(JSON.stringify(webFiles(spec.web)))) return false;
  return agentTransaction(sql=>!!sql.prepare(`INSERT OR IGNORE INTO debug_progress(job,round,plan,digest,spec)
    SELECT id,?,?,?,? FROM debug_jobs WHERE id=? AND pid=? AND owner=? AND preparation=? AND deadline>?
    AND json_extract(body,'$.baseVersionId')=?`).run(attempt.round, job.plan!.digest, attempt.digest!, JSON.stringify(spec),
      ticket.id,ticket.pid,ticket.owner,ticket.preparation,Date.now(),job.baseVersionId).changes);
}

export function restoreProgress(ticket:Ticket, previous:DebugJob, plan:DebugPlan) {
  if (previous.plan?.digest!==plan.digest || !previous.bestRound ||
      !["needs_review","failed","timed_out"].includes(previous.status)) return;
  const prior=previous.attempts.find(a=>a.round===previous.bestRound);
  if (!prior || !improves(plan,undefined,prior)) return;
  const row=readTransaction(sql=>sql.prepare(`SELECT s.spec FROM debug_progress s
    JOIN debug_jobs d ON d.id=s.job JOIN projects p ON p.id=d.pid AND p.owner=d.owner
    JOIN debug_jobs j ON j.pid=d.pid AND j.owner=d.owner
    WHERE d.pid=? AND d.owner=? AND d.id=? AND s.round=? AND s.plan=? AND s.digest=?
      AND j.id=? AND j.preparation=? AND j.deadline>? AND json_extract(p.body,'$.draftVersionId')=?
      AND json_extract(j.body,'$.issueId')=json_extract(d.body,'$.issueId') AND json_valid(s.spec)`)
    .get(ticket.pid,ticket.owner,previous.id,prior.round,plan.digest,prior.digest!,ticket.id,ticket.preparation,Date.now(),previous.baseVersionId));
  if (!row) return;
  const spec=JSON.parse(String(row.spec)) as Spec;
  if (spec.web && digest(JSON.stringify(webFiles(spec.web)))===prior.digest) return {spec,prior};
}
