import { canEdit } from "@/lib/invite";
import { applicationPage, historyPage } from "@/lib/app-page";
import { accessProjectScope, missing } from "@/lib/session";
import { servedPreview } from "@/lib/runtime/service";
import { ownedProject } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const scope = await accessProjectScope((await ctx.params).id);
  if (!scope) return missing();
  const { project, owner } = scope;
  const version = new URL(req.url).searchParams.get("v");
  if (version !== null && version !== project.draftVersionId) return missing();
  if (project.draftVersionId) {
    // A sandboxed data preview authenticates with its own grant, not the editor cookie.
    if (!canEdit(req)) return historyPage(project, owner, project.draftVersionId);
    const page = await servedPreview(owner,project.id,project.draftVersionId).catch(() => null);
    if (page) return page;
    if (ownedProject(owner,project.id)?.draftVersionId !== project.draftVersionId) return missing();
  }
  return applicationPage(project, owner, "preview");
}
