import { accessProject, missing } from "@/lib/session";
import { startRun } from "@/lib/orchestrator";
import * as store from "@/lib/store";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string; proposalId: string }> }) {
  const { id, proposalId } = await ctx.params;
  const project = await accessProject(id, req);
  if (!project) return missing();
  const entry = store.proposalEntry(id, proposalId);
  if (!entry) return missing();
  const body = await req.json().catch(() => null);
  if (!body || Object.keys(body).length !== 1 || !["confirm", "cancel", "refresh"].includes(body.action)) {
    return Response.json({ error: "只能确认、取消或刷新已有方案" }, { status: 400 });
  }
  try {
    if (body.action === "confirm" && entry.run) {
      const run = store.getRun(entry.run);
      if (!run || run.projectId !== id) throw new store.StaleReview();
      return Response.json({ run, replay: true });
    }
    if (entry.state !== "pending" || entry.candidate.baseVersionId !== project.draftVersionId) throw new store.StaleReview();
    if (body.action === "cancel") {
      store.cancelReview(id, proposalId);
      return Response.json({ cancelled: true });
    }
    if (body.action === "refresh") {
      return Response.json({ proposal: store.saveReview(id, entry.candidate, proposalId) });
    }
    const run = await startRun(project, entry.candidate.prompt, "iterate", store.listRuns(id).at(-1)?.id,
      undefined, entry.candidate);
    return Response.json({ run });
  } catch (error) {
    if (error instanceof store.OutdatedImpact || error instanceof store.StaleReview) {
      return Response.json({ error: error.message, recheck: error instanceof store.OutdatedImpact }, { status: 409 });
    }
    return Response.json({ error: "任务繁忙，请刷新后再试" }, { status: 409 });
  }
}
