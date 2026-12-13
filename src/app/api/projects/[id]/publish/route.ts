import { accessProject, missing } from "@/lib/session";
import { publish } from "@/lib/store";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!await accessProject(id, req)) return missing();
  const body = await req.json().catch(() => null);
  if (typeof body?.versionId !== "string" ||
      !(body.expectedDeploymentId === null || typeof body.expectedDeploymentId === "string")) {
    return Response.json({ error: "请指定版本和当前部署" }, { status: 400 });
  }
  const deployment = publish(id, body.versionId, body.expectedDeploymentId);
  if (!deployment) return Response.json({ error: "版本不可用或部署已变化，请刷新" }, { status: 409 });
  return Response.json(deployment);
}
