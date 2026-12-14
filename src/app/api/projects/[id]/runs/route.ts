import { accessProject, author } from "@/lib/session";
import { capabilityLimit, decide } from "@/lib/dialogue";
import { answerDebugDiagnosis, answerQuestion } from "@/lib/chat/answer";
import { capabilityReply } from "@/lib/chat/capabilities";
import { llmEnabled, llmModel } from "@/lib/llm";
import { discussChange } from "@/lib/design/iteration";
import { projectContext } from "@/lib/context/project";
import { shouldPlan } from "@/lib/design/intent";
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

async function discussEdit(project: Project, prompt: string, last?: Run, replyTo?: string) {
  const { id, draftVersionId, spec } = project;
  if (!draftVersionId || !spec) return Response.json({ error: "请在生成首版后讨论修改。" }, { status: 409 });
  const notes = store.listExchanges(id);
  const parent = replyTo ? store.currentClarification(project, notes.at(-1), last) : undefined;
  if (replyTo && parent?.id !== replyTo) {
    return Response.json({ error: "追问已过期，请刷新后核对最新问题。" }, { status: 409 });
  }
  if (!llmEnabled()) return Response.json({ error: offlineHint }, { status: 503 });
  const unsupported = capabilityLimit(prompt);
  if (unsupported) return Response.json({ error: unsupported }, { status: 422 });
  const pending = store.pendingReview(id);
  const guard: store.DiscussionGuard = { baseVersionId: draftVersionId, lastExchangeId: notes.at(-1)?.id,
    lastRunId: last?.id, pendingId: pending?.id };
  const owner = await author();
  const preparation = store.beginWebPreparation(id, draftVersionId);
  if (!preparation) throw new store.StaleReview();
  try {
    store.checkDiscussion(id, preparation, guard);
    const start = Date.now();
    const limit = store.reserveRequest(owner, true, preparation);
    if (limit) return Response.json({ error: limit }, { status: 429 });
    // 旧数据项目的单选若直接命中模块，保留原需求，省去一次多余的模型分析。
    const selected = !spec.web && parent?.choices?.find(c => c === prompt && spec.collections.some(g => g.label === c));
    let instruction: string;
    if (selected && parent) {
      instruction = "给「" + selected + "」" + parent.prompt;
    } else {
      const current = pending?.source === "llm" ? store.proposalEntry(id, pending.id)?.candidate.spec : undefined;
      const result = await discussChange(current ?? spec, prompt, notes, parent, projectContext(project, prompt));
      const note: Exchange = { id: store.uid("msg_"), ts: Date.now(), durationMs: Date.now() - start,
        prompt, text: result.reply, kind: result.questions ? "clarify" : "answer",
        questions: result.questions, model: llmModel(), replyTo, baseVersionId: draftVersionId,
        basedOnProposal: pending?.id ?? null, basedOnRun: last?.id ?? null };
      if (result.questions) {
        store.saveDiscussion(id, note, preparation, guard);
        return Response.json({ exchange: note });
      }
      // 只有代码及变更审查成功后才与方案一同保存回答。失败可重试原问题。
      instruction = result.instruction;
      guard.answer = note;
      store.checkDiscussion(id, preparation, guard);
      const nextLimit = store.reserveRequest(owner, true, preparation);
      if (nextLimit) return Response.json({ error: nextLimit }, { status: 429 });
    }
    return Response.json(await propose(project, instruction, owner, preparation, guard));
  } finally {
    store.finishWebPreparation(preparation);
  }
}

/** 已有草稿只返回回复或待确认方案。无草稿时允许重试首次生成。 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await accessProject(id, req);
  if (!project) return Response.json({ error: "项目不存在" }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  if (prompt.length < 1 || prompt.length > 4000) return Response.json({ error: "请输入修改需求" }, { status: 400 });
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
    if (discuss || replyTo) return await discussEdit(project, prompt, last, replyTo);
    const capability = capabilityReply(prompt, project.spec ? project.spec.web?.kind ?? "data" : undefined);
    if (project.spec && !capability) {
      const diagnosis = answerDebugDiagnosis(project, prompt, await author());
      if (diagnosis) return diagnosis;
    }
    if (body.debug && project.spec && !capability) {
      const result = await detectDebug(project, body, prompt);
      if (result) return result;
    }
    if (!capability && project.spec && discuss !== false && shouldPlan(prompt)) {
      return await discussEdit(project, prompt, last, replyTo);
    }
    const protection = !capability && proposeRules(project, prompt);
    if (protection) return Response.json({ protection });
    const decision = decide(project, prompt, capability);
    if ("exchange" in decision) return Response.json({ exchange: decision.exchange });
    if ("question" in decision) return await answerQuestion(project, prompt, await author());
    if (store.pendingReview(id)?.debugJobId)
      return Response.json({ error: "请先确认或取消已复测的修复方案。" }, { status: 409 });
    if (!llmEnabled()) return Response.json({ error: offlineHint }, { status: 503 });
    const owner = await author();
    const approved = !project.spec && decision.retry && decision.prompt === project.prompt
      ? getFrozenPrompt(owner, id) : undefined;
    const preparation = project.spec ? store.beginWebPreparation(id, project.draftVersionId!) : undefined;
    if (preparation === null) return Response.json({ error: "正在准备修改或草稿已变化，请稍后刷新查看。" }, { status: 409 });
    try {
      const limit = store.reserveRequest(owner, true, preparation);
      if (limit) return Response.json({ error: limit }, { status: 429 });
      if (project.spec) return Response.json(await propose(project, decision.prompt, owner, preparation));
      const run = await startRun(project, decision.prompt, "create", { parentRunId: last?.id, requester: owner,
        buildPrompt: approved?.prompt, approvedKind: approved?.kind });
      return Response.json({ run });
    } finally {
      if (preparation) store.finishWebPreparation(preparation);
    }
  } catch (error) {
    if (error instanceof WebFailure || error instanceof DataPlanFailure)
      return Response.json({ error: error.message }, { status: 422 });
    if (error instanceof store.ProtectionError) return ruleResponse(error);
    return Response.json({ error: "项目忙或草稿已变化，请刷新后再试" }, { status: 409 });
  }
}
