import { allowedWrite, author, missing } from "@/lib/session";
import { changeShare, ownedProject, projectResource } from "@/lib/store";
import { communityJson, communityResponse, readBody, shareCommand } from "@/lib/community";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Context) {
  return communityResponse(async () => {
    const { id } = await ctx.params;
    return communityJson({ resource: projectResource(id, await author()) });
  });
}

export async function POST(req: Request, ctx: Context) {
  return communityResponse(async () => {
    const { id } = await ctx.params;
    const owner = await author();
    if (!allowedWrite(req) || !ownedProject(owner, id)) return missing();
    const command = shareCommand(await readBody(req));
    return communityJson({ resource: changeShare(id, owner, command) });
  });
}
