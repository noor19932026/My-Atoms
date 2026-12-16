import { readOnlyUsage } from "@/lib/usage";
import type { Snapshot } from "@/lib/agents/contracts";
import { protocol } from "@/lib/agents/contracts";
import type { RequestError } from "@/lib/agents/contracts";
import { AgentRequestError } from "@/lib/agents/requests";
import { allowedWrite, author } from "@/lib/session";

export type Params = { params: Promise<{ id: string }> };
const status: Record<RequestError["code"], number> = {
  invalid_request: 400, not_found: 404, stale: 409, key_conflict: 409, rate_limited: 429, unavailable: 503,
};

export function json(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export function snapshotResponse(view: Snapshot) {
  const usage = view.terminal && readOnlyUsage(view.task.taskId);
  return json(usage ? { ...view, usage } : view);
}

export async function withAuthor(req: Request, work: (actor: string) => Response | Promise<Response>) {
  try {
    const actor = await author();
    if (!actor || (req.method === "POST" && !allowedWrite(req)))
      throw new AgentRequestError("not_found", "资源不存在。");
    return await work(actor);
  } catch (error) {
    const { code, message } = error instanceof AgentRequestError ? error :
      new AgentRequestError("unavailable", "查证服务暂时不可用，请稍后查询。");
    return json({ protocol, code, message } satisfies RequestError, status[code]);
  }
}
