import { writeSession, type SessionContext } from "@/lib/design/http";

export const runtime = "nodejs";

export async function POST(request: Request, ctx: SessionContext) {
  return writeSession(request, "cancel", (await ctx.params).id);
}
