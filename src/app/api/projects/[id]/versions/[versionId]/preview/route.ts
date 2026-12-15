import { historyPage } from "@/lib/app-page";
import { accessProjectScope, missing } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; versionId: string }> }) {
  const { id, versionId } = await ctx.params;
  const scope = await accessProjectScope(id);
  return scope ? historyPage(scope.project, scope.owner, versionId) : missing();
}
