import { author, allowedWrite, missing, sharedDemo } from "@/lib/session";
import { NextRequest } from "next/server";
import * as store from "@/lib/store";
import { createInitial } from "@/lib/design/handoff";
import { creationIntent } from "@/lib/agent-intent";
import { capabilityLimit } from "@/lib/dialogue";
import { llmEnabled } from "@/lib/llm";
import { offlineHint } from "@/lib/web/intent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const owner = await author();
  const projects = store.listProjects(owner, sharedDemo());
  return Response.json({ projects, balance: store.getBalance(owner) });
}

export async function POST(req: NextRequest) {
  if (!allowedWrite(req)) return missing();
  const body = await req.json().catch(() => ({}));
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";

  if (prompt.length < 2) {
    return Response.json({ error: "请描述你想做的应用（至少 2 个字）" }, { status: 400 });
  }

  if (prompt.length > 4000) return Response.json({ error: "本次输入超过 4000 字，请拆成多次补充。未提交任何内容。" }, { status: 400 });
  if (!llmEnabled()) {
    const unsupported = capabilityLimit(prompt);
    return Response.json({ error: unsupported ?? offlineHint }, { status: unsupported ? 422 : 503 });
  }
  const owner = await author(true);
  try {
    const intent = await creationIntent(owner, prompt);
    if (intent.discuss) return Response.json({ clarification: { question: "请进入需求讨论，确认方案后再开发。", options: [] } });
    return Response.json(await createInitial(owner, prompt, undefined, intent.kind));
  } catch (error) {
    if (error instanceof Error && "status" in error && (error.status === 422 || error.status === 429 || error.status === 503))
      return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "未能创建项目和生成任务，请稍后重试" }, { status: 503 });
  }
}
