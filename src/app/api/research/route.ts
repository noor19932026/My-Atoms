import { allowedWrite, author, missing } from "@/lib/session";
import { reserveRequest } from "@/lib/store";
import { estimate, research, requestSchema } from "@/lib/research";
import { usageTurn } from "@/lib/usage";
import { llmEnabled, ModelHttpError } from "@/lib/llm";

export const runtime = "nodejs";
const active = new Set<string>();
const problem = (error: string, status: number) => Response.json({ error }, { status });

export async function POST(req: Request) {
  if (!allowedWrite(req)) return missing();
  if (process.env.ATOMS_WEB_RESEARCH === "0" || !llmEnabled()) return problem("联网调研未启用。", 503);
  if (!req.headers.get("content-type")?.startsWith("application/json") ||
      !req.headers.has("content-length") || Number(req.headers.get("content-length")) > 12288)
    return problem("请提交简短的调研问题或单个网址。", 413);
  const parsed = requestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return problem("请检查关键词或公开网址，使用标准 HTTP/HTTPS 地址。", 400);
  const owner = await author(true);
  if (active.size >= 2 || active.has(owner)) return problem("调研任务正在进行，请稍后再试。", 429);
  const limit = reserveRequest(owner, false);
  if (limit) return problem(limit, 429);
  const turn = usageTurn();
  const start = Date.now();
  const cancel = new AbortController();
  const signal = AbortSignal.any([cancel.signal, req.signal, AbortSignal.timeout(45000)]);
  active.add(owner);
  return new Response(new ReadableStream({
    async start(controller) {
      function send(event: object) {
        if (!cancel.signal.aborted) controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
      }
      try {
        const result = await turn.run(() => research(parsed.data, signal, step => send({ step, ms: Date.now() - start })));
        const totals = turn.totals();
        const input = totals?.inputTokens ?? null;
        const output = totals?.outputTokens ?? null;
        send({ result: { ...result, input, output, mode: parsed.data.mode, time: Date.now(),
          ms: Date.now() - start, cost: estimate(input, output, result.searches) } });
      } catch (error) {
        const message = signal.aborted ? "调研超时或已取消。" : error instanceof ModelHttpError
          ? "百炼请求失败（HTTP " + error.statusCode + "），请核对模型权限与额度。"
          : error instanceof Error && /^(请检查北京|无法取得公开|仅允许能解析|百炼未返回|请先配置百炼|没有取得所选)/.test(error.message)
            ? error.message : "调研未完成，请检查网络或稍后重试。";
        send({ error: message, ms: Date.now() - start, usage: turn.totals() });
      } finally {
        active.delete(owner);
        if (!cancel.signal.aborted) controller.close();
      }
    },
    cancel() { cancel.abort(); },
  }), { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "private, no-store",
    "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff" } });
}
