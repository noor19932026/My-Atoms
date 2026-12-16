import { requestSnapshot } from "@/lib/agents/requests";
import { snapshotResponse, withAuthor, type Params } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: Request, ctx: Params) {
  return withAuthor(req, async actor => snapshotResponse(requestSnapshot(actor, (await ctx.params).id)));
}
