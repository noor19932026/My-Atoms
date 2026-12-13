import { accessRun, missing } from "@/lib/session";
import * as store from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TERMINAL = new Set(["ready", "failed", "cancelled", "deployed"]);

/**
 * SSE：先回放历史事件，再推实时。
 * 事件持久化在 run 日志里 → 刷新/断线都能续上（Last-Event-ID）。
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!await accessRun(id)) return missing();
  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const write = (s: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(s));
        } catch {
          closed = true;
        }
      };

      write("retry: 1500\n\n");

      const lastId = req.headers.get("last-event-id");
      let seq = lastId ? Number(lastId) || 0 : 0;
      let idle = 0;
      let missingTicks = 0;

      while (!closed) {
        store.expireRun(id);
        let events = [] as Awaited<ReturnType<typeof store.getEvents>>;
        try {
          events = await store.getEvents(id, seq);
        } catch {
          break;
        }

        for (const ev of events) {
          seq = ev.seq;
          write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`);
        }

        const run = store.getRun(id);

        if (!run) {
          missingTicks++;
          if (missingTicks > 20) break;
        } else if (TERMINAL.has(run.status) && events.length === 0 && !store.getEvents(id, seq).length) {
          break;
        }

        idle++;
        if (idle % 40 === 0) write(": ping\n\n"); // 保活，防止中间层掐断

        await new Promise((r) => setTimeout(r, 250));
      }

      try {
        controller.close();
      } catch {
        /* already closed */
      }
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
