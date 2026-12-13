import { appPath } from "@/lib/app-path";
import { accessProject, missing } from "@/lib/session";
import { getVersion, ProtectionError, publish, uid } from "@/lib/store";
import { inspectRules, ruleResponse } from "@/lib/protection";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await accessProject(id, req);
  if (!project) return missing();
  const body = await req.json().catch(() => null);
  if (typeof body?.versionId !== "string" ||
      !(body.expectedDeploymentId === null || typeof body.expectedDeploymentId === "string")) {
    return Response.json({ error: "请指定版本和当前部署" }, { status: 400 });
  }
  const version = getVersion(id, body.versionId);
  if (!version) return missing();
  try {
    const { ruleRevision } = await inspectRules({ requestId: uid("req_"), projectId: id, targetVersionId: version.id,
      baseVersionId: project.draftVersionId, deploymentId: project.deploymentId }, "publish", "beforePublish", version.spec);
    const deployment = publish(id, version.id, body.expectedDeploymentId, ruleRevision);
    if (!deployment) return Response.json({ error: "版本不可用或部署已变化，请刷新" }, { status: 409 });
    return Response.json({ ...deployment, url: appPath(deployment.url) });
  } catch (error) {
    if (error instanceof ProtectionError) return ruleResponse(error);
    throw error;
  }
}
