import { accessProject, author, missing } from "@/lib/session";
import { acceptance } from "@/lib/qa/service";
import { debugBrowserBusy } from "@/lib/debug/store";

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
    const owner = await author();
    if (start && debugBrowserBusy()) {
      // 调试与草稿验收共享浏览器资源，已开始的本版本检查仍允许合并查询。
      const current = acceptance(owner, id);
      if (current && "report" in current && current.report && !current.report.finishedAt &&
          current.report.versionId === input.expectedVersionId) return respond(current);
      return respond({ error: "浏览器正在复现故障，请稍后再验收。" }, 409);
    }
    const result = acceptance(owner, id, input?.expectedVersionId);
    if (result === null) return missing();
    if ("error" in result) return respond(result, 409);
    return respond(result);
  } catch {
    return respond({ error: "验收服务暂不可用，请稍后重试" }, 503);
  }
}

export const GET = (req: Request, ctx: Context) => handle(req, ctx, false);
export const POST = (req: Request, ctx: Context) => handle(req, ctx, true);
