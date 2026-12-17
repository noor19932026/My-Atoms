import { projectTurn } from "@/lib/usage";
import { attached, readChatBody } from "@/lib/chat/attachments";
import { author, allowedWrite, missing, sharedDemo } from "@/lib/session";
import { NextRequest } from "next/server";
import * as store from "@/lib/store";
import { createInitial } from "@/lib/design/handoff";
import { beginCreation, DesignError, finishCreation, releaseCreation } from "@/lib/design/store";
import { creationIntent } from "@/lib/agent-intent";
import { llmEnabled } from "@/lib/llm";
import { offlineHint } from "@/lib/web/intent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const owner = await author();
  const projects = store.listProjects(owner, sharedDemo());
  return Response.json({ projects, balance: store.getBalance(owner) });
}

export function POST(req: NextRequest) {
  return projectTurn(undefined, () => createProject(req));
}

async function createProject(req: NextRequest) {
  if (!allowedWrite(req)) return missing();
  const body = await readChatBody(req);
  if (body instanceof Response) return body;
  return attached(body.attachments, () => createFromBody(body));
}

async function createFromBody(body: Record<string, unknown>) {
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  const requestId = body?.requestId;
  if (requestId !== undefined && (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId)))
    return Response.json({ error: "无效的创建请求编号。" }, { status: 400 });

  if (prompt.length < 2) {
    return Response.json({ error: "请描述你想做的应用（至少 2 个字）" }, { status: 400 });
  }

  if (prompt.length > 4000) return Response.json({ error: "本次输入超过 4000 字，请拆成多次补充。未提交任何内容。" }, { status: 400 });
  const owner = await author(true);
  const discussion = () => Response.json({ clarification: { question: "请进入需求讨论，确认方案后再开发。", options: [] } });
  try {
    const start = requestId ? beginCreation(owner, requestId, prompt) : undefined;
    if (start && "replay" in start) return Response.json(start.replay);
    if (start && "discussion" in start) return discussion();
    const claim = start?.claim;
    let attempted = false;
    try {
      if (!llmEnabled() || !llmEnabled("TASK")) return Response.json({ error: offlineHint }, { status: 503 });
      attempted = true;
      const intent = await creationIntent(owner, prompt);
      if (intent.discuss) {
        if (claim) finishCreation(claim);
        return discussion();
      }
      return Response.json(await createInitial(owner, prompt, undefined, intent.kind,
        claim ? (sql, project, run) => finishCreation(claim, { sql, pid: project.id, run: run.id }) : undefined));
    } finally {
      if (claim) releaseCreation(claim, attempted);
    }
  } catch (error) {
    if (error instanceof DesignError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof Error && "status" in error && (error.status === 422 || error.status === 429 || error.status === 503))
      return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "未能创建项目和生成任务，请稍后重试" }, { status: 503 });
  }
}
