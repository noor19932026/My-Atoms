import { accessProjectScope } from "@/lib/session";
import { decide } from "@/lib/dialogue";
import { creationIntent } from "@/lib/agent-intent";
import { answerDebugDiagnosis, answerQuestion } from "@/lib/chat/answer";
import { capabilityReply } from "@/lib/chat/capabilities";
import { llmEnabled } from "@/lib/llm";
import { discussChange } from "@/lib/design/iteration";
import { projectContext } from "@/lib/context/project";
import type { Exchange, Project, Run } from "@/lib/types";
import { NextRequest } from "next/server";
import * as store from "@/lib/store";
import { propose, startRun } from "@/lib/orchestrator";
import { proposeRules, ruleResponse } from "@/lib/protection";
import { WebFailure } from "@/lib/web/model";
import { offlineHint } from "@/lib/web/intent";
import { DataPlanFailure } from "@/lib/revise";
import { getFrozenPrompt } from "@/lib/design/store";
import { detectDebug } from "@/lib/debug/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function discussEdit(project: Project, owner: string, prompt: string, last?: Run, replyTo?: string) {
  const { id, draftVersionId, spec } = project;
  if (!draftVersionId || !spec) return Response.json({ error: "请在生成首版后讨论修改。" }, { status: 409 });
  const notes = store.listExchanges(id);
  const parent = replyTo ? store.currentClarification(project, notes.at(-1), last) : undefined;
  if (replyTo && parent?.id !== replyTo) {
    return Response.json({ error: "追问已过期，请刷新后核对最新问题。" }, { status: 409 });
  }
  if (!llmEnabled("ITERATION")) return Response.json({ error: offlineHint }, { status: 503 });
  const pending = store.pendingReview(id);
  const guard: store.DiscussionGuard = { baseVersionId: draftVersionId, lastExchangeId: notes.at(-1)?.id,
    lastRunId: last?.id, pendingId: pending?.id };
  const preparation = store.beginWebPreparation(id, draftVersionId);
  if (!preparation) throw new store.StaleReview();
  try {
    store.checkDiscussion(id, preparation, guard);
    const start = Date.now();
    const limit = store.reserveRequest(owner, true, preparation);
    if (limit) return Response.json({ error: limit }, { status: 429 });
    const current = pending?.source === "llm" ? store.proposalEntry(id, pending.id)?.candidate.spec : undefined;
    const result = await discussChange(current ?? spec, prompt, notes, parent, projectContext(project, prompt));
    const note: Exchange = { id: store.uid("msg_"), ts: Date.now(), durationMs: Date.now() - start,
      prompt, text: result.reply, kind: result.questions ? "clarify" : "answer",
      questions: result.questions, model: result.model, replyTo, baseVersionId: draftVersionId,
      basedOnProposal: pending?.id ?? null, basedOnRun: last?.id ?? null };
    if (!result.instruction) {
      store.saveDiscussion(id, note, preparation, guard);
      return Response.json({ exchange: note });
    }
    if (pending?.debugJobId) return Response.json({ error: "请先确认或取消待确认的修复方案，再提出修改。" }, { status: 409 });
    if (!llmEnabled("DEVELOPMENT")) return Response.json({ error: offlineHint }, { status: 503 });
    // 只有代码及变更审查成功后才与方案一同保存回答。失败可重试原问题。
    guard.answer = note;
    store.checkDiscussion(id, preparation, guard);
    const nextLimit = store.reserveRequest(owner, true, preparation);
    if (nextLimit) return Response.json({ error: nextLimit }, { status: 429 });
    return Response.json(await propose(project, result.instruction, owner, preparation, guard));
  } finally {
    store.finishWebPreparation(preparation);
  }
}

/** 已有草稿只返回回复或待确认方案。无草稿时允许重试首次生成。 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const scope = await accessProjectScope(id, req);
  if (!scope) return Response.json({ error: "项目不存在" }, { status: 404 });
  const { project, owner } = scope;

  const body = await req.json().catch(() => ({}));
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt || prompt.length > 4000) return Response.json({ error: "请输入 1 到 4000 字的需求，超长内容可分次补充。" }, { status: 400 });
  const { discuss, replyTo } = body;
  if ((body.debug !== undefined && typeof body.debug !== "boolean") ||
      (discuss !== undefined && typeof discuss !== "boolean") ||
      (replyTo !== undefined && (typeof replyTo !== "string" || !replyTo.trim() || replyTo.length > 128 || discuss))) {
    return Response.json({ error: "请核对讨论和回复参数。" }, { status: 400 });
  }

  try {
    const runs = await store.listRuns(id);
    const last = runs[runs.length - 1];
    if (last && !last.finishedAt && Date.now() - last.heartbeatAt < 120_000) {
      return Response.json({ error: "请等待当前任务完成" }, { status: 409 });
    }
    if (last && !last.finishedAt) store.expireRun(last.id);
    if (discuss || replyTo) return await discussEdit(project, owner, prompt, last, replyTo);
    const pending = store.pendingReview(id);
    // 与取消按钮等价的独立控制命令不会启动新任务。带补充要求的文本仍由模型处理。
    const control = /^(取消|算了|不改了|不用了)$/.test(prompt);
    const creating = !project.spec && llmEnabled() ? await creationIntent(owner, prompt, last?.prompt ?? project.prompt) : undefined;
    if (creating?.discuss && !creating.retry)
      return Response.json({ error: "尚未生成首版。请补充完整的创建要求，或在首页选择需求讨论。未启动开发。" }, { status: 422 });
    const routed = project.spec && !control && (body.debug || llmEnabled())
      ? await detectDebug(project, owner, body, prompt) : null;
    if (routed instanceof Response) return routed;
    const route = routed?.route;
    if (route === "discuss") return await discussEdit(project, owner, prompt, last, replyTo);
    const capability = !route || route === "capability" || route === "question"
      ? capabilityReply(prompt, project.spec ? project.spec.web?.kind ?? "data" : undefined) : null;
    if (project.spec && !capability && (!route || route === "question")) {
      const diagnosis = answerDebugDiagnosis(project, prompt, owner);
      if (diagnosis) return diagnosis;
    }
    const protection = (!route || route === "protect") && !capability && proposeRules(project, prompt);
    if (protection) return Response.json({ protection });
    if (route === "protect") return Response.json({ error: "请明确需要保护的模块、字段和约束。" }, { status: 422 });
    const decision = decide(project, prompt, capability, route === "capability" ? "question"
      : route === "change" || route === "question" || route === "versions" ? route : undefined, creating?.retry);
    if ("exchange" in decision) return Response.json({ exchange: decision.exchange });
    if ("question" in decision) return await answerQuestion(project, prompt, owner);
    if (pending?.debugJobId)
      return Response.json({ error: "请先确认或取消待确认的修复方案，再提出修改。" }, { status: 409 });
    if (!llmEnabled() || !llmEnabled("DEVELOPMENT")) return Response.json({ error: offlineHint }, { status: 503 });
    const approved = !project.spec && decision.retry && decision.prompt === project.prompt
      ? getFrozenPrompt(owner, id) : undefined;
    const preparation = project.spec ? store.beginWebPreparation(id, project.draftVersionId!) : undefined;
    if (preparation === null) return Response.json({ error: "正在准备修改或草稿已变化，请稍后刷新查看。" }, { status: 409 });
    try {
      const limit = store.reserveRequest(owner, true, preparation);
      if (limit) return Response.json({ error: limit }, { status: 429 });
      if (project.spec) return Response.json(await propose(project, decision.prompt, owner, preparation, undefined, routed?.task));
      const run = await startRun(project, decision.prompt, "create", { parentRunId: last?.id, requester: owner,
        buildPrompt: approved?.prompt, approvedKind: approved?.kind ?? creating?.kind });
      return Response.json({ run });
    } finally {
      if (preparation) store.finishWebPreparation(preparation);
    }
  } catch (error) {
    if (error instanceof WebFailure || error instanceof DataPlanFailure)
      return Response.json({ error: error.message }, { status: 422 });
    if (error instanceof store.ProtectionError) return ruleResponse(error);
    if (error instanceof Error && "status" in error && (error.status === 429 || error.status === 503))
      return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "项目忙或草稿已变化，请刷新后再试" }, { status: 409 });
  }
}
