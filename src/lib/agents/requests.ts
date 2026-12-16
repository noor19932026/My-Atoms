import type { DatabaseSync } from "node:sqlite";
import { appPath } from "../app-path";
import { shortText } from "./sources";
import { agentTransaction, digest, readTransaction, sharedDemo, uid } from "../store";
import { cancel, decisionRecord, event, metric, protocol, receipt, snapshot, submit } from "./contracts";
import type { DecisionInput, RequestError, Snapshot } from "./contracts";
import { appendEvent } from "./events";
import type { ReadOnlyContext } from "./runtime";

const leaseMs = 15_000;
const lifetimeMs = 120_000;
const workers = new Map<string, AbortController>();
type Ticket = { actor: string; id: string; lease: string };
type Engine = (ctx: ReadOnlyContext) => Promise<void>;

export class AgentRequestError extends Error {
  code: RequestError["code"];
  constructor(code: RequestError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const invalid = () => new AgentRequestError("invalid_request", "请在当前草稿中提交有效的文字问题。");
const missing = () => new AgentRequestError("not_found", "资源不存在。");
const stale = () => new AgentRequestError("stale", "任务或草稿已经变化，请刷新后再试。");
const conflict = () => new AgentRequestError("key_conflict", "这个请求号已经用于其他操作。");

// 共享工作区按现有会话访问项目，执行工具时始终传入项目的真实 owner。
// 只查当前版本号，不能为鉴权而加载项目 spec、源码或历史报告。
const draft = "CASE WHEN json_valid(p.body) AND json_extract(p.body,'$.id')=p.id THEN json_extract(p.body,'$.draftVersionId') END";
function lookup(sql: DatabaseSync, actor: string, id: string) {
  const row = sql.prepare(`SELECT r.task_id,r.pid,r.owner,r.base_version,r.lease,r.snapshot,r.expires,r.deadline,
    ${draft} AS current FROM agent_requests r JOIN projects p ON p.id=r.pid AND p.owner=r.owner
    WHERE r.actor=? AND r.id=? AND (r.owner=? OR ?=1)`).get(actor, id, actor, Number(sharedDemo()));
  if (!actor || !row) throw missing();
  const view = snapshot.parse(JSON.parse(String(row.snapshot)));
  if (view.requestId !== id || view.task.taskId !== row.task_id || view.task.baseVersionId !== row.base_version)
    throw missing();
  const changed = row.current !== row.base_version;
  if (changed) view.actions = [];
  return { view, changed, lease: row.lease, expires: Number(row.expires), deadline: Number(row.deadline),
    scope: { owner: String(row.owner), pid: String(row.pid) }, baseVersionId: String(row.base_version) };
}

type Entry = ReturnType<typeof lookup>;
const expired = (entry: Entry) => !entry.view.terminal &&
  (entry.changed || Date.now() >= Math.min(entry.deadline, entry.expires));

// 仅回收失效租约。即使外部调用结果未知，重启或重放请求也不能重新执行。
function recover(sql: DatabaseSync, entry: Entry) {
  if (!expired(entry)) return entry.view;
  if (entry.changed) return appendEvent(sql, entry.view, {
    kind: "cancelled", summary: "草稿已变化，已停止本次查证。请在当前版本重新提问。",
  }, true);
  const timeout = Date.now() >= entry.deadline;
  return appendEvent(sql, entry.view, {
    kind: "failed", code: timeout ? "timeout" : "interrupted",
    summary: timeout ? "查证超时，问题已保留。" : "查证中断，问题已保留，未自动重发。",
  });
}

function knownTask(sql: DatabaseSync, pid: string, owner: string, base: string, ref: string) {
  return !!sql.prepare(`SELECT 1 FROM runs WHERE pid=? AND id=?
    UNION ALL SELECT 1 FROM debug_jobs WHERE pid=? AND owner=? AND id=?
    UNION ALL SELECT 1 FROM proposals WHERE pid=? AND id=?
    UNION ALL SELECT 1 FROM agent_preparation_results WHERE pid=? AND owner=? AND base_version=? AND id=? LIMIT 1`)
    .get(pid, ref, pid, owner, ref, pid, ref, pid, owner, base, ref);
}

export function acceptRequest(actor: string, input: unknown) {
  const parsed = submit.safeParse(input);
  if (!parsed.success || parsed.data.view?.kind !== "draft" || parsed.data.replyTo ||
      parsed.data.selection || parsed.data.attachments) throw invalid();
  const request = parsed.data;
  const { conversationRef: pid, requestId: id, relatedTask } = request;
  const base = request.view!.ref;
  const body = JSON.stringify(request);
  const signature = digest(body);
  return agentTransaction((sql, admit) => {
    const project = sql.prepare(`SELECT p.owner,${draft} AS current FROM projects p
      WHERE p.id=? AND (p.owner=? OR ?=1)`).get(pid, actor, Number(sharedDemo()));
    if (!actor || !project) throw missing();
    const owner = String(project.owner);
    const progressPath = appPath("/api/agent/requests/" + id);
    const prior = sql.prepare("SELECT signature,received FROM agent_requests WHERE actor=? AND id=?").get(actor, id);
    if (prior) {
      if (prior.signature !== signature) throw conflict();
      const state = recover(sql, lookup(sql, actor, id));
      return { receipt: receipt.parse({ protocol, requestId: id, receivedAt: prior.received,
        lastSeq: state.lastSeq, progressPath }), ticket: null };
    }
    if (project.current !== base || !sql.prepare("SELECT 1 FROM versions WHERE pid=? AND id=?").get(pid, base))
      throw stale();
    if (relatedTask && !knownTask(sql, pid, owner, base, relatedTask)) throw missing();
    const limit = admit(owner);
    if (limit) throw new AgentRequestError("rate_limited", limit);
    const last = sql.prepare(`SELECT json_extract(snapshot,'$.task.lastMessageSeq') AS n FROM agent_requests
      WHERE actor=? AND pid=? AND owner=? ORDER BY rowid DESC LIMIT 1`).get(actor, pid, owner);
    const taskId = uid("agt_");
    const lease = uid("lease_");
    const now = Date.now();
    const first = event.parse({ protocol, requestId: id, taskId, revision: 1, seq: 1, at: now,
      kind: "received", summary: "已收到问题，准备查证。" });
    const initial = snapshot.parse({ protocol, requestId: id, lastSeq: 1, terminal: null, summary: first.summary,
      actions: ["cancel"], task: { taskId, revision: 1, lastMessageSeq: Number(last?.n ?? 0) + 1,
        state: "received", baseVersionId: base } });
    sql.prepare(`INSERT INTO agent_requests(actor,id,task_id,pid,owner,base_version,signature,received,
      body,snapshot,lease,expires,deadline) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(actor, id, taskId, pid, owner, base, signature, now, body, JSON.stringify(initial),
        lease, now + leaseMs, now + lifetimeMs);
    sql.prepare("INSERT INTO agent_events(task_id,seq,body) VALUES(?,?,?)").run(taskId, 1, JSON.stringify(first));
    return { receipt: receipt.parse({ protocol, requestId: id, receivedAt: now, lastSeq: 1, progressPath }),
      ticket: { actor, id, lease } };
  });
}

export function requestSnapshot(actor: string, id: string) {
  return agentTransaction(sql => recover(sql, lookup(sql, actor, id)));
}

export function requestEvents(actor: string, id: string, after: number) {
  if (!Number.isSafeInteger(after) || after < 0) throw invalid();
  function page(sql: DatabaseSync, view: Snapshot) {
    if (after > view.lastSeq) throw stale();
    const rows = sql.prepare("SELECT body FROM agent_events WHERE task_id=? AND seq>? ORDER BY seq")
      .all(view.task.taskId, after);
    const events = rows.map(row => event.parse(JSON.parse(String(row.body))));
    if (events.length !== view.lastSeq - after || events.some((item, i) =>
      item.requestId !== id || item.taskId !== view.task.taskId || item.seq !== after + i + 1)) throw stale();
    return { events, lastSeq: view.lastSeq, finished: !!view.terminal };
  }
  const current = readTransaction(sql => {
    const entry = lookup(sql, actor, id);
    return expired(entry) ? null : page(sql, entry.view);
  });
  return current ?? agentTransaction(sql => page(sql, recover(sql, lookup(sql, actor, id))));
}

export function cancelRequest(actor: string, id: string, input: unknown) {
  const parsed = cancel.safeParse(input);
  if (!parsed.success) throw invalid();
  const { requestId, expectedRevision } = parsed.data;
  const latest = agentTransaction(sql => {
    const view = recover(sql, lookup(sql, actor, id));
    const prior = sql.prepare("SELECT task_id,revision FROM agent_cancellations WHERE actor=? AND id=?")
      .get(actor, requestId);
    if (prior) {
      if (prior.task_id !== view.task.taskId || prior.revision !== expectedRevision) throw conflict();
      return view;
    }
    if (!view.terminal && expectedRevision !== view.task.revision) throw stale();
    sql.prepare("INSERT INTO agent_cancellations(actor,id,task_id,revision) VALUES(?,?,?,?)")
      .run(actor, requestId, view.task.taskId, expectedRevision);
    return view.terminal ? view : appendEvent(sql, view, { kind: "cancelled", summary: "已停止接收本次查证结果。" });
  });
  // 先撤销写入资格，再通知当前进程。其他进程通过续租检查停止。
  workers.get(latest.task.taskId)?.abort();
  return latest;
}

function recentQuestions(sql: DatabaseSync, actor: string, entry: Entry) {
  // 请求按受理顺序取历史，不能因稍后的独立插问先完成而倒灌到本轮。
  const rows = sql.prepare(`SELECT task_id,substr(json_extract(body,'$.text'),1,1200) AS question,
    substr(json_extract(snapshot,'$.result.text'),1,1200) AS answer,
    CASE WHEN json_extract(snapshot,'$.terminal')='completed' AND json_array_length(snapshot,'$.result.evidence')>0
      THEN json_extract(snapshot,'$.resultRef') END AS target FROM agent_requests
    WHERE actor=? AND pid=? AND owner=? AND base_version=? AND lease IS NULL
    AND json_extract(snapshot,'$.task.lastMessageSeq')<?
    AND json_extract(snapshot,'$.terminal') IN ('completed','waiting_for_user')
    ORDER BY received DESC,rowid DESC LIMIT 3`)
    .all(actor, entry.scope.pid, entry.scope.owner, entry.baseVersionId, entry.view.task.lastMessageSeq);
  const recent: DecisionInput["recent"] = [];
  const priorRefs: Record<string, string> = {};
  for (const row of rows.reverse()) {
    const question = shortText(row.question);
    const answer = shortText(row.answer);
    if (!question || !answer) continue;
    const ref = "a_" + row.task_id;
    recent.push(
      { ref: "q_" + row.task_id, role: "user", text: question },
      { ref, role: "assistant", text: answer },
    );
    if (typeof row.target === "string" && row.target !== entry.baseVersionId &&
        knownTask(sql, entry.scope.pid, entry.scope.owner, entry.baseVersionId, row.target)) priorRefs[ref] = row.target;
  }
  return { recent, priorRefs };
}

function record(sql: DatabaseSync, view: Snapshot, value: Parameters<ReadOnlyContext["record"]>[0]) {
  if (value.requestId !== view.requestId) throw stale();
  const insert = sql.prepare("INSERT INTO agent_records(task_id,kind,id,body,ts) VALUES(?,?,?,?,?)");
  if ("decision" in value) {
    const { taskId, revision, decisionId, modelCallId, decision } = decisionRecord.parse(value);
    if (taskId !== view.task.taskId || revision !== view.task.revision) throw stale();
    // 只保存关联标识和分类，不复制模型原文、用户问题或工具参数。
    const next = decision.next;
    const meta = { revision, modelCallId, intent: decision.intent, relation: decision.relation.kind,
      action: next.action, capability: "capability" in next ? next.capability : undefined };
    insert.run(taskId, "decision", decisionId, JSON.stringify(meta), Date.now());
  } else {
    const span = metric.parse(value);
    insert.run(view.task.taskId, "metric", span.spanId, JSON.stringify(span), Date.now());
  }
}

function whileActive<T>(ticket: Ticket, change: (sql: DatabaseSync, entry: Entry) => T) {
  return agentTransaction(sql => {
    const entry = lookup(sql, ticket.actor, ticket.id);
    if (entry.lease !== ticket.lease || recover(sql, entry).terminal) return null;
    return change(sql, entry);
  });
}

export async function executeRequest(ticket: Ticket, run: Engine) {
  const work = whileActive(ticket, (sql, entry) => {
    const { view, scope, baseVersionId, deadline } = entry;
    if (view.task.state !== "received") return null;
    const row = sql.prepare("SELECT body FROM agent_requests WHERE task_id=?").get(view.task.taskId);
    const request = submit.parse(JSON.parse(String(row?.body)));
    view.task.state = "understanding";
    sql.prepare("UPDATE agent_requests SET snapshot=? WHERE task_id=?")
      .run(JSON.stringify(view), view.task.taskId);
    return { request, scope, baseVersionId, deadlineAt: deadline, ...recentQuestions(sql, ticket.actor, entry),
      taskId: view.task.taskId, revision: view.task.revision };
  });
  if (!work) return;
  const controller = new AbortController();
  workers.set(work.taskId, controller);
  const guard = (change: (sql: DatabaseSync, entry: Entry) => void) => {
    if (whileActive(ticket, change) === null) {
      controller.abort();
      throw stale();
    }
  };
  const pulse = setInterval(() => {
    try {
      guard((sql, entry) => {
        const expires = Math.min(entry.deadline, Date.now() + leaseMs);
        sql.prepare("UPDATE agent_requests SET expires=? WHERE task_id=?").run(expires, work.taskId);
      });
    } catch { controller.abort(); }
  }, 2_000);
  try {
    await run({ ...work, signal: controller.signal,
      emit: change => guard((sql, entry) => appendEvent(sql, entry.view, change)),
      record: value => guard((sql, entry) => record(sql, entry.view, value)),
    });
  } catch {
    // 无效事件、服务异常或已撤销的写入资格都不应把底层异常返回给用户。
  } finally {
    clearInterval(pulse);
    workers.delete(work.taskId);
    whileActive(ticket, (sql, entry) => appendEvent(sql, entry.view, {
      kind: "failed", code: "internal", summary: "本次查证未能完成，问题已保留。",
    }));
  }
}
