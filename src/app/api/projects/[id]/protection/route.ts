import { accessProject, missing } from "@/lib/session";
import { changeProtection, protection, ProtectionError, StaleReview } from "@/lib/store";
import { proposeRules, ruleResponse } from "@/lib/protection";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Context) {
  const { id } = await ctx.params;
  if (!await accessProject(id)) return missing();
  try {
    return Response.json({ protection: protection(id) }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof ProtectionError) return ruleResponse(error);
    throw error;
  }
}

export async function POST(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  const project = await accessProject(id, req);
  if (!project) return missing();
  const data = await req.json().catch(() => null);
  const invalid = () => Response.json({ error: "请指定规则操作和当前修订号" }, { status: 400 });
  if (!data || !Number.isSafeInteger(data.expectedRevision) || Object.keys(data).length !== 3) return invalid();
  const { action, prompt, ruleId, pendingId, expectedRevision } = data;
  try {
    if (action === "propose" && typeof prompt === "string" && prompt.trim() && prompt.length <= 4000) {
      const state = proposeRules(project, prompt.trim(), expectedRevision);
      if (!state) return Response.json({ error: "请描述需要保护的已有模块或字段" }, { status: 400 });
      return Response.json({ protection: state });
    }
    if ((action === "confirm" || action === "cancel") && typeof pendingId === "string") {
      return Response.json({ protection: changeProtection(id, expectedRevision, { action, pendingId }) });
    }
    if (action === "remove" && typeof ruleId === "string") {
      return Response.json({ protection: changeProtection(id, expectedRevision, { action, ruleId }) });
    }
    return invalid();
  } catch (error) {
    if (error instanceof ProtectionError) return ruleResponse(error);
    if (error instanceof StaleReview) return Response.json({ error: error.message }, { status: 409 });
    throw error;
  }
}
