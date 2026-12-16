import { cancelRequest } from "@/lib/agents/requests";
import { json, withAuthor, type Params } from "../../http";

export const runtime = "nodejs";

export function POST(req: Request, ctx: Params) {
  return withAuthor(req, async actor => {
    const { id } = await ctx.params;
    return json(cancelRequest(actor, id, await req.json().catch(() => null)));
  });
}
