import type { DatabaseSync } from "node:sqlite";
import { capabilityLimit } from "../dialogue";
import { llmEnabled } from "../llm";
import { startRun } from "../orchestrator";
import { uid } from "../store";
import type { Project, Run } from "../types";
import type { WebKind } from "../web/types";
import { needsService, offlineHint, serviceHint } from "../web/intent";
import type { DesignSession } from "./types";
import { briefContent, capabilityProblem } from "./consistency";

function reject(message: string): never {
  throw Object.assign(new Error(message), { status: 422 });
}

// Direct and approved requests use the same capability boundary and atomic admission.
export async function createInitial(
  owner: string, buildPrompt: string,
  approved?: { session: DesignSession; bind: (sql: DatabaseSync, project: Project, run: Run) => void },
  directKind?: WebKind | "data",
  bindDirect?: (sql: DatabaseSync, project: Project, run: Run) => void,
): Promise<{ project: Project; run: Run }> {
  if (typeof buildPrompt !== "string" || buildPrompt.trim().length < 2 || buildPrompt.length > 4000)
    reject("需求需要包含 2 到 4000 个字符，请精简后再试。");
  const unsupported = capabilityLimit(buildPrompt);
  if (unsupported) reject(unsupported);
  if (!llmEnabled()) throw Object.assign(new Error(offlineHint), { status: 503 });
  const brief = approved?.session.brief;
  const kind = brief?.kind ?? directKind;
  if (!kind) reject("请先完成应用类型分析或确认需求方案。");
  const issue = capabilityProblem(kind, brief ? briefContent(brief) : buildPrompt);
  if (issue) reject(issue);
  if (kind === "site" && /预约|报名|预订/.test(buildPrompt) && needsService(buildPrompt)) reject(serviceHint);
  const now = Date.now();
  const prompt = brief ? ["按已确认方案开发「" + brief.title + "」", brief.goal, ...brief.features].join("\n") : buildPrompt;
  const project: Project = {
    id: uid("p_"), slug: uid("").slice(0, 16), name: brief?.title || prompt.slice(0, 24),
    prompt, status: "draft", spec: null, createdAt: now, updatedAt: now,
  };
  const run = await startRun(project, prompt, "create", { owner, bind: approved?.bind ?? bindDirect, buildPrompt,
    approvedKind: kind, approvedBrief: brief });
  return { project, run };
}

export async function handoff(
  owner: string, session: DesignSession, buildPrompt: string,
  bind: (sql: DatabaseSync, project: Project, run: Run) => void,
): Promise<{ project: Project; run: Run }> {
  if (session.source !== "llm" || session.needsRevision || session.status !== "pending_confirmation" || session.questions.length || session.brief.openQuestions.length ||
      !session.brief.title || !session.brief.features.length || !session.brief.acceptanceCriteria.length) {
    reject("方案尚未确定，请先完成讨论并整理方案。");
  }
  return createInitial(owner, buildPrompt, { session, bind });
}
