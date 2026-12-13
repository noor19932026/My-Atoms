import { resourcePage } from "@/lib/app-page";
import { communityResponse } from "@/lib/community";
import { visitor } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return communityResponse(async () => {
    const { id } = await ctx.params;
    return resourcePage(id, await visitor());
  });
}
