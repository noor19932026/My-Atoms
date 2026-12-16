import { z } from "zod";
import { clean } from "../context/policy";
import { beginWebPreparation, finishWebPreparation, reserveRequest } from "../store";
import { iterationIntent, type Intent } from "../agent-intent";
import { propose } from "../orchestrator";
import { withProposalSignal } from "../llm";
import type { Project } from "../types";
import type { DebugJob } from "../debug/types";
import type { VisualInput } from "./visual";
import { beginActivity, commitWhenReady, finishActivity, pauseActivity, resolveActivity, signalForActivity } from "./activity";
import { saveProgress } from "./rebuild";
import { problem, type Header } from "./workspace";

const parent = z.object({ requestId: z.string().regex(/^[\w-]{1,100}$/), revision: z.number().int().positive().safe() }).strict();

export async function understand(head: Header, body: Record<string, unknown>, visual: VisualInput, requestId: string) {
  const prior = parent.optional().safeParse(body.parent);
  if (!prior.success || (prior.data && (prior.data.requestId === requestId || body.partialRef ||
      body.visualContext || body.discuss || body.replyTo || head.view?.kind === "history")))
    return problem(400, "关联任务或操作无效。");
  const active = prior.data && pauseActivity(head, prior.data.requestId, prior.data.revision, requestId);
  let closed = !active;
  function settle(action: "cancel" | "resume" | "supersede") {
    if (closed) return;
    resolveActivity(head, requestId, action);
    closed = true;
  }
  try {
    const intent = await iterationIntent(head.owner, { id: head.pid }, visual.prompt, undefined, {
      header: head, visual, mode: body.replyTo ? "reply" : body.discuss ? "discuss" : "auto",
      active: active && clean(active.prompt).slice(0, 1800),
    });
    if (active && !(intent.relation === "ask" && ["question","versions","capability"].includes(intent.route)) &&
        !(intent.relation === "withdraw" && intent.route === "withdraw") &&
        !(intent.relation === "clarify" && intent.route === "clarify") &&
        !(intent.relation && ["append","replace","correct"].includes(intent.relation) &&
          intent.route === "change" && intent.updated)) {
      return problem(422, "暂时无法确认这条消息与在途任务的关系，原任务继续。请说明要补充还是替换。");
    }
    return { intent, active, settle };
  } catch (error) {
    settle("resume");
    throw error;
  }
}

export function revisedInstruction(intent: Intent, previous: string, message: string) {
  if (intent.relation === "replace") return message;
  if (intent.relation === "append") return previous + "\n用户补充要求：" + message;
  return intent.updated + "\n以本轮纠正为准：" + message;
}

export async function generate(head: Header, project: Project, requestId: string, prompt: string,
  task: DebugJob["task"], revision: number) {
  const prep = beginWebPreparation(head.pid, head.base!);
  if (!prep) return problem(409, "正在处理其他任务或草稿已变化，未生成新方案。");
  let started = false;
  let saved = false;
  try {
    beginActivity(head, requestId, head.base!, prompt, revision, prep);
    started = true;
    const signal = signalForActivity(head, requestId);
    const limit = reserveRequest(head.owner, true, prep);
    if (limit) return problem(429, limit);
    const result = await withProposalSignal(signal, () => propose(project, prompt, head.owner, prep, undefined, task));
    saved = true;
    return Response.json(result);
  } catch (error) {
    if (started && signalForActivity(head, requestId).aborted)
      return Response.json({ code: "superseded", error: "原任务已停止接收结果。" }, { status: 409 });
    const partial = started && await commitWhenReady(prep, () => saveProgress(head, requestId, error, prep));
    if (partial) return Response.json({ partial, error: "部分目标未通过。原草稿不变，请核对已验证的范围。" }, { status: 422 });
    throw error;
  } finally {
    try { if (started) finishActivity(head, requestId, saved); }
    finally { finishWebPreparation(prep); }
  }
}
