import { accessProject, missing } from "@/lib/session";
import { getVersion } from "@/lib/store";
import { startRun } from "@/lib/orchestrator";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await accessProject(id, req);
  if (!project) return missing();
  const body = await req.json().catch(() => null);
  const version = getVersion(id, String(body?.versionId || ""));
  if (!version) return missing();
  try {
    const run = await startRun(project, "恢复草稿", "restore", version.runId, version);
    return Response.json({ run });
  } catch {
    return Response.json({ error: "项目忙或草稿已变化" }, { status: 409 });
  }
}
