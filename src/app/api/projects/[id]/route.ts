import { accessProjectScope } from "@/lib/session";
import { features } from "@/lib/features";
import { conversation } from "@/lib/dialogue";
import * as store from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const scope = await accessProjectScope(id);
  if (!scope) return Response.json({ error: "项目不存在" }, { status: 404 });
  const { project, owner } = scope;

  const [files, versions, runs] = await Promise.all([
    store.getFiles(project),
    store.listVersions(id),
    store.listRuns(id),
  ]);

  return Response.json({
    project,
    capabilities: features(),
    protection: store.protection(id),
    deployment: store.getDeployment(project),
    files,
    versions: versions.map((v) => ({
      id: v.id,
      runId: v.runId,
      label: v.label,
      createdAt: v.createdAt,
      fileCount: v.fileCount,
    })),
    runs,
    history: conversation(project, runs, versions),
    proposal: store.pendingReview(id),
    diagnostics: features().diagnostics ? store.diagnostics(id) : [],
    events: runs.length ? store.getEvents(runs[runs.length - 1].id) : [],
    balance: store.getBalance(owner),
  });
}
