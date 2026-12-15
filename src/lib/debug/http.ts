import { z } from "zod";
import { accessProjectScope, missing } from "../session";
import { llmEnabled, llmModel } from "../llm";
import { capabilityLimit, decide } from "../dialogue";
import { answerQuestion } from "../chat/answer";
import { clean } from "../context/policy";
import { offlineHint } from "../web/intent";
import * as core from "../store";
import type { Project, Exchange } from "../types";
import { classifyIssue } from "./intent";
import { iterationIntent, type Intent } from "../agent-intent";
import { projectEvidence } from "./evidence";
import type { DebugJob } from "./types";
import { cancelJob, DebugError, enqueue, getJob, previousIssues, replay } from "./store";
import { abortDebug, runDebug } from "./service";
import { validPlan } from "./plan";

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const command = z.object({ requestId: key, prompt: z.string().trim().min(1).max(4000), baseVersionId: key,
  mode: z.enum(["reproduce", "repair"]), issueId: key.optional() }).strict();
const response = (data: object, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
function visibleJob(job: DebugJob | null) {
  if (!job) return null;
  return { ...job, attempts: job.attempts.map(({ diff: _diff, ...attempt }) => attempt) };
}
function failure(error: unknown) {
  if (error instanceof Error && "status" in error && (error.status === 503 || error.status === 429))
    return response({ error: error.message }, error.status);
  if (error instanceof DebugError) return response({ error: error.message }, error.status);
  if (error instanceof core.StaleReview || error instanceof core.ProtectionError)
    return response({ error: error.message }, 409);
  return response({ error: "调试服务暂不可用，请刷新后再试。" }, 503);
}

function clarify(project: Project, prompt: string, text: string, intent?: Intent) {
  const exchange: Exchange = { id: core.uid("msg_"), ts: Date.now(), kind: "clarify", prompt: clean(prompt), text,
    ...(intent && { model: llmModel("TASK"), questions: [{ id: "choice", question: text, options: [...new Set(intent.options)] }],
      basedOnRun: core.listRuns(project.id).at(-1)?.id ?? null, basedOnProposal: core.pendingReview(project.id)?.id ?? null }),
    baseVersionId: project.draftVersionId, memoryEligible: false };
  core.saveExchange(project.id, exchange);
  return response({ exchange });
}

// 先重放同一请求，只有新的自然语言请求才调用意图模型。
export async function dispatch(project: Project, owner: string, input: unknown, auto = false): Promise<Response | Intent | null> {
  const parsed = command.safeParse(input);
  if (!parsed.success) throw new DebugError(400, "请提供有效的故障描述、草稿版本、调试模式和请求号。");
  const cmd = parsed.data;
  const scope = { owner, pid: project.id };
  const previous = replay(scope, cmd);
  if (previous) return response({ debugJob: visibleJob(previous) });
  if (!project.spec || project.draftVersionId !== cmd.baseVersionId)
    throw new DebugError(409, "草稿已变化，请刷新后重新排查。");
  const history = previousIssues(scope, project);
  const last = cmd.issueId ? history.find(job => job.issueId === cmd.issueId) : history[0];
  if (cmd.issueId && !last) throw new DebugError(409, "该问题不在当前草稿的有效版本链上。");
  const hasModel = llmEnabled();
  const pendingId = core.pendingReview(project.id)?.id;
  const latest = core.listExchanges(project.id).at(-1)?.id;
  const repeat = cmd.mode === "reproduce" && last?.baseVersionId === cmd.baseVersionId && last.prompt === cmd.prompt &&
    last.plan && validPlan(last.plan);
  if (hasModel && !repeat && !llmEnabled("TASK")) throw new DebugError(503, "意图模型配置不完整，请检查配置后重试。");
  const route = hasModel && !repeat
    ? await iterationIntent(owner, project, cmd.prompt, cmd.issueId ? last : history) : undefined;
  if (route && (core.ownedProject(owner, project.id)?.draftVersionId !== cmd.baseVersionId ||
      core.pendingReview(project.id)?.id !== pendingId || core.listExchanges(project.id).at(-1)?.id !== latest))
    throw new DebugError(409, "分析期间草稿或讨论发生了变化，请刷新后重试。");
  if (route?.route === "clarify") return clarify(project, cmd.prompt,
    route.question || "请告诉我优先处理哪个部分。", route);
  if (auto && route && route.route !== "repair") return route;
  if (cmd.mode === "repair" && route && route.route !== "repair" && route.route !== "change") {
    const decision = decide(project, cmd.prompt, null, "question");
    if ("exchange" in decision) return response({ exchange: decision.exchange });
    return answerQuestion(project, cmd.prompt, owner);
  }
  const follow = route?.followup && (cmd.issueId ? last : history[(route.issueNumber ?? 1) - 1]);
  // 历史上下文单独传递，保留本轮完整描述。旧模型关闭模式只用于只读复现及拒绝修改。
  const intent = route || repeat ? { kind: "issue", prompt: cmd.prompt,
    issueId: follow ? follow.issueId : undefined, message: undefined } : classifyIssue(cmd.prompt, last);
  if (auto && intent.kind === "change") return null;
  if (auto && intent.kind === "question") {
    const decision = decide(project, cmd.prompt);
    if ("exchange" in decision) return response({ exchange: decision.exchange });
    if (project.spec.web) return answerQuestion(project, cmd.prompt, owner);
    return clarify(project, cmd.prompt, "请说明出错的模块和触发操作。本次只分析，不修改草稿。");
  }
  if (intent.kind === "clarify" || (cmd.mode === "repair" && intent.kind === "question")) {
    const message = intent.message || "请明确需要修复的操作和预期结果，或选择只复现。";
    if (auto) return clarify(project, cmd.prompt, message);
    throw new DebugError(422, message);
  }
  if (process.env.ATOMS_DISABLE_DEBUG === "1") throw new DebugError(503, "调试功能暂时关闭，未生成修改方案。");
  if (cmd.mode === "repair" && process.env.ATOMS_DEBUG_REPRODUCE_ONLY === "1")
    throw new DebugError(409, "当前只允许复现，请选择只复现。");
  if (core.pendingReview(project.id)) throw new DebugError(409, "请先确认或取消待处理方案，再排查已保存的草稿。");
  const unsupported = capabilityLimit(cmd.prompt);
  if (unsupported) throw new DebugError(422, unsupported);
  const prompt = clean(intent.prompt);
  const related = follow || ((intent.issueId || cmd.issueId) ? last : history.find(j => j.prompt === prompt));
  if (hasModel && cmd.mode === "repair" && !llmEnabled("REPAIR"))
    throw new DebugError(503, "开发模型配置不完整，本次未生成候选。");
  if (!llmEnabled() && !(cmd.mode === "reproduce" &&
      ((related?.plan && related.baseVersionId === cmd.baseVersionId && validPlan(related.plan)) ||
        projectEvidence(project, owner, cmd.baseVersionId).some(e => e.code !== "build.passed"))))
    throw new DebugError(503, offlineHint);
  const { job, ticket } = enqueue(scope, cmd, prompt, related?.issueId, route ? 1 : 0, route?.task ?? (repeat ? last?.task : undefined));
  if (ticket) void runDebug(ticket, structuredClone(job), cmd.mode, related).catch(() => { /* 租约回收中断的执行。 */ });
  return response({ debugJob: visibleJob(job) });
}

export async function detectDebug(project: Project, owner: string, raw: Record<string, unknown>, prompt: string) {
  try {
    const input = { requestId: raw.requestId ?? core.uid("intent_"), baseVersionId: raw.baseVersionId ?? project.draftVersionId,
      prompt, mode: "repair", issueId: raw.issueId };
    return await dispatch(project, owner, input, true);
  } catch (error) { return failure(error); }
}

type Context = { params: Promise<{ id: string; jobId?: string }> };
export async function debugRoute(req: Request, ctx: Context, action: "list" | "start" | "get" | "cancel") {
  try {
    const { id, jobId } = await ctx.params;
    const access = await accessProjectScope(id, action === "start" || action === "cancel" ? req : undefined);
    if (!access) return missing();
    const { project, owner } = access;
    const scope = { pid: id, owner };
    if (action === "start") {
      const result = await dispatch(project, owner, await req.json().catch(() => null));
      if (!(result instanceof Response)) throw new DebugError(422, "请重新描述调试目标。");
      return result;
    }
    if (action === "list") return response({ debugJob: visibleJob(getJob(scope)) });
    if (!jobId || !key.safeParse(jobId).success) return missing();
    const job = action === "cancel" ? cancelJob(scope, jobId) : getJob(scope, jobId);
    if (job?.status === "cancelled") abortDebug(job.id);
    return job ? response({ debugJob: visibleJob(job) }) : missing();
  } catch (error) { return failure(error); }
}
