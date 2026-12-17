import { messageKey, recordMessage } from "@/lib/chat/journal";
import { allowedWrite, author, missing } from "@/lib/session";
import { answerSelected, claimTurn, problem, readRecord, replyToTurn, workspaceHeader, type Header } from "@/lib/agents/workspace";
import { resolveVisualInput, visualChangePrompt } from "@/lib/agents/visual";
import { generate, understand, revisedInstruction } from "@/lib/agents/collaboration";
import { rebuildRequest } from "@/lib/agents/rebuild";
import { creationIntent } from "@/lib/agent-intent";
import { answerQuestion } from "@/lib/chat/answer";
import { capabilityReply } from "@/lib/chat/capabilities";
import { chatText, hasChatFiles, llmEnabled } from "@/lib/llm";
import { attached, readChatBody } from "@/lib/chat/attachments";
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

async function discussEdit(project: Project, owner: string, prompt: string, linkDiscussion: (id: string) => void,
  last?: Run, replyTo?: string, readOnly = false) {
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
    const result = await discussChange(current ?? spec, prompt, notes, parent, projectContext(project, prompt), readOnly);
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
    const review = await propose(project, result.instruction, owner, preparation, guard);
    // Only a saved proposal creates a separate discussion reply. Both views refer to one turn.
    if (review.proposal) linkDiscussion(note.id);
    return Response.json(review);
  } finally {
    store.finishWebPreparation(preparation);
  }
}

function failure(error: unknown) {
  if (error instanceof WebFailure || error instanceof DataPlanFailure)
    return Response.json({ error: error.message }, { status: 422 });
  if (error instanceof store.ProtectionError) return ruleResponse(error);
  if (error instanceof Error && "status" in error && typeof error.status === "number" &&
      [400, 404, 409, 422, 429, 503].includes(error.status))
    return Response.json({ error: error.message }, { status: error.status });
  return Response.json({ error: "项目忙或草稿已变化，请刷新后再试" }, { status: 409 });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!allowedWrite(req)) return missing();
  const { id } = await ctx.params;
  try {
    const actor = await author();
    const head = workspaceHeader(id, actor);
    const body = await readChatBody(req);
    if (body instanceof Response) return body;
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt || prompt.length > 4000 || "images" in body || "image" in body || "captureId" in body ||
        (body.debug !== undefined && typeof body.debug !== "boolean") ||
        (body.discuss !== undefined && typeof body.discuss !== "boolean") ||
        (body.replyTo !== undefined && (typeof body.replyTo !== "string" || !body.replyTo.trim() ||
          body.replyTo.length > 128 || body.discuss))) return problem(400, "请核对问题、草稿和回复参数。");
    let target: Header;
    try {
      target = body.view ? workspaceHeader(id, actor, body.view) : head;
      if (body.baseVersionId && body.baseVersionId !== target.base) return problem(409, "草稿已变化。");
      if (body.replyTo && body.replyTo !== target.note) return problem(409, "追问已过期。");
    } catch (error) {
      // An invalid view cannot take ownership of a request key which may be submitted with a fresh view.
      const rejected = store.digest(JSON.stringify([messageKey(body.requestId),prompt,body.view,body.baseVersionId,body.replyTo]));
      return recordMessage(id, head.base, "rejected_" + rejected, prompt, async () => failure(error));
    }
    if (!llmEnabled("TASK")) {
      const key = "offline_" + store.digest(JSON.stringify([messageKey(body.requestId), body]));
      return recordMessage(id, head.base, key, prompt, async () => Response.json({error:offlineHint},{status:503}));
    }
    return await attached(body.attachments, async () => {
      const finish = claimTurn(head, body);
      if (finish instanceof Response) return finish;
      const result = await recordMessage(id, head.base, messageKey(body.requestId), prompt, async link => {
        try {
          const { attachments, ...command } = body;
          return await processTurn(target, command, prompt, link);
        } catch (error) { return failure(error); }
      });
      return finish ? await finish(result) : result;
    });
  } catch (error) { return failure(error); }
}

async function processTurn(head: Header, body: Record<string, unknown>, raw: string, linkDiscussion: (id: string) => void) {
  const started = Date.now();
  const { pid: id, owner, view, base } = head;
  const replyTo = body.replyTo as string | undefined;
  if (!base) {
    if (body.visualContext) return problem(409, "没有可用的草稿选区。");
    const project = store.ownedProject(owner, id);
    if (!project || project.draftVersionId) throw new store.StaleReview();
    const last = store.listRuns(id).at(-1);
    if (last && !last.finishedAt) return problem(409, "请等待当前任务完成。");
    const creating = await creationIntent(owner, raw, last?.prompt ?? project.prompt);
    if (creating.discuss && !creating.retry)
      return problem(422, "尚未生成首版。请补充完整的创建要求，或在首页选择需求讨论。未启动开发。");
    const prompt = creating.retry ? last?.prompt ?? project.prompt : raw;
    const approved = creating.retry && prompt === project.prompt ? getFrozenPrompt(owner, id) : undefined;
    if (!llmEnabled("DEVELOPMENT")) return problem(503, offlineHint);
    const run = await startRun(project, prompt, "create", { parentRunId: last?.id, requester: owner,
      buildPrompt: approved?.prompt, approvedKind: approved?.kind ?? creating.kind, approvedBrief: approved?.brief });
    return Response.json({ run });
  }
  const visual = resolveVisualInput({ pid: id, owner }, raw, body.visualContext);
  const { prompt } = visual;
  if (visual.selection && view?.kind !== "draft") return problem(409, "当前选区与引用版本不符。");
  const requestId = typeof body.requestId === "string" && body.requestId ? body.requestId : store.uid("turn_");
  if (body.partialRef !== undefined) {
    if (body.parent || body.visualContext || body.replyTo || body.discuss || !llmEnabled("DEVELOPMENT"))
      return problem(409, "暂时无法重建所选目标。");
    const task = rebuildRequest(head, body.partialRef, raw);
    const project = store.ownedProject(owner, id);
    if (!project?.spec || project.draftVersionId !== base) throw new store.StaleReview();
    return generate(head, project, requestId, raw, task, 1);
  }
  const turn = await understand(head, body, visual, requestId);
  try {
    return await execute();
  } finally {
    turn.settle("resume");
  }
  async function execute(): Promise<Response> {
    const { intent, active, settle } = turn;
    const now = workspaceHeader(id, owner, view);
    if (head.base !== now.base || head.pending !== now.pending || head.run !== now.run || head.note !== now.note)
      throw new store.StaleReview();
    const { route, lookup } = intent;
    if (route === "question" && hasChatFiles() && !replyTo && !visual.selection &&
        view?.kind !== "history" && (!lookup || ["general", "none"].includes(lookup))) {
      const limit = store.reserveRequest(owner, true);
      if (limit) return problem(429, limit);
      const answer = await chatText({ stage: "QUESTION", user: prompt,
        system: "仅根据本轮所附图文资料回答用户。区分可见证据和推测，按图片顺序编号，不声称查看了未提供的项目或执行了修改。不要输出链接、HTML 或敏感数据。" });
      return replyToTurn(head, prompt, answer, started, "answer", undefined, false);
    }
    if (route === "question" && lookup === "general") {
      if (!intent.answer || replyTo || visual.selection)
        return replyToTurn(head, prompt, "你想了解一般原理，还是核对当前项目的实际实现？", started, "clarify",
          ["介绍一般原理", "核对当前实现"], false);
      return replyToTurn(head, prompt, "通用说明 · " + intent.answer, started, "answer", undefined, false);
    }
    if (active && route === "withdraw") {
      settle("cancel");
      return replyToTurn(head, prompt, "已撤回本次在途修改，原草稿保持不变。", started);
    }
    if (active && route === "question" && (!lookup || lookup === "none" || lookup === "activity"))
      return replyToTurn(head, prompt, "当前目标是“" + active.prompt.slice(0, 400) + "”。" + active.summary + " 草稿未被替换。", started);
    if (view?.kind === "history") {
      if (route !== "question" && route !== "versions")
        return replyToTurn(head, prompt, "历史版本只供查证。请移除引用后再修改当前草稿。", started, "unsupported");
      return answerSelected(head, prompt, started);
    }
    if (!replyTo && route === "clarify")
      return replyToTurn(head, prompt, intent.question || "你希望先核实哪一项？", started, "clarify", intent.options ?? []);
    if (route === "withdraw") return replyToTurn(head, prompt,
      head.pending ? "有待确认的方案，请点击对应方案的取消按钮。草稿未改变。" : "本轮不执行修改，已有草稿保持不变。", started);
    const record = lookup === "task.result" || lookup === "build.location" || lookup === "version.summary" ? lookup : undefined;
    if (route === "versions" || (route === "question" && record))
      return readRecord(head, prompt, record ?? "version.summary", started);
    const project = store.ownedProject(owner, id);
    if (!project?.spec || project.draftVersionId !== base) throw new store.StaleReview();
    if (route === "capability") return replyToTurn(head, prompt,
      capabilityReply(prompt, project.spec.web?.kind ?? "data")?.text ?? "可以讨论需求、查询应用功能、修改和验证草稿。发布与恢复需要你在工作台操作。", started);
    const read = route === "question" || route === "discuss";
    if (route === "question" && !replyTo) {
      if (view?.kind === "candidate" || !project.spec.web) return answerSelected(head, prompt, started);
      return answerQuestion(project, prompt, owner, intent);
    }
    const last = store.listRuns(id).at(-1);
    if (last && !last.finishedAt) return problem(409, "请等待当前任务完成。");
    if (route === "protect") {
      const protection = proposeRules(project, prompt);
      if (protection) return Response.json({ protection });
      return problem(422, "请明确需要保护的模块、字段和约束。");
    }
    if (body.discuss || replyTo || route === "discuss")
      return discussEdit(project, owner, prompt, linkDiscussion, last, replyTo, read);
    const instruction = active ? revisedInstruction(intent, active.prompt, prompt) : visualChangePrompt(visual);
    if (route === "repair") {
      const result = await detectDebug(project, owner, body, instruction, intent);
      if (result instanceof Response) return result;
      return problem(503, "未能启动排查。");
    }
    if (route !== "change") return problem(422, "没有可执行的修改目标。");
    if (store.pendingReview(id)?.debugJobId) return problem(409, "请先确认或取消待确认的修复方案。");
    if (!llmEnabled("DEVELOPMENT")) return problem(503, offlineHint);
    if (instruction.length > 4000) return problem(422, "有效要求超过 4000 字，请简化补充内容。");
    settle("supersede");
    return generate(head, project, requestId, instruction, intent.task, active ? active.revision + 1 : 1);
  }
}
