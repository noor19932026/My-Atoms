import { usageTurn } from "@/lib/usage";
import { after } from "next/server";
import { acceptRequest, AgentRequestError, executeRequest } from "@/lib/agents/requests";
import { runReadOnly } from "@/lib/agents/decision";
import { json, withAuthor } from "./http";

export const runtime = "nodejs";

export function POST(req: Request) {
  return withAuthor(req, async actor => {
    if (process.env.ATOMS_AGENT_READONLY !== "1")
      throw new AgentRequestError("not_found", "资源不存在。");
    const { receipt, ticket } = acceptRequest(actor, await req.json().catch(() => null));
    if (ticket) after(() => executeRequest(ticket, context => {
      const turn = usageTurn();
      turn.link("agent:" + context.taskId, "request");
      turn.link("project:" + context.scope.pid, "readonly:" + context.taskId);
      return turn.run(() => runReadOnly(context));
    }));
    return json(receipt, 202);
  });
}
