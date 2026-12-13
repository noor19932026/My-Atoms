import { accessRun, missing } from "@/lib/session";
import { stopRun } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!await accessRun(id, _req)) return missing();
  const ok = stopRun(id, "cancelled");
  return Response.json({ ok });
}
