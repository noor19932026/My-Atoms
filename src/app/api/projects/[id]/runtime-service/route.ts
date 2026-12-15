import { accessProjectScope, missing } from "@/lib/session";
import { controlRuntime, runtimeState } from "@/lib/runtime/service";
import { reserveRequest } from "@/lib/store";
import { z } from "zod";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Context = { params: Promise<{ id:string }> };
const command = z.object({ versionId:z.string().min(1).max(100), action:z.enum(["start","restart","stop"]) }).strict();

export async function GET(_req:Request, ctx:Context) {
  const { id } = await ctx.params;
  const scope = await accessProjectScope(id);
  if (!scope) return missing();
  return Response.json({ service: runtimeState(scope.owner,id) }, { headers:{ "Cache-Control":"private, no-store" } });
}

export async function POST(req:Request, ctx:Context) {
  const { id } = await ctx.params;
  const scope = await accessProjectScope(id, req);
  if (!scope) return missing();
  const parsed = command.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error:"无效的服务操作。" }, { status:400 });
  const { action, versionId } = parsed.data;
  if (versionId !== scope.project.draftVersionId) return Response.json({ error:"草稿已变化，请刷新。" }, { status:409 });
  if (action !== "stop") {
    const blocked = reserveRequest(scope.owner,false);
    if (blocked) return Response.json({ error:blocked }, { status:429 });
  }
  try { return Response.json({ service:await controlRuntime(scope.owner,id,versionId,action) }); }
  catch {
    return Response.json({ error:"运行环境不可用、忙碌或版本已变化。请刷新状态，已保存的项目不受影响。" }, { status:503 });
  }
}
