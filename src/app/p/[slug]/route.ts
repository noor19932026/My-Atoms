import { applicationPage } from "@/lib/app-page";
import { visitor } from "@/lib/session";
import { getProjectBySlug } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const project = getProjectBySlug((await ctx.params).slug);
  if (!project?.publishedVersionId) return new Response("应用不存在", { status: 404 });
  return applicationPage(project, await visitor(), "live");
}
