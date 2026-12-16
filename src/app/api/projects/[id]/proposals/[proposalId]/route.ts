import { accessProject, missing } from "@/lib/session";
import { reviseProposal, startRun } from "@/lib/orchestrator";
import { ruleResponse } from "@/lib/protection";
import * as store from "@/lib/store";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string; proposalId: string }> }) {
  const { id, proposalId } = await ctx.params;
  const project = await accessProject(id, req);
  if (!project) return missing();
  const entry = store.proposalEntry(id, proposalId);
  if (!entry) return missing();
  const body = await req.json().catch(() => null);
  if (!body || Object.keys(body).length !== 1 || !["confirm", "cancel", "refresh", "adjust"].includes(body.action)) {
    return Response.json({ error: "只能确认、取消、调整或刷新已有方案" }, { status: 400 });
  }
  try {
    if (body.action === "confirm" && entry.run) {
      const run = store.getRun(entry.run);
      if (!run || run.projectId !== id || run.proposalId !== proposalId || entry.state !== "accepted")
        throw new store.StaleReview();
      return Response.json({ run, replay: true });
    }
    if (entry.state !== "pending" || entry.candidate.baseVersionId !== project.draftVersionId) throw new store.StaleReview();
    if (body.action === "cancel") {
      store.cancelReview(id, proposalId);
      return Response.json({ cancelled: true });
    }
    if (body.action === "refresh" || body.action === "adjust") {
      return Response.json({ proposal: await reviseProposal(project, entry.candidate, body.action === "adjust") });
    }
    const run = await startRun(project, entry.candidate.prompt, "iterate", {
      parentRunId: store.listRuns(id).at(-1)?.id, candidate: entry.candidate,
    });
    return Response.json({ run });
  } catch (error) {
    if (error instanceof store.ProtectionError) return ruleResponse(error);
    if (error instanceof store.OutdatedImpact || error instanceof store.StaleReview) {
      return Response.json({ error: error.message, recheck: error instanceof store.OutdatedImpact }, { status: 409 });
    }
    return Response.json({ error: "任务繁忙，请刷新后再试" }, { status: 409 });
  }
}
