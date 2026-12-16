import { projectUsage } from "@/lib/usage";
import { expireRun, getRun } from "@/lib/store";
import { accessRun } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await accessRun(id);
  if (!run) return Response.json({ error: "run 不存在" }, { status: 404 });
  expireRun(id);
  const saved = getRun(id);
  return Response.json({ run: saved?.finishedAt ? projectUsage(saved.projectId).run(saved) : saved });
}
