import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { DesignFocus, DesignMessage, DesignPlan, DesignResult, DesignSession } from "./types";
import type { DiscussionTurn } from "./consistency";

export class DesignError extends Error {
  readonly status: number;
  readonly code?: "in_progress";
  constructor(status: number, message: string, code?: "in_progress") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const conflict = () => new DesignError(409, "讨论已更新，请刷新后再试");
const missing = () => new DesignError(404, "讨论不存在");
const leaseMs = 120_000;
let connection: DatabaseSync | undefined;

function db() {
  if (connection) return connection;
  const root = process.env.ATOMS_DATA_DIR || path.join(process.cwd(), ".data");
  mkdirSync(root, { recursive: true });
  const sql = new DatabaseSync(path.join(root, "platform.sqlite"));
  try {
    sql.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS design_sessions (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL,
        created INTEGER NOT NULL, updated INTEGER NOT NULL,
        pid TEXT UNIQUE, slug TEXT, run TEXT UNIQUE, approved_revision INTEGER
      );
      CREATE INDEX IF NOT EXISTS design_by_owner ON design_sessions(owner,updated DESC);
      CREATE TABLE IF NOT EXISTS design_messages (
        id TEXT PRIMARY KEY, sid TEXT NOT NULL REFERENCES design_sessions(id),
        revision INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS design_by_session ON design_messages(sid);
      CREATE TABLE IF NOT EXISTS requirement_versions (
        sid TEXT NOT NULL REFERENCES design_sessions(id), revision INTEGER NOT NULL,
        body TEXT NOT NULL, build_prompt TEXT NOT NULL, created INTEGER NOT NULL,
        PRIMARY KEY(sid,revision)
      );
      CREATE TABLE IF NOT EXISTS design_requests (
        owner TEXT NOT NULL, request TEXT NOT NULL, sid TEXT NOT NULL,
        signature TEXT NOT NULL, lease TEXT, expires INTEGER,
        PRIMARY KEY(owner,request)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS design_active ON design_requests(sid) WHERE lease IS NOT NULL;
      CREATE TABLE IF NOT EXISTS design_pending_edits (
        sid TEXT PRIMARY KEY REFERENCES design_sessions(id), message TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS design_creations (
        owner TEXT NOT NULL, request TEXT NOT NULL, signature TEXT NOT NULL,
        lease TEXT, expires INTEGER, pid TEXT, run TEXT, discussion INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(owner,request)
      );
    `);
  } catch (error) {
    sql.close();
    throw error;
  }
  connection = sql;
  return sql;
}

// 仅在保存或领取本轮处理权时持有写锁。模型请求和编译都在事务之外。
function write<T>(action: (sql: DatabaseSync) => T): T {
  const sql = db();
  sql.exec("BEGIN IMMEDIATE");
  try {
    const result = action(sql);
    sql.exec("COMMIT");
    return result;
  } catch (error) {
    sql.exec("ROLLBACK");
    throw error;
  }
}

type DirectClaim = { owner: string; requestId: string; lease: string };
type DirectStart = { claim: DirectClaim } | { discussion: true } |
  { replay: { project: { id: string; slug: string }; run: { id: string } } };

// Home page transport retries use their own key space. An explicit new question gets a new key.
export function beginCreation(owner: string, requestId: string, prompt: string): DirectStart {
  const signature = createHash("sha256").update(prompt).digest("hex");
  return write(sql => {
    const row = sql.prepare("SELECT * FROM design_creations WHERE owner=? AND request=?").get(owner, requestId);
    if (row) {
      if (row.signature !== signature) throw new DesignError(409, "请求编号已用于另一条需求。");
      if (row.lease && Number(row.expires) > Date.now())
        throw new DesignError(409, "正在处理这条需求，请稍后重试。", "in_progress");
      if (row.lease) throw new DesignError(409, "创建请求已中断，没有重复启动开发。请重新提交。");
      if (row.discussion) return { discussion: true };
      const bound = sql.prepare(`SELECT p.id,p.slug,r.id AS run FROM projects p JOIN runs r ON r.pid=p.id
        WHERE p.id=? AND p.owner=? AND r.id=?`).get(String(row.pid), owner, String(row.run));
      if (!bound) throw missing();
      return { replay: { project: { id: String(bound.id), slug: String(bound.slug) }, run: { id: String(bound.run) } } };
    }
    const lease = randomUUID();
    sql.prepare("INSERT INTO design_creations(owner,request,signature,lease,expires) VALUES(?,?,?,?,?)")
      .run(owner, requestId, signature, lease, Date.now() + leaseMs);
    return { claim: { owner, requestId, lease } };
  });
}

export function finishCreation(claim: DirectClaim, initial?: { sql: DatabaseSync; pid: string; run: string }) {
  // Project and initial run are bound in the same transaction. A failed admission leaves neither.
  const updated = (initial?.sql ?? db()).prepare(`UPDATE design_creations SET lease=NULL,expires=NULL,
    pid=?,run=?,discussion=? WHERE owner=? AND request=? AND lease=? AND expires>?`)
    .run(initial?.pid ?? null, initial?.run ?? null, Number(!initial), claim.owner, claim.requestId, claim.lease, Date.now());
  if (!updated.changes) throw conflict();
}

export function releaseCreation(claim: DirectClaim, attempted: boolean) {
  // Keep an interrupted claim after the external call began. A lost response cannot authorize another call.
  const operation = attempted ? "UPDATE design_creations SET expires=0" : "DELETE FROM design_creations";
  db().prepare(operation + " WHERE owner=? AND request=? AND lease=?").run(claim.owner, claim.requestId, claim.lease);
}

const text = z.string().trim().max(4000);
const item = text.min(1);
const list = z.array(item).max(48);
const versionSchema = z.object({
  brief: z.object({
    kind: z.enum(["game", "site", "tool", "data", "general"]),
    title: text, goal: text, audience: text, features: list, design: text, constraints: list,
    assumptions: list, outOfScope: list, acceptanceCriteria: list, openQuestions: list,
  }),
  questions: z.array(z.object({
    id: item, question: item, options: list, recommended: text.optional(),
  })).max(3),
  source: z.enum(["rules", "llm"]),
  model: item.optional(),
});
const resultSchema = versionSchema.extend({
  reply: item, ready: z.boolean(), buildPrompt: text, resetContext: z.boolean().optional(),
});

// Rebuild answers from server-owned revisions. A reset is private metadata, never part of the public session.
function activeHistory(sql: DatabaseSync, session: Pick<DesignSession, "id" | "revision">, limit?: number): DiscussionTurn[] {
  const rows = sql.prepare(`SELECT v.body,m.text FROM requirement_versions v JOIN design_messages m
    ON m.sid=v.sid AND m.revision=v.revision AND m.role='user'
    WHERE v.sid=? AND v.revision<=? ORDER BY v.revision DESC`).iterate(session.id, session.revision);
  const history: DiscussionTurn[] = [];
  let size = 0;
  for (const row of rows) {
    const body = JSON.parse(String(row.body));
    const questionSet = versionSchema.parse(body).questions;
    if (history.length && !history[0].questions.length) history[0].questions = questionSet;
    if (limit && history.length >= limit) break;
    const message = String(row.text);
    if (!(body.plan ?? (message === "整理开发方案"))) {
      size += message.length;
      if (size > 24000) throw new DesignError(422, "本轮讨论过长，请汇总当前要求后重新发起讨论。");
      history.unshift({ message, questions: [] });
    }
    if (body.resetContext === true) break;
  }
  return history;
}
const sessionQuery = `SELECT s.id,s.revision,s.status,s.created,s.updated,s.pid,s.slug,s.run,s.approved_revision,
    v.body,v.build_prompt,e.message AS pending_message FROM design_sessions s JOIN requirement_versions v
    ON v.sid=s.id AND v.revision=s.revision LEFT JOIN design_pending_edits e ON e.sid=s.id`;
const ownedSessionQuery = sessionQuery + " WHERE s.owner=?";

type Row = Record<string, unknown>;
function decode(sql: DatabaseSync, row: Row): DesignSession {
  const id = String(row.id);
  const version = versionSchema.parse(JSON.parse(String(row.body)));
  const needsRevision = !row.pid && row.status !== "cancelled" && (!!row.pending_message || version.source !== "llm");
  const messages: DesignMessage[] = sql.prepare(
    "SELECT id,role,text,ts FROM design_messages WHERE sid=? AND revision<=? ORDER BY rowid",
  ).all(id, Number(row.revision)).map(m => ({ id: String(m.id), role: m.role === "user" ? "user" : "assistant",
    text: String(m.text), ts: Number(m.ts) }));
  return {
    id, status: needsRevision ? "clarifying" : row.status as DesignSession["status"], revision: Number(row.revision),
    createdAt: Number(row.created), updatedAt: Number(row.updated), ...version, messages,
    ...(needsRevision ? { needsRevision: true, questions: [],
      pendingMessage: row.pending_message ? String(row.pending_message) : undefined } : {}),
    ...(row.pid ? { project: { id: String(row.pid), slug: String(row.slug) }, runId: String(row.run) } : {}),
  };
}

function lookup(sql: DatabaseSync, owner: string, id: string) {
  const row = sql.prepare(ownedSessionQuery + " AND s.id=?").get(owner, id);
  if (!row) throw missing();
  return row;
}

export function getSession(owner: string, id: string) {
  const sql = db();
  return decode(sql, lookup(sql, owner, id));
}

export function getSessionOwner(id: string) {
  const row = db().prepare("SELECT owner FROM design_sessions WHERE id=?").get(id);
  return typeof row?.owner === "string" ? row.owner : null;
}

export function getFrozenPrompt(owner: string, projectId: string) {
  const row = db().prepare(ownedSessionQuery + " AND s.pid=? AND s.status='handed_off' AND s.revision=s.approved_revision")
    .get(owner, projectId);
  if (!row?.build_prompt) return;
  const version = versionSchema.parse(JSON.parse(String(row.body)));
  if (version.source === "llm") return { prompt: String(row.build_prompt), kind: version.brief.kind, brief: version.brief };
}

// 仅供已授权项目读取。关联当前作者、项目和首次任务，不导出 build_prompt 或切换目标前的消息。
export function approvedDiscussion(projectId: string) {
  const sql = db();
  const row = sql.prepare(`SELECT s.id,s.revision,v.body FROM design_sessions s
    JOIN projects p ON p.id=s.pid AND p.owner=s.owner AND p.slug=s.slug
    JOIN runs r ON r.pid=p.id AND r.id=s.run
    JOIN requirement_versions v ON v.sid=s.id AND v.revision=s.approved_revision
    WHERE s.pid=? AND s.status='handed_off' AND s.revision=s.approved_revision`).get(projectId);
  if (!row) return;
  try {
    const approved = versionSchema.parse(JSON.parse(String(row.body)));
    if (approved.source !== "llm" || approved.questions.length || approved.brief.openQuestions.length) return;
    const history = activeHistory(sql, { id: String(row.id), revision: Number(row.revision) });
    return { brief: approved.brief, history };
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError || error instanceof DesignError) return;
    throw error;
  }
}

export function listSessions(owner: string, shared = false) {
  const sql = db();
  const order = " ORDER BY s.updated DESC,s.rowid DESC";
  const rows = shared ? sql.prepare(sessionQuery + order).all() : sql.prepare(ownedSessionQuery + order + " LIMIT 50").all(owner);
  const sessions: DesignSession[] = [];
  for (const row of rows) {
    try {
      sessions.push(decode(sql, row));
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
    }
  }
  return sessions;
}

export type DesignCommand = {
  owner: string;
  requestId: string;
  action: "create" | "messages" | "plan" | "cancel" | "confirm";
  sessionId?: string;
  expectedRevision?: number;
  prompt?: string;
};

export type Turn = DesignCommand & {
  focus?: DesignFocus;
  sessionId: string;
  startedAt: number;
  lease: string;
  previous?: DesignSession;
  buildPrompt?: string;
};

type Start = { replay: DesignSession } | { busy: true } | { turn: Turn };

// Scope and message limits are applied in SQL, before decoding any requirement card.
function focus(sql: DatabaseSync, owner: string, id: string, revision: number): DesignFocus {
  const row = sql.prepare(`SELECT json_extract(v.body,'$.source') AS source,
    json_extract(v.body,'$.brief.kind') AS kind,substr(json_extract(v.body,'$.brief.title'),1,60) AS title,
    substr(json_extract(v.body,'$.brief.goal'),1,180) AS goal
    FROM design_sessions s JOIN requirement_versions v ON v.sid=s.id AND v.revision=s.revision
    WHERE s.id=? AND s.owner=? AND s.revision=?`).get(id, owner, revision);
  if (!row) throw conflict();
  const recent = sql.prepare(`SELECT m.role,substr(m.text,1,320) AS text FROM design_messages m
    WHERE m.sid=? AND m.revision BETWEEN ? AND ? AND m.revision >= COALESCE((
      SELECT MAX(revision) FROM requirement_versions WHERE sid=? AND revision BETWEEN ? AND ?
      AND json_extract(body,'$.resetContext')=1),0)
    ORDER BY m.rowid DESC LIMIT 6`).all(id, revision - 2, revision, id, revision - 2, revision)
    .reverse().map(m => ({ role: m.role === "user" ? "user" as const : "assistant" as const, text: String(m.text) }));
  if (row.source !== "llm") return { title: "", goal: "", recent, pending: [] };
  const pending = sql.prepare(`SELECT substr(json_extract(q.value,'$.question'),1,120) AS question
    FROM requirement_versions v,json_each(v.body,'$.questions') q WHERE v.sid=? AND v.revision=? LIMIT 3`)
    .all(id, revision).map(q => String(q.question));
  return { title: String(row.title), goal: String(row.goal), kind: versionSchema.shape.brief.shape.kind.parse(row.kind),
    recent, pending };
}

export function assertActiveTurn(turn: Turn) {
  if (!db().prepare(`SELECT 1 FROM design_requests WHERE owner=? AND request=? AND sid=? AND lease=? AND expires>?`)
    .get(turn.owner, turn.requestId, turn.sessionId, turn.lease, Date.now())) throw conflict();
}

// Only the explicit plan command or a model decision to continue may read the current card.
export function readDesignPlan(turn: Turn): DesignPlan {
  if (turn.action !== "messages" && turn.action !== "plan") throw conflict();
  assertActiveTurn(turn);
  const sql = db();
  const row = lookup(sql, turn.owner, turn.sessionId);
  if (row.revision !== turn.expectedRevision) throw conflict();
  const version = versionSchema.parse(JSON.parse(String(row.body)));
  const history = activeHistory(sql, { id: turn.sessionId, revision: Number(row.revision) }, 4);
  return version.source === "llm" ? { brief: version.brief, questions: version.questions, history } :
    { questions: [], history: history.map(({ message }) => ({ message, questions: [] })) };
}

export function beginTurn(command: DesignCommand): Start {
  const { owner, action, requestId, sessionId, expectedRevision, prompt } = command;
  if (!owner) throw missing();
  const signature = createHash("sha256").update(JSON.stringify([action, sessionId, expectedRevision, prompt])).digest("hex");
  return write(sql => {
    const now = Date.now();
    sql.prepare("DELETE FROM design_requests WHERE owner=? AND lease IS NOT NULL AND expires<=?").run(owner, now);
    const seen = sql.prepare("SELECT sid,signature,lease FROM design_requests WHERE owner=? AND request=?")
      .get(owner, requestId);
    if (seen) {
      if (seen.signature !== signature) throw new DesignError(409, "请求编号已被用于其他操作");
      if (seen.lease) return { busy: true };
      return { replay: decode(sql, lookup(sql, owner, String(seen.sid))) };
    }

    const id = sessionId ?? "plan_" + randomUUID();
    let previous: DesignSession | undefined;
    let context: DesignFocus | undefined;
    let buildPrompt: string | undefined;
    if (action !== "create") {
      const current = sql.prepare(`SELECT s.revision,s.status,s.approved_revision,e.message AS pending_message
        FROM design_sessions s LEFT JOIN design_pending_edits e ON e.sid=s.id WHERE s.id=? AND s.owner=?`).get(id, owner);
      if (!current) throw missing();
      // 双击可产生两个不同的请求号。确认过的修订始终重放原项目和首次任务。
      if (action === "confirm" && current.status === "handed_off" && current.approved_revision === expectedRevision)
        return { replay: decode(sql, lookup(sql, owner, id)) };
      if (current.revision !== expectedRevision || current.status === "handed_off" || current.status === "cancelled")
        throw conflict();
      if (action === "confirm") {
        const approved = lookup(sql, owner, id);
        previous = decode(sql, approved);
        if (previous.source !== "llm" || previous.needsRevision || previous.status !== "pending_confirmation" || previous.questions.length ||
          previous.brief.openQuestions.length || !approved.build_prompt)
          throw new DesignError(409, "请先补齐关键需求，生成可确认方案");
        buildPrompt = String(approved.build_prompt);
      }
      // 允许取消正在等待模型的讨论。迟到的结果因租约失效而不能覆盖取消状态。
      if (action === "cancel") sql.prepare("DELETE FROM design_requests WHERE sid=? AND lease IS NOT NULL").run(id);
      const pending = sql.prepare("SELECT signature FROM design_requests WHERE sid=? AND lease IS NOT NULL").get(id);
      if (pending) {
        if (action === "confirm" && pending.signature === signature) return { busy: true };
        throw new DesignError(409, "该讨论正在处理其他消息，请稍后刷新");
      }
      if (action === "plan" && current.pending_message) throw new DesignError(409, "请先重发尚未处理的最新需求");
      if (action === "messages") context = focus(sql, owner, id, Number(current.revision));
      // 先失效旧卡，再等待模型。失败、超时或进程退出时也不能用旧方案启动开发。
      if (action === "messages") sql.prepare(`INSERT INTO design_pending_edits(sid,message) VALUES(?,?)
        ON CONFLICT(sid) DO UPDATE SET message=excluded.message`).run(id, prompt!);
    }
    const lease = randomUUID();
    sql.prepare("INSERT INTO design_requests(owner,request,sid,signature,lease,expires) VALUES(?,?,?,?,?,?)")
      .run(owner, requestId, id, signature, lease, now + leaseMs);
    return { turn: { ...command, sessionId: id, previous, focus: context, lease, buildPrompt, startedAt: now } };
  });
}

export function releaseTurn(turn: Turn) {
  db().prepare("DELETE FROM design_requests WHERE owner=? AND request=? AND lease=?")
    .run(turn.owner, turn.requestId, turn.lease);
}

function finishClaim(sql: DatabaseSync, turn: Turn) {
  const updated = sql.prepare(`UPDATE design_requests SET lease=NULL,expires=NULL
    WHERE owner=? AND request=? AND sid=? AND lease=? AND expires>?`)
    .run(turn.owner, turn.requestId, turn.sessionId, turn.lease, Date.now());
  if (!updated.changes) throw conflict();
}

function message(sql: DatabaseSync, sid: string, revision: number, role: DesignMessage["role"], value: string, ts: number) {
  sql.prepare("INSERT INTO design_messages(id,sid,revision,role,text,ts) VALUES(?,?,?,?,?,?)")
    .run("msg_" + randomUUID(), sid, revision, role, value, ts);
}

export function saveTurn(turn: Turn, answer: DesignResult) {
  if (!["create", "messages", "plan"].includes(turn.action)) throw conflict();
  const parsed = resultSchema.safeParse(answer);
  if (!parsed.success) throw new DesignError(503, "需求分析未返回有效内容，请重试");
  const { brief, questions, reply, ready, buildPrompt, source, model } = parsed.data;
  if (source !== "llm") throw new DesignError(503, "只接受真实模型生成的方案，请检查模型配置");
  if (ready && (questions.length || brief.openQuestions.length || !brief.title || !brief.goal ||
      !brief.features.length || !brief.acceptanceCriteria.length || buildPrompt.length < 2))
    throw new DesignError(503, "方案信息不完整，请补充需求或重新整理");
  const status = ready ? "pending_confirmation" : "clarifying";
  const { owner, sessionId: id, action } = turn;
  const revision = (turn.expectedRevision ?? 0) + 1;
  return write(sql => {
    finishClaim(sql, turn);
    const now = Date.now();
    if (action === "create") {
      sql.prepare("INSERT INTO design_sessions(id,owner,revision,status,created,updated) VALUES(?,?,?,?,?,?)")
        .run(id, owner, revision, status, now, now);
    } else {
      const updated = sql.prepare(`UPDATE design_sessions SET revision=?,status=?,updated=?
        WHERE id=? AND owner=? AND revision=? AND status IN ('clarifying','pending_confirmation')`)
        .run(revision, status, now, id, owner, revision - 1);
      if (!updated.changes) throw conflict();
    }
    sql.prepare("INSERT INTO requirement_versions(sid,revision,body,build_prompt,created) VALUES(?,?,?,?,?)")
      .run(id, revision, JSON.stringify({ brief, questions, source, model, plan: action === "plan", resetContext: parsed.data.resetContext }),
        ready ? buildPrompt : "", now);
    sql.prepare("DELETE FROM design_pending_edits WHERE sid=?").run(id);
    message(sql, id, revision, "user", action === "plan" ? "整理开发方案" : turn.prompt!, turn.startedAt);
    message(sql, id, revision, "assistant", reply, now);
    return decode(sql, lookup(sql, owner, id));
  });
}

export function cancelDiscussion(turn: Turn) {
  if (turn.action !== "cancel" || !turn.expectedRevision) throw conflict();
  const { owner, sessionId: id } = turn;
  return write(sql => {
    finishClaim(sql, turn);
    const updated = sql.prepare(`UPDATE design_sessions SET status='cancelled',updated=?
      WHERE id=? AND owner=? AND revision=? AND status IN ('clarifying','pending_confirmation')`)
      .run(Date.now(), id, owner, turn.expectedRevision!);
    if (!updated.changes) throw conflict();
    sql.prepare("DELETE FROM design_pending_edits WHERE sid=?").run(id);
    return decode(sql, lookup(sql, owner, id));
  });
}

// 只由首次任务的写事务同步调用。任何一步失败，项目、首次任务和需求绑定一起回滚。
export function bindProject(sql: DatabaseSync, turn: Turn, project: { id: string; slug: string }, run: { id: string }) {
  if (turn.action !== "confirm" || !turn.previous || !turn.buildPrompt) throw conflict();
  finishClaim(sql, turn);
  const result = sql.prepare(`UPDATE design_sessions SET status='handed_off',pid=?,slug=?,run=?,
      approved_revision=revision,updated=?
    WHERE id=? AND owner=? AND revision=? AND status='pending_confirmation' AND pid IS NULL
      AND NOT EXISTS (SELECT 1 FROM design_pending_edits e WHERE e.sid=design_sessions.id)
      AND EXISTS (SELECT 1 FROM requirement_versions v WHERE v.sid=design_sessions.id
        AND v.revision=design_sessions.revision AND v.build_prompt=? AND json_extract(v.body,'$.source')='llm')
      AND EXISTS (SELECT 1 FROM projects p JOIN runs r ON r.pid=p.id
        WHERE p.id=? AND p.owner=design_sessions.owner AND p.slug=? AND r.id=?)`)
    .run(project.id, project.slug, run.id, Date.now(), turn.sessionId, turn.owner, turn.previous.revision,
      turn.buildPrompt, project.id, project.slug, run.id);
  if (!result.changes) throw conflict();
}
