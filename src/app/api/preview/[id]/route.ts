import { applicationPage } from "@/lib/app-page";
import { author, missing } from "@/lib/session";
import { ownedProject } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const owner = await author();
  const project = ownedProject(owner, (await ctx.params).id);
  if (!project) return missing();
  const version = new URL(req.url).searchParams.get("v");
  if (version !== null && version !== project.draftVersionId) return missing();
  return applicationPage(project, owner, "preview");
}
