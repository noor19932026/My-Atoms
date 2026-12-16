import { requestSnapshot } from "@/lib/agents/requests";
import { json, withAuthor, type Params } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: Request, ctx: Params) {
  return withAuthor(req, async actor => json(requestSnapshot(actor, (await ctx.params).id)));
}
