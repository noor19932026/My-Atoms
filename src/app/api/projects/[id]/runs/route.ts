import { accessProject, author } from "@/lib/session";
import { decide } from "@/lib/dialogue";
import { llmEnabled } from "@/lib/llm";
import { NextRequest } from "next/server";
import * as store from "@/lib/store";
import { propose, startRun } from "@/lib/orchestrator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 已有草稿只返回回复或待确认方案。无草稿时允许重试首次生成。 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await accessProject(id, req);
  if (!project) return Response.json({ error: "项目不存在" }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const prompt = String(body?.prompt || "").trim();
  if (prompt.length < 1 || prompt.length > 4000) return Response.json({ error: "请输入修改需求" }, { status: 400 });

  try {
    const runs = await store.listRuns(id);
    const last = runs[runs.length - 1];
    if (last && !last.finishedAt && Date.now() - last.heartbeatAt < 120_000) {
      return Response.json({ error: "请等待当前任务完成" }, { status: 409 });
    }
    if (last && !last.finishedAt) store.expireRun(last.id);
    const decision = decide(project, prompt);
    if ("exchange" in decision) return Response.json({ exchange: decision.exchange });
    const limit = store.reserveRequest(await author(), llmEnabled());
    if (limit) return Response.json({ error: limit }, { status: 429 });
    if (project.spec) return Response.json(await propose(project, decision.prompt));
    const run = await startRun(project, decision.prompt, "create", last?.id);
    return Response.json({ run });
  } catch {
    return Response.json({ error: "项目忙或草稿已变化，请刷新后再试" }, { status: 409 });
  }
}
