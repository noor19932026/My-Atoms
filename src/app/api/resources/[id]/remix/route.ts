import { communityJson, communityResponse, readBody, textField } from "@/lib/community";
import { allowedWrite, author, missing } from "@/lib/session";
import { remixResource } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return communityResponse(async () => {
    if (!allowedWrite(req)) return missing();
    const { id } = await ctx.params;
    const body = await readBody(req);
    const revision = textField(body.expectedRevision, "分享修订编号", 128);
    const requestId = textField(body.requestId, "请求编号", 128);
    const project = remixResource(id, await author(true), revision, requestId);
    return communityJson({ project });
  });
}
