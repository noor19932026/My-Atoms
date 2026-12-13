import { readSessions, type SessionContext } from "@/lib/design/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: SessionContext) {
  return readSessions((await ctx.params).id);
}
