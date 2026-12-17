import { z } from "zod";
import { attached, readChatBody } from "../chat/attachments";
import { allowedWrite, author, missing, sharedDemo } from "../session";
import { designUsage, usageTurn } from "../usage";
import { applyCommand } from "./service";
import { DesignError, getSession, getSessionOwner, listSessions, type DesignCommand } from "./store";

const headers = { "cache-control": "private, no-store" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
const requestId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const prompt = z.string().trim().min(1).max(4000);
const create = z.object({ requestId, prompt }).strict();
const edit = z.object({ requestId, expectedRevision: z.number().int().positive().safe() }).strict();
const message = edit.extend({ message: prompt }).strict();
export type SessionContext = { params: Promise<{ id: string }> };

function failure(error: unknown) {
  if (error instanceof DesignError) {
    if (error.status === 404) return missing();
    return json({ error: error.message }, error.status);
  }
  if (error instanceof Error && "status" in error && (error.status === 422 || error.status === 429)) {
    return json({ error: error.message }, error.status);
  }
  return json({ error: "本次请求未能完成，请保留输入并重试" }, 503);
}

export async function readSessions(id?: string) {
  try {
    if (id) {
      const owner = sharedDemo() ? getSessionOwner(id) : await author();
      return owner ? json({ session: designUsage(getSession(owner, id)) }) : missing();
    }
    const owner = await author();
    return json({ sessions: owner ? listSessions(owner, sharedDemo()).map(session => designUsage(session)) : [] });
  } catch (error) {
    return failure(error);
  }
}

async function respond(command: DesignCommand) {
  const turn = usageTurn();
  try {
    const result = await turn.run(() => applyCommand(command));
    if ("run" in result && result.run && result.project) {
      // Only the first confirmation owns the asynchronous build. Replay cannot replace a binding.
      turn.link("project:" + result.project.id, "run:" + result.run.id);
    }
    return json({ ...result, session: designUsage(result.session, command.action === "confirm" ? undefined : turn) });
  } catch (error) {
    const result = failure(error);
    const usage = turn.totals();
    if (!usage) return result;
    return json({ ...await result.json(), usage }, result.status);
  }
}

export async function writeSession(request: Request, action: DesignCommand["action"], id?: string) {
  if (!allowedWrite(request)) return missing();
  try {
    const payload = await readChatBody(request, 32768);
    if (payload instanceof Response) return payload;
    const { attachments, ...body } = payload;
    if (attachments && action === "cancel") return json({ error: "取消操作不接受附件" }, 400);
    if (action === "create") {
      const data = create.safeParse(body);
      if (!data.success) return json({ error: "请输入 1 到 4000 字的需求并提供请求编号" }, 400);
      const owner = await author(true);
      return attached(attachments, () => respond({ action, owner, ...data.data }));
    }
    if (!id) return missing();
    const owner = sharedDemo() ? getSessionOwner(id) : await author();
    if (!owner) return missing();
    const data = (action === "messages" ? message : edit).safeParse(body);
    if (!data.success) return json({ error: "请检查消息内容、需求修订号和请求编号" }, 400);
    const { expectedRevision, requestId } = data.data;
    const text = "message" in data.data && typeof data.data.message === "string" ? data.data.message : undefined;
    return attached(attachments, () => respond({ owner, sessionId: id, action, expectedRevision, requestId, prompt: text }));
  } catch (error) {
    return failure(error);
  }
}
