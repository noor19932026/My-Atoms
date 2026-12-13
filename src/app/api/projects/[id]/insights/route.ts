import { accessProject, missing } from "@/lib/session";
import { projectContext } from "@/lib/context/project";
import { report } from "@/lib/insights/report";
import { getVersion, protection, StaleReview } from "@/lib/store";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await accessProject(id, req);
  if (!project) return missing();
  const raw = await req.text();
  if (Buffer.byteLength(raw) > 1024) return Response.json({ error: "检索条件过长" }, { status: 413 });
  let body;
  try { body = JSON.parse(raw); } catch { body = null; }
  if (!body || typeof body.query !== "string" || body.query.length > 80 ||
      Object.keys(body).some(key => !["query", "version"].includes(key))) {
    return Response.json({ error: "检索条件无效" }, { status: 400 });
  }
  if (!project.spec || !project.draftVersionId || body.version !== project.draftVersionId)
    return Response.json({ error: "草稿已变化，请刷新工作台。" }, { status: 409 });
  const query = body.query.trim();
  try {
    const context = projectContext(project, query);
    const draft = getVersion(id, project.draftVersionId);
    if (!draft) return missing();
    return Response.json(report(project, context, query, project.spec.web ? [] : protection(id).rules, draft.files),
      { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof StaleReview) return Response.json({ error: "草稿已变化，请刷新工作台。" }, { status: 409 });
    return Response.json({ error: "暂时无法读取项目资料。" }, { status: 503 });
  }
}
