import { accessProject, author, missing } from "@/lib/session";
import { acceptance } from "@/lib/qa/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

async function handle(req: Request, ctx: Context, start: boolean) {
  const respond = (data: unknown, status = 200) =>
    Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
  try {
    const { id } = await ctx.params;
    const project = await accessProject(id, start ? req : undefined);
    if (!project) return missing();
    const input = start ? await req.json().catch(() => null) : undefined;
    if (start && (typeof input?.expectedVersionId !== "string" || !input.expectedVersionId ||
      Object.keys(input).length !== 1)) return respond({ error: "请仅指定要验收的草稿版本" }, 400);
    const result = acceptance(await author(), id, input?.expectedVersionId);
    if (result === null) return missing();
    if ("error" in result) return respond(result, 409);
    return respond(result);
  } catch {
    return respond({ error: "验收服务暂不可用，请稍后重试" }, 503);
  }
}

export const GET = (req: Request, ctx: Context) => handle(req, ctx, false);
export const POST = (req: Request, ctx: Context) => handle(req, ctx, true);
