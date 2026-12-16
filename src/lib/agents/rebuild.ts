import { ActivityPaused, agentTransaction, readTransaction, uid, protection, pendingReview, StaleReview } from "../store";
import { partialOf, rebuildOf, type PartialReport } from "./partial";
import { problem, type Header } from "./workspace";
import type { DebugJob, DebugPlan } from "../debug/types";

type Recovery = { plan: DebugPlan; task: NonNullable<DebugJob["task"]> };
type Scope = Pick<Header, "pid" | "owner" | "base">;
export function saveProgress(scope: Scope, requestId: string, error: unknown, preparation?: string) {
  const partial = partialOf(error);
  if (!partial) return;
  const rebuild = rebuildOf(error);
  const canRebuild = !!rebuild && partial.keep.length > 0 && !pendingReview(scope.pid);
  const ref = uid("part_");
  const details = { ...partial, keep: canRebuild ? partial.keep : [], ref };
  const rules = protection(scope.pid).revision;
  agentTransaction(sql => {
    if (preparation) {
      const state = sql.prepare(`SELECT a.status FROM workspace_activities a JOIN web_preparations w ON w.id=a.preparation
        WHERE a.pid=? AND a.owner=? AND a.id=? AND a.preparation=? AND w.expires>?`)
        .get(scope.pid, scope.owner, requestId, preparation, Date.now())?.status;
      if (state === "checking") throw new ActivityPaused();
      if (state !== "running") throw new StaleReview();
    }
    const saved = sql.prepare(`INSERT INTO partial_reports(ref,pid,owner,base,request_id,rules,report,rebuild)
      SELECT ?,p.id,p.owner,?,?,?,?,? FROM projects p WHERE p.owner=? AND p.id=?
      AND json_extract(p.body,'$.draftVersionId')=?`).run(ref, scope.base!, requestId, rules,
      JSON.stringify(details), canRebuild ? JSON.stringify(rebuild) : null, scope.owner, scope.pid, scope.base!);
    if (!saved.changes) throw new StaleReview();
  });
  return details;
}

export function progressFor(scope: Scope, requestId: string) {
  if (!scope.base) return;
  const row = readTransaction(sql => sql.prepare(`SELECT r.report,r.rules FROM partial_reports r
    JOIN projects p ON p.id=r.pid AND p.owner=r.owner AND json_extract(p.body,'$.draftVersionId')=r.base
    WHERE r.pid=? AND r.owner=? AND r.base=? AND r.request_id=?`).get(scope.pid, scope.owner, scope.base!, requestId));
  if (!row) return;
  const report = JSON.parse(String(row.report)) as PartialReport & {ref:string};
  if (pendingReview(scope.pid) || protection(scope.pid).revision !== row.rules) report.keep = [];
  return report;
}

export function rebuildRequest(head: Header, ref: unknown, prompt: string) {
  if (typeof ref !== "string" || !head.base || head.pending || head.view?.kind !== "draft")
    return problem(409, "请核对当前草稿和已有方案。");
  const row = readTransaction(sql => sql.prepare(`SELECT r.report,r.rules,r.rebuild FROM partial_reports r
    JOIN projects p ON p.id=r.pid AND p.owner=r.owner AND json_extract(p.body,'$.draftVersionId')=r.base
    WHERE r.pid=? AND r.owner=? AND r.base=? AND r.ref=?
      AND NOT EXISTS(SELECT 1 FROM proposals WHERE pid=r.pid AND state='pending')`)
    .get(head.pid, head.owner, head.base!, ref));
  if (!row?.rebuild || protection(head.pid).revision !== row.rules) return problem(409, "分项依据已失效，请重新查询。");
  const { keep, exclude } = JSON.parse(String(row.report)) as PartialReport;
  if (!keep.length || !exclude.length || prompt !== keep.join("\n")) return problem(409, "所选范围与已核实的目标不一致。");
  const { task, plan } = JSON.parse(String(row.rebuild)) as Recovery;
  return { ...task, goals: keep, grounded: true, rebuildPlan: plan };
}
