import { accessProject } from "@/lib/session";
import * as store from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 导出全部源码：让用户"随时可以把代码带走" */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await accessProject(id);
  if (!project) return Response.json({ error: "项目不存在" }, { status: 404 });

  const files = await store.getFiles(project);
  if (project.draftVersionId && !Object.keys(files).length) {
    return Response.json({ error: "草稿文件不可用，无法导出" }, { status: 503 });
  }
  return Response.json(
    {
      app: project.name,
      spec: project.spec,
      generatedAt: new Date().toISOString(),
      files,
    },
    {
      headers: {
        "content-disposition": `attachment; filename="${project.slug}-source.json"`,
      },
    },
  );
}
