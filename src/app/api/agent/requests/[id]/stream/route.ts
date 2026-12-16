import { streamResponse } from "@/lib/agents/events";
import { AgentRequestError, requestEvents } from "@/lib/agents/requests";
import { withAuthor, type Params } from "../../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: Request, ctx: Params) {
  return withAuthor(req, async actor => {
    const { id } = await ctx.params;
    const raw = req.headers.get("Last-Event-ID") ?? new URL(req.url).searchParams.get("after") ?? "0";
    if (!/^\d+$/.test(raw)) throw new AgentRequestError("invalid_request", "无效的事件序号。");
    return streamResponse(req.signal, Number(raw), cursor => requestEvents(actor, id, cursor));
  });
}
