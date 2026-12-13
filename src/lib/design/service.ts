import { llmEnabled } from "../llm";
import { offlineHint } from "../web/intent";
import { reserveRequest } from "../store";
import { discuss } from "./agent";
import { handoff } from "./handoff";
import { beginTurn, bindProject, cancelDiscussion, DesignError, getSession, releaseTurn, saveTurn,
  type DesignCommand, type Turn } from "./store";
import type { DesignSession } from "./types";

function response(session: DesignSession, action: DesignCommand["action"]) {
  if (action === "confirm") {
    if (!session.project || !session.runId) throw new DesignError(409, "开发任务尚未创建，请刷新后重试");
    return { session, project: session.project, run: { id: session.runId } };
  }
  return { session };
}

async function confirm(turn: Turn) {
  if (!turn.previous || !turn.buildPrompt) throw new DesignError(409, "请先确认完整的需求方案");
  await handoff(turn.owner, turn.previous, turn.buildPrompt, (sql, project, run) => {
    bindProject(sql, turn, project, run);
  });
  return getSession(turn.owner, turn.sessionId);
}

export async function applyCommand(command: DesignCommand) {
  let start = beginTurn(command);
  // 同一确认的并发请求等待首次短事务完成。讨论调用只能由租约持有者执行。
  if ("busy" in start && command.action === "confirm") {
    for (let i = 0; i < 20 && "busy" in start; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      start = beginTurn(command);
    }
  }
  if ("busy" in start) throw new DesignError(409, "请求正在处理，请稍后刷新");
  if ("replay" in start) return response(start.replay, command.action);
  const { turn } = start;
  try {
    if (turn.action === "cancel") return response(cancelDiscussion(turn), turn.action);
    if (turn.action === "confirm") return response(await confirm(turn), turn.action);
    const model = llmEnabled();
    if (!model) throw new DesignError(503, offlineHint);
    const beforeCall = () => {
      const limit = reserveRequest(turn.owner, true);
      if (limit) throw new DesignError(429, limit);
    };
    const plan = turn.action === "plan";
    const result = await discuss({ prompt: plan ? "请根据已讨论的内容整理开发方案" : turn.prompt!,
      previous: turn.previous, history: turn.history, plan, model, beforeCall });
    return response(saveTurn(turn, result), turn.action);
  } catch (error) {
    releaseTurn(turn);
    throw error;
  }
}
