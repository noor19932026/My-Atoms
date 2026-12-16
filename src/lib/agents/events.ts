import type { DatabaseSync } from "node:sqlite";
import { allowsTransition, event, protocol, snapshot } from "./contracts";
import type { AgentEvent, Snapshot, TaskState } from "./contracts";
import type { ReadOnlyContext } from "./runtime";

type Change = Parameters<ReadOnlyContext["emit"]>[0];

// 试点未开放候选、确认或发布。超出范围的事件不会成为已完成的快照。
const states: Partial<Record<AgentEvent["kind"], TaskState>> = {
  understood: "investigating", evidence_ready: "understanding",
  completed: "delivered", waiting_for_user: "waiting", cancelled: "cancelled",
  blocked: "blocked", failed: "failed",
};

export function appendEvent(sql: DatabaseSync, current: Snapshot, change: Change, expired = false): Snapshot {
  const { task } = current;
  const state = expired ? "superseded" : states[change.kind];
  if (!state || current.terminal || !allowsTransition(task.state, state)) throw Error("无效的只读状态变更");
  const { result, ...visible } = change;
  const item = event.parse({
    ...visible, protocol, requestId: current.requestId, taskId: task.taskId,
    seq: current.lastSeq + 1, at: Date.now(), revision: task.revision,
  });
  const terminal = item.kind === "understood" || item.kind === "evidence_ready" ? null : item.kind;
  const next = snapshot.parse({
    protocol, requestId: current.requestId, task: { ...task, state }, lastSeq: item.seq,
    terminal, summary: item.summary, ...(item.resultRef && { resultRef: item.resultRef }),
    ...(item.code && { code: item.code }), ...(result && { result }),
    actions: !terminal ? ["cancel"] : state === "superseded" ? [] :
      state === "failed" || state === "blocked" ? ["retry"] : ["reply"],
  });
  sql.prepare("INSERT INTO agent_events(task_id,seq,body) VALUES(?,?,?)")
    .run(task.taskId, item.seq, JSON.stringify(item));
  const saved = sql.prepare(`UPDATE agent_requests SET snapshot=?,lease=CASE WHEN ? THEN NULL ELSE lease END
    WHERE task_id=? AND lease IS NOT NULL`).run(JSON.stringify(next), Number(!!terminal), task.taskId);
  if (!saved.changes) throw Error("任务已停止");
  return next;
}

// 快照和事件都从同一事务读取。发现断档时由客户端回读快照，不能自动重发原始请求。
export function streamResponse(signal: AbortSignal, cursor: number,
  read: (after: number) => { events: AgentEvent[]; lastSeq: number; finished: boolean }) {
  const encoder = new TextEncoder();
  let closed = false;
  let page = read(cursor);
  const body = new ReadableStream({
    async start(controller) {
      let nextPing = Date.now() + 10_000;
      try {
        while (!closed && !signal.aborted) {
          for (const item of page.events) {
            if (item.seq !== cursor + 1) return;
            controller.enqueue(encoder.encode(`id: ${item.seq}\ndata: ${JSON.stringify(item)}\n\n`));
            cursor = item.seq;
          }
          if (page.finished || cursor !== page.lastSeq) return;
          if (Date.now() >= nextPing) {
            controller.enqueue(encoder.encode(": ping\n\n"));
            nextPing = Date.now() + 10_000;
          }
          await new Promise(resolve => setTimeout(resolve, 250));
          if (!closed && !signal.aborted) page = read(cursor);
        }
      } catch {
        // 失去权限或读取中断时关闭 SSE，不把内部错误和数据库内容写进流。
      } finally {
        if (!closed) controller.close();
      }
    },
    cancel() { closed = true; },
  });
  return new Response(body, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "private, no-store, no-transform",
    "X-Accel-Buffering": "no",
  } });
}
