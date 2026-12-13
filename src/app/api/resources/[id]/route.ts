import { communityJson, communityResponse } from "@/lib/community";
import { getResource } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return communityResponse(async () => {
    const { id } = await ctx.params;
    return communityJson({ resource: getResource(id) });
  });
}
