import { accessProject, missing } from "@/lib/session";
import { features } from "@/lib/features";
import { compareVersions } from "@/lib/review";
import { getVersion } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!features().compare || !await accessProject(id)) return missing();
  const params = new URL(req.url).searchParams;
  const before = getVersion(id, params.get("from") || "");
  const after = getVersion(id, params.get("to") || "");
  if (!before || !after) return missing();
  return Response.json(compareVersions(before, after), { headers: { "cache-control": "private, no-store" } });
}
