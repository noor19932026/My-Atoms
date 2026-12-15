import { accessProjectScope, missing } from "@/lib/session";
import { changeShare, projectResource } from "@/lib/store";
import { communityJson, communityResponse, readBody, shareCommand } from "@/lib/community";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Context) {
  return communityResponse(async () => {
    const { id } = await ctx.params;
    const scope = await accessProjectScope(id);
    return scope ? communityJson({ resource: projectResource(id, scope.owner) }) : missing();
  });
}

export async function POST(req: Request, ctx: Context) {
  return communityResponse(async () => {
    const { id } = await ctx.params;
    const scope = await accessProjectScope(id, req);
    if (!scope) return missing();
    const command = shareCommand(await readBody(req));
    return communityJson({ resource: changeShare(id, scope.owner, command) });
  });
}
