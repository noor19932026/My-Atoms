import { author, editorAccess, missing } from "@/lib/session";
import { readTransaction, sharedDemo } from "@/lib/store";
import { progress } from "@/lib/chat/progress";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req:Request, ctx:{params:Promise<{id:string}>}) {
  const {id} = await ctx.params;
  const url = new URL(req.url);
  const ref = url.searchParams.get("ref") ?? "";
  const actor = await author();
  if (!actor || await editorAccess() === "viewer" || !/^(message|debug|run):[\w-]{1,110}$/.test(ref) ||
      !readTransaction(sql => sql.prepare("SELECT 1 FROM projects WHERE id=? AND (owner=? OR ?=1)").get(id,actor,Number(sharedDemo()))))
    return missing();
  let cursor = Number(req.headers.get("last-event-id") || url.searchParams.get("after") || 0);
  if (!Number.isSafeInteger(cursor) || cursor<0) return missing();
  if (url.searchParams.has("once"))
    return Response.json(progress(id, ref, cursor) ?? null, { headers:{"Cache-Control":"private, no-store"} });
  const encoder = new TextEncoder();
  let stopped = false;
  const stream = new ReadableStream({
    async start(controller) {
      const opened = Date.now();
      let last = 0;
      try {
        while (!stopped && !req.signal.aborted && Date.now()-opened<55000) {
          const packet = progress(id,ref,cursor);
          if (packet && (!last || packet.cursor>cursor || packet.done || Date.now()-last>=5000)) {
            last = Date.now();
            cursor = packet.cursor;
            controller.enqueue(encoder.encode("id: "+cursor+"\ndata: "+JSON.stringify(packet)+"\n\n"));
            if (packet.done) break;
          }
          if (!packet && Date.now()-opened>6500) break;
          await new Promise(resolve => setTimeout(resolve, 600));
        }
      } finally { if (!stopped) controller.close(); }
    },
    cancel() { stopped = true; },
  });
  return new Response(stream,{headers:{ "Content-Type":"text/event-stream; charset=utf-8",
    "Cache-Control":"private, no-store, no-transform", "X-Accel-Buffering":"no" }});
}
