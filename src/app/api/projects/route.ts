import { author, allowedWrite, missing } from "@/lib/session";
import { NextRequest } from "next/server";
import * as store from "@/lib/store";
import { startRun } from "@/lib/orchestrator";
import { capabilityLimit } from "@/lib/dialogue";
import { llmEnabled } from "@/lib/llm";
import type { Project } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const owner = await author();
  const projects = store.listProjects(owner);
  return Response.json({ projects, balance: store.getBalance(owner) });
}

export async function POST(req: NextRequest) {
  if (!allowedWrite(req)) return missing();
  const body = await req.json().catch(() => ({}));
  const prompt = String(body?.prompt || "").trim();

  if (prompt.length < 2) {
    return Response.json({ error: "请描述你想做的应用（至少 2 个字）" }, { status: 400 });
  }

  if (prompt.length > 4000) return Response.json({ error: "需求过长" }, { status: 400 });
  const unsupported = capabilityLimit(prompt);
  if (unsupported) return Response.json({ error: unsupported }, { status: 422 });
  const owner = await author(true);
  const limit = store.reserveRequest(owner, llmEnabled());
  if (limit) return Response.json({ error: limit }, { status: 429 });
  const slug = store.uid("").slice(0, 16);
  const project: Project = {
    id: store.uid("p_"),
    slug,
    name: prompt.slice(0, 24),
    prompt,
    status: "draft",
    spec: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  store.createProject(owner, project);
  const run = await startRun(project, prompt, "create");

  return Response.json({ project, run });
}
