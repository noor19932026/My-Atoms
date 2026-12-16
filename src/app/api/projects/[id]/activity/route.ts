import { z } from "zod";
import { allowedWrite, author, missing } from "@/lib/session";
import { workspaceHeader } from "@/lib/agents/workspace";
import { cancelActivity, readActivity } from "@/lib/agents/activity";
import { progressFor } from "@/lib/agents/rebuild";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Params = { params: Promise<{ id: string }> };
const command = z.object({ requestId:z.string().regex(/^[\w-]{1,100}$/), revision:z.number().int().positive().safe() }).strict();
async function status(req: Request, ctx: Params, stop: boolean) {
  if (stop && !allowedWrite(req)) return missing();
  try {
    const scope = workspaceHeader((await ctx.params).id, await author());
    const key = stop && command.safeParse(await req.json().catch(() => null));
    if (key && !key.success) return Response.json({ error: "无效的停止请求。" }, { status: 400 });
    if (key && readActivity(scope)?.requestId !== key.data.requestId)
      return Response.json({ error: "当前已是另一项任务，停止请求未生效。" }, { status: 409 });
    const task = key ? cancelActivity(scope, key.data.requestId, key.data.revision) : readActivity(scope);
    const activity = task?.baseVersionId === scope.base ? task : null;
    const partial = activity?.status === "failed" ? progressFor(scope, activity.requestId) : undefined;
    return Response.json({ activity, partial }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return error instanceof Error && "status" in error && error.status === 404 ? missing() :
      Response.json({ error: "任务已经变化，请同步当前状态。" }, { status: 409 });
  }
}
export const GET = (req: Request, ctx: Params) => status(req, ctx, false);
export const POST = (req: Request, ctx: Params) => status(req, ctx, true);
