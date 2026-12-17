import { applicationPage } from "@/lib/app-page";
import { visit } from "@/lib/operations/visit";
import { visitor } from "@/lib/session";
import { getProjectBySlug } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const project = getProjectBySlug((await ctx.params).slug);
  if (!project?.publishedVersionId) return new Response("应用不存在", { status: 404 });
  const page = await applicationPage(project, await visitor(), "live");
  if (page.ok) await visit(_req,"published",undefined,project.id).catch(()=>{});
  return page;
}
