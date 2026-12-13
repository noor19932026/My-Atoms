import { accessProject } from "@/lib/session";
import * as store from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 返回完整文件内容（演示规模下体积很小，一次取回最简单） */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await accessProject(id);
  if (!project) return Response.json({ error: "项目不存在" }, { status: 404 });
  const files = store.getFiles(project);
  if (project.draftVersionId && !Object.keys(files).length) {
    return Response.json({ error: "草稿文件不可用" }, { status: 503 });
  }
  return Response.json({ files });
}
