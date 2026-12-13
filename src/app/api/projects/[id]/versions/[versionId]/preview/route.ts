import { historyPage } from "@/lib/app-page";
import { author, missing } from "@/lib/session";
import { ownedProject } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; versionId: string }> }) {
  const { id, versionId } = await ctx.params;
  const owner = await author();
  const project = ownedProject(owner, id);
  return project ? historyPage(project, owner, versionId) : missing();
}
