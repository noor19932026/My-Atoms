import type { DebugPlan } from "./debug/types";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BuildArtifact } from "./builder";
import type { DebugJob } from "./debug/types";
import type { Diagnostic, Exchange, Project, Resource, Run, RunEvent, RunEventType, ShareCommand, Spec, Version } from "./types";
import type { Candidate, Change, Impact, Proposal, ProposalEvidence } from "./review";
import type { Conflict, Protection, Rule } from "./protection-types";

// Bind only validated host actions. No model-generated program, user record or external URL is replayed.
const plans = new WeakMap<BuildArtifact,DebugPlan>();
export function rememberSuite(artifact:BuildArtifact,plan:DebugPlan) {
  plans.set(artifact,plan);
}
export function saveSuite(db:DatabaseSync,pid:string,key:string,artifact:BuildArtifact,plan?:DebugPlan) {
  const suite = plan ?? plans.get(artifact);
  if (suite) db.prepare("INSERT OR IGNORE INTO qa_suites(pid,ref,body) VALUES(?,?,?)")
    .run(pid,key,JSON.stringify(suite));
}

export function copySuite(db:DatabaseSync,pid:string,from:string,to:string) {
  db.prepare("INSERT OR IGNORE INTO qa_suites(pid,ref,body) SELECT pid,?,body FROM qa_suites WHERE pid=? AND ref=?")
    .run(to,pid,from);
}

const root = process.env.ATOMS_DATA_DIR || path.join(process.cwd(), ".data");
export const uid = (prefix: string) => prefix + randomUUID().replaceAll("-", "");
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const sharedDemo = () => process.env.ATOMS_SHARED_DEMO === "1";
export const inviteRequired = () => !["", "0"].includes(process.env.ATOMS_INVITE_REQUIRED?.trim() ?? "");

// Invalidate writable sandbox grants when invitation mode or its list changes.
function previewEnv() {
  const env = sharedDemo() ? "preview-shared" : "preview";
  return inviteRequired() ? env + ":" + digest(process.env.ATOMS_INVITE_CODES ?? "") : env;
}

let connection: DatabaseSync | undefined;
function db() {
  if (connection) return connection;
  mkdirSync(root, { recursive: true });
  const sql = new DatabaseSync(path.join(root, "platform.sqlite"));
  sql.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, slug TEXT UNIQUE, owner TEXT NOT NULL, body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_owner ON projects(owner);
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, pid TEXT REFERENCES projects(id), active INTEGER, body TEXT NOT NULL,
      credits REAL NOT NULL DEFAULT 0, heartbeat_ms INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active ON runs(pid) WHERE active=1;
    CREATE TABLE IF NOT EXISTS exchanges (
      pid TEXT REFERENCES projects(id), body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_project ON exchanges(pid);
    CREATE TABLE IF NOT EXISTS proposals (
      id TEXT PRIMARY KEY, pid TEXT REFERENCES projects(id), state TEXT NOT NULL,
      run TEXT UNIQUE REFERENCES runs(id), body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON proposals(pid) WHERE state='pending';
    CREATE TABLE IF NOT EXISTS proposal_proofs (
      proposal TEXT PRIMARY KEY REFERENCES proposals(id), baseline TEXT NOT NULL,
      origin TEXT NOT NULL, build TEXT, checksum TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS web_preparations (
      pid TEXT PRIMARY KEY REFERENCES projects(id), id TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS debug_jobs (
      id TEXT PRIMARY KEY, pid TEXT NOT NULL REFERENCES projects(id), owner TEXT NOT NULL,
      request_key TEXT NOT NULL, signature TEXT NOT NULL, revision INTEGER NOT NULL,
      preparation TEXT UNIQUE, deadline INTEGER NOT NULL, calls INTEGER NOT NULL DEFAULT 0,
      body TEXT NOT NULL, proposal TEXT UNIQUE REFERENCES proposals(id), proof TEXT,
      UNIQUE(pid,owner,request_key)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS debug_active ON debug_jobs(pid) WHERE preparation IS NOT NULL;
    CREATE INDEX IF NOT EXISTS debug_history ON debug_jobs(pid,owner);
    CREATE TABLE IF NOT EXISTS agent_requests (
      actor TEXT NOT NULL, id TEXT NOT NULL, task_id TEXT UNIQUE NOT NULL,
      pid TEXT NOT NULL REFERENCES projects(id), owner TEXT NOT NULL, base_version TEXT NOT NULL,
      signature TEXT NOT NULL, received INTEGER NOT NULL, body TEXT NOT NULL, snapshot TEXT NOT NULL,
      lease TEXT, expires INTEGER NOT NULL, deadline INTEGER NOT NULL, PRIMARY KEY(actor,id)
    );
    CREATE INDEX IF NOT EXISTS agent_history ON agent_requests(actor,pid,owner,base_version,received);
    CREATE TABLE IF NOT EXISTS agent_events (
      task_id TEXT NOT NULL REFERENCES agent_requests(task_id), seq INTEGER NOT NULL,
      body TEXT NOT NULL, PRIMARY KEY(task_id,seq)
    );
    CREATE TABLE IF NOT EXISTS agent_records (
      task_id TEXT NOT NULL REFERENCES agent_requests(task_id), kind TEXT NOT NULL,
      id TEXT NOT NULL, body TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY(task_id,kind,id)
    );
    CREATE TABLE IF NOT EXISTS agent_cancellations (
      actor TEXT NOT NULL, id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES agent_requests(task_id),
      revision INTEGER NOT NULL, PRIMARY KEY(actor,id)
    );
    CREATE TABLE IF NOT EXISTS agent_preparation_results (
      id TEXT PRIMARY KEY, pid TEXT NOT NULL REFERENCES projects(id), owner TEXT NOT NULL,
      base_version TEXT NOT NULL, stage TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_prep_history ON agent_preparation_results(pid,owner,base_version,at);
    CREATE TABLE IF NOT EXISTS ops_models (
      call TEXT PRIMARY KEY, model TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ops_models_time ON ops_models(at);
    CREATE TABLE IF NOT EXISTS ops_visits (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, device TEXT NOT NULL, owner TEXT, page TEXT NOT NULL,
      access TEXT NOT NULL, pid TEXT
    );
    CREATE INDEX IF NOT EXISTS visits_time ON ops_visits(at);
    CREATE TABLE IF NOT EXISTS ops_invites (
      id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
      quota INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS ops_audit (
      seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, event TEXT NOT NULL, subject TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ops_sessions (
      token TEXT PRIMARY KEY, expires INTEGER NOT NULL, binding TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS qa_suites (
      pid TEXT NOT NULL REFERENCES projects(id), ref TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(pid,ref)
    );
    CREATE TABLE IF NOT EXISTS project_memory (
      pid TEXT NOT NULL REFERENCES projects(id), base TEXT NOT NULL, revision INTEGER NOT NULL,
      body TEXT NOT NULL, PRIMARY KEY(pid,base)
    );
    CREATE TABLE IF NOT EXISTS debug_progress (
      job TEXT NOT NULL REFERENCES debug_jobs(id), round INTEGER NOT NULL, plan TEXT NOT NULL,
      digest TEXT NOT NULL, spec TEXT NOT NULL, PRIMARY KEY(job,round)
    );
    CREATE TABLE IF NOT EXISTS workspace_messages (
      pid TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL, base TEXT, prompt TEXT NOT NULL,
      started INTEGER NOT NULL, finished INTEGER, status INTEGER, reply TEXT, ref TEXT,
      PRIMARY KEY(pid,id)
    );
    CREATE INDEX IF NOT EXISTS message_order ON workspace_messages(pid,started);
    CREATE TABLE IF NOT EXISTS workspace_turns (
      owner TEXT NOT NULL, pid TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL,
      signature TEXT NOT NULL, at INTEGER NOT NULL, status INTEGER, body TEXT, PRIMARY KEY(owner,pid,id)
    );
    CREATE TABLE IF NOT EXISTS turn_trace (
      seq INTEGER PRIMARY KEY, turn TEXT NOT NULL, at INTEGER NOT NULL, stage TEXT NOT NULL,
      outcome TEXT NOT NULL, call TEXT, details TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS trace_by_turn ON turn_trace(turn,seq);
    CREATE INDEX IF NOT EXISTS trace_time ON turn_trace(at);
    CREATE TABLE IF NOT EXISTS turn_usage_calls (
      turn TEXT NOT NULL, call TEXT NOT NULL, stage TEXT NOT NULL,
      input_tokens INTEGER, output_tokens INTEGER, PRIMARY KEY(turn,call)
    );
    CREATE TABLE IF NOT EXISTS turn_usage_links (
      scope TEXT NOT NULL, ref TEXT NOT NULL, turn TEXT NOT NULL, PRIMARY KEY(scope,ref)
    );
    CREATE INDEX IF NOT EXISTS turn_usage_by_turn ON turn_usage_links(turn);
    CREATE TABLE IF NOT EXISTS workspace_activities (
      owner TEXT NOT NULL, pid TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL, revision INTEGER NOT NULL,
      base TEXT NOT NULL, preparation TEXT UNIQUE NOT NULL, rules INTEGER NOT NULL, prompt TEXT NOT NULL,
      status TEXT NOT NULL, PRIMARY KEY(owner,pid,id)
    );
    CREATE TABLE IF NOT EXISTS activity_inputs (
      owner TEXT NOT NULL, pid TEXT NOT NULL, id TEXT NOT NULL, preparation TEXT NOT NULL REFERENCES workspace_activities(preparation),
      expires INTEGER NOT NULL, resolution TEXT, PRIMARY KEY(owner,pid,id)
    );
    CREATE INDEX IF NOT EXISTS activity_pending ON activity_inputs(preparation,expires) WHERE resolution IS NULL;
    CREATE TABLE IF NOT EXISTS partial_reports (
      ref TEXT PRIMARY KEY, pid TEXT NOT NULL REFERENCES projects(id), owner TEXT NOT NULL,
      base TEXT NOT NULL, request_id TEXT NOT NULL, rules INTEGER NOT NULL, report TEXT NOT NULL, rebuild TEXT,
      UNIQUE(pid,owner,request_id)
    );
    CREATE TABLE IF NOT EXISTS protections (
      pid TEXT PRIMARY KEY REFERENCES projects(id), revision INTEGER NOT NULL, rules TEXT NOT NULL, pending TEXT
    );
    CREATE TABLE IF NOT EXISTS rule_changes (
      pid TEXT REFERENCES projects(id), revision INTEGER, action TEXT, body TEXT, ts INTEGER,
      PRIMARY KEY(pid,revision)
    );
    CREATE TABLE IF NOT EXISTS diagnostics (
      id TEXT PRIMARY KEY, pid TEXT REFERENCES projects(id), body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS diagnostic_project ON diagnostics(pid);
    CREATE TABLE IF NOT EXISTS requests (
      owner TEXT, ts INTEGER, model INTEGER
    );
    CREATE INDEX IF NOT EXISTS by_time ON requests(ts);
    CREATE TABLE IF NOT EXISTS events (
      run TEXT REFERENCES runs(id), seq INTEGER, body TEXT NOT NULL, PRIMARY KEY(run,seq)
    );
    CREATE TABLE IF NOT EXISTS artifacts (
      pid TEXT REFERENCES projects(id), hash TEXT, body TEXT NOT NULL, PRIMARY KEY(pid,hash)
    );
    CREATE TABLE IF NOT EXISTS versions (
      pid TEXT, id TEXT, run TEXT UNIQUE REFERENCES runs(id), hash TEXT, summary TEXT, spec TEXT, files TEXT,
      PRIMARY KEY(pid,id), FOREIGN KEY(pid,hash) REFERENCES artifacts(pid,hash)
    );
    CREATE TABLE IF NOT EXISTS deployments (
      id TEXT PRIMARY KEY, pid TEXT, version TEXT, created INTEGER,
      FOREIGN KEY(pid,version) REFERENCES versions(pid,id)
    );
    CREATE TABLE IF NOT EXISTS grants (
      hash TEXT PRIMARY KEY, pid TEXT, subject TEXT, env TEXT, binding TEXT, expires INTEGER
    );
    CREATE INDEX IF NOT EXISTS grant_expiry ON grants(expires);
    CREATE TABLE IF NOT EXISTS community_resources (
      id TEXT PRIMARY KEY, pid TEXT NOT NULL UNIQUE REFERENCES projects(id),
      revision TEXT NOT NULL UNIQUE, updated INTEGER NOT NULL, copies INTEGER NOT NULL DEFAULT 0,
      metadata TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_community_update ON community_resources(updated DESC);
    CREATE TABLE IF NOT EXISTS community_snapshots (
      rid TEXT PRIMARY KEY REFERENCES community_resources(id) ON DELETE CASCADE,
      spec TEXT NOT NULL, files TEXT NOT NULL, artifact TEXT NOT NULL, checksum TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS community_remixes (
      owner TEXT NOT NULL, request_id TEXT NOT NULL, rid TEXT NOT NULL, revision TEXT NOT NULL,
      pid TEXT NOT NULL UNIQUE REFERENCES projects(id), PRIMARY KEY(owner,request_id)
    );
  `);
  try {
    migrateRunMetrics(sql);
    sql.exec(`CREATE INDEX IF NOT EXISTS by_run_project ON runs(pid);
      CREATE INDEX IF NOT EXISTS active_heartbeat ON runs(heartbeat_ms) WHERE active=1;`);
  } catch (error) {
    sql.close();
    throw error;
  }
  connection = sql;
  recoverExpiredRuns();
  return sql;
}

// 旧库只回填一次。锁内重新读取表结构，允许多个服务进程同时启动。
function migrateRunMetrics(sql: DatabaseSync) {
  const columns = () => new Set(sql.prepare("PRAGMA table_info(runs)").all().map(c => c.name));
  const initial = columns();
  if (initial.has("credits") && initial.has("heartbeat_ms")) return;
  sql.exec("BEGIN IMMEDIATE");
  try {
    const existing = columns();
    const valid = `CASE WHEN json_valid(body) THEN
      json_extract(body,'$.id')=id AND json_extract(body,'$.projectId')=pid ELSE 0 END`;
    if (!existing.has("credits")) {
      sql.exec(`ALTER TABLE runs ADD COLUMN credits REAL NOT NULL DEFAULT 0;
        UPDATE runs SET credits=CASE WHEN json_type(body,'$.credits') IN ('integer','real')
          AND json_extract(body,'$.credits') BETWEEN 0 AND 9007199254740991
          THEN json_extract(body,'$.credits') ELSE 0 END WHERE ${valid}`);
    }
    if (!existing.has("heartbeat_ms")) {
      sql.exec(`ALTER TABLE runs ADD COLUMN heartbeat_ms INTEGER NOT NULL DEFAULT 0;
        UPDATE runs SET heartbeat_ms=CASE WHEN json_type(body,'$.heartbeatAt')='integer'
          AND json_extract(body,'$.heartbeatAt') BETWEEN 0 AND 9007199254740991
          THEN json_extract(body,'$.heartbeatAt') ELSE 0 END WHERE ${valid}`);
    }
    sql.exec("COMMIT");
  } catch (error) {
    sql.exec("ROLLBACK");
    throw error;
  }
}

// 同步短事务中不等待网络、模型或编译。
function transaction<T>(work: () => T, deferred = false): T {
  const sql = db();
  sql.exec(deferred ? "BEGIN DEFERRED" : "BEGIN IMMEDIATE");
  try {
    const value = work();
    sql.exec("COMMIT");
    return value;
  } catch (error) {
    sql.exec("ROLLBACK");
    throw error;
  }
}

// 同一快照内执行多条 SELECT，无需预先取得写锁。
export function readTransaction<T>(work: (sql: DatabaseSync) => T): T {
  return transaction(() => work(db()), true);
}

type Row = Record<string, unknown>;
const isText = (value: unknown): value is string => typeof value === "string";
const present = <T>(item: T | null): item is T => item !== null;

// 逐条解码，不能让一条损坏的数据中断其他项目的读取，也不吞掉 SQLite 本身的错误。
function readObject<T>(raw: unknown): T | null {
  if (!isText(raw)) return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function validSpec(spec: Spec | null): spec is Spec {
  if (spec && spec.web !== undefined) {
    const app = spec.web;
    return !!app && ["game", "site", "tool", "general"].includes(app.kind)
      && isText(app.tsx) && !!app.tsx && isText(app.css) && isText(app.summary)
      && isText(app.title) && !!app.title && isText(app.accent) && /^#[\da-f]{6}$/i.test(app.accent)
      && app.title === spec.appName && app.accent === spec.accent && app.summary === spec.tagline
      && Array.isArray(spec.collections) && !spec.collections.length && Array.isArray(spec.pages) && !spec.pages.length;
  }
  return !!spec && isText(spec.appName) && isText(spec.tagline) && isText(spec.accent)
    && Array.isArray(spec.pages) && spec.pages.every(p => isText(p?.id) && isText(p.title))
    && Array.isArray(spec.collections) && spec.collections.every(c => isText(c?.name) && isText(c.label)
      && Array.isArray(c.fields) && c.fields.every(f => isText(f?.name) && isText(f.label) && isText(f.type)
        && (f.options === undefined || (Array.isArray(f.options) && f.options.every(isText)))));
}

function readProject(row?: Row) {
  const p = readObject<Project>(row?.body);
  if (!p || p.id !== row?.id || p.slug !== row.slug || !isText(p.name) || !isText(p.prompt)
    || !Number.isFinite(p.createdAt) || !Number.isFinite(p.updatedAt)
    || !["draft", "building", "preview_ready", "published"].includes(p.status)
    || ![p.draftVersionId, p.publishedVersionId, p.deploymentId, p.deployUrl].every(v => v === undefined || isText(v))
    || (p.spec !== null && !validSpec(p.spec))) return null;
  return p;
}

export function listProjects(owner: string, shared = false) {
  const select = "SELECT id,slug,body FROM projects";
  const rows = shared ? db().prepare(select).all() : db().prepare(select + " WHERE owner=?").all(owner);
  return rows.map(readProject).filter(present).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function ownedProject(owner: string, id: string) {
  return readProject(db().prepare("SELECT id,slug,body FROM projects WHERE owner=? AND id=?").get(owner, id));
}

export function projectScope(id: string, owner: string | null) {
  const select = "SELECT id,slug,body,owner FROM projects WHERE id=?";
  const row = owner === null ? db().prepare(select).get(id) : db().prepare(select + " AND owner=?").get(id, owner);
  const project = readProject(row);
  return project && typeof row?.owner === "string" ? { project, owner: row.owner } : null;
}

export function getProjectBySlug(slug: string) {
  return readProject(db().prepare("SELECT id,slug,body FROM projects WHERE slug=?").get(slug));
}

function projectById(id: string) {
  return readProject(db().prepare("SELECT id,slug,body FROM projects WHERE id=?").get(id));
}

export function createProject(owner: string, project: Project) {
  db().prepare("INSERT INTO projects VALUES(?,?,?,?)").run(project.id, project.slug, owner, JSON.stringify(project));
}

function updateProject(project: Project) {
  project.updatedAt = Date.now();
  db().prepare("UPDATE projects SET body=? WHERE id=?").run(JSON.stringify(project), project.id);
}

export function getBalance(owner: string) {
  const row = db().prepare(`SELECT SUM(r.credits) AS used
    FROM projects p JOIN runs r ON r.pid=p.id WHERE p.owner=? AND r.credits BETWEEN 0 AND 9007199254740991`).get(owner);
  return 100 - Number(row?.used ?? 0);
}

const runColumns = "id,pid,body,active,credits,heartbeat_ms";
const running = new Set(["queued", "planning", "scaffolding", "implementing", "verifying", "repairing"]);
const terminal = new Set(["ready", "failed", "cancelled", "deployed"]);
const transitions: Partial<Record<Run["status"], Run["status"][]>> = {
  queued: ["planning"], planning: ["scaffolding"], scaffolding: ["implementing"],
  implementing: ["verifying"], verifying: ["repairing"], repairing: ["verifying"],
};
const leaseMs = 120_000;

function readRun(row?: Row) {
  const run = readObject<Run>(row?.body);
  if (!run || run.id !== row?.id || run.projectId !== row.pid || !isText(run.prompt)
    || !isText(run.phase) || !Number.isFinite(run.startedAt)
    || ![run.summary, run.error, run.baseVersionId, run.proposalId].every(v => v === undefined || isText(v))
    || !(row.active === 1 ? running : terminal).has(run.status)
    || (row.active === 1 ? run.finishedAt !== undefined : !Number.isFinite(run.finishedAt))
    || !Number.isSafeInteger(row.heartbeat_ms) || !Number.isFinite(row.credits)) return null;
  return { ...run, credits: Number(row.credits), heartbeatAt: Number(row.heartbeat_ms) };
}

export function getRun(id: string) {
  return readRun(db().prepare("SELECT " + runColumns + " FROM runs WHERE id=?").get(id));
}

function activeRun(id: string) {
  return readRun(db().prepare("SELECT " + runColumns + " FROM runs WHERE id=? AND active=1").get(id));
}

// 只回收超过整个任务时间预算的执行，迟到的编译结果会在提交事务里被拒绝。
export function expireRun(id: string) {
  const run = getRun(id);
  if (run && !run.finishedAt && Date.now() - run.heartbeatAt >= leaseMs) {
    transaction(() => {
      const active = activeRun(id);
      if (active && Date.now() - active.heartbeatAt >= leaseMs) stop(active, "failed", "任务已超时，请重试");
    });
  }
}

// 多个实例共享数据库时只回收已过期的租约，不抢占其他实例还在执行的任务。
export function recoverExpiredRuns() {
  const rows = db().prepare("SELECT id FROM runs WHERE active=1 AND heartbeat_ms<=?").all(Date.now() - leaseMs);
  for (const row of rows) expireRun(String(row.id));
}

export function listRuns(pid: string) {
  const stale = db().prepare("SELECT id FROM runs WHERE pid=? AND active=1 AND heartbeat_ms<=?").get(pid, Date.now() - leaseMs);
  if (stale) expireRun(String(stale.id));
  return db().prepare("SELECT " + runColumns + " FROM runs WHERE pid=? ORDER BY rowid").all(pid).map(readRun).filter(present);
}

export function saveExchange(pid: string, exchange: Exchange) {
  db().prepare("INSERT INTO exchanges VALUES(?,?)").run(pid, JSON.stringify(exchange));
}

export function listExchanges(pid: string) {
  return db().prepare("SELECT body FROM exchanges WHERE pid=? ORDER BY rowid").all(pid)
    .map(row => readObject<Exchange>(row.body)).filter(present)
    .filter(x => isText(x.prompt) && isText(x.text) && Number.isFinite(x.ts)
      && (x.model === undefined || isText(x.model))
      && (x.questions === undefined || (Array.isArray(x.questions) && x.questions.length <= 3 &&
        x.questions.every(q => q && isText(q.id) && isText(q.question) && Array.isArray(q.options) &&
          q.options.length <= 6 && q.options.every(isText) && (!q.recommended || q.options.includes(q.recommended)))))
      && (x.choices === undefined || (Array.isArray(x.choices) && x.choices.every(isText))));
}

// SSR、项目刷新和提交回答使用同一判定，旧库的模块选择仍按原时间戳校验。
export function currentClarification(project: Project, last: Exchange | undefined, run?: Run) {
  if (!last || !isText(last.id) || last.kind !== "clarify" || !(last.choices?.length || last.questions?.length) ||
      !project.draftVersionId || project.draftVersionId !== last.baseVersionId ||
      (run && (!run.finishedAt || last.ts < run.startedAt))) return;
  if (last.basedOnRun !== undefined && last.basedOnRun !== (run?.id ?? null)) return;
  const pending = pendingReview(project.id);
  if (last.basedOnProposal === undefined ? (pending?.createdAt ?? 0) >= last.ts :
      last.basedOnProposal !== (pending?.id ?? null)) return;
  return last;
}

export type DiscussionGuard = {
  baseVersionId: string;
  lastExchangeId?: string;
  lastRunId?: string;
  pendingId?: string;
  answer?: Exchange;
};

// 模型等待期间可能发生过取消、回滚或另一页的提问。只在最终写事务中接受仍对应原上下文的结果。
export function checkDiscussion(pid: string, preparation: string | undefined, guard: DiscussionGuard) {
  if (!preparation || !db().prepare("SELECT 1 FROM web_preparations WHERE id=? AND pid=? AND expires>?")
      .get(preparation, pid, Date.now())) throw new StaleReview();
  checkConversation(pid, guard);
}

function checkConversation(pid: string, guard: DiscussionGuard) {
  if (projectById(pid)?.draftVersionId !== guard.baseVersionId ||
      pendingReview(pid)?.id !== guard.pendingId || listExchanges(pid).at(-1)?.id !== guard.lastExchangeId ||
      db().prepare("SELECT id FROM runs WHERE pid=? ORDER BY rowid DESC LIMIT 1").get(pid)?.id !== guard.lastRunId)
    throw new StaleReview();
}

// 只读问答不申请构建名额。迟到的回答不能追加到已变化的对话或新版本。
export function saveAppAnswer(pid: string, note: Exchange, guard: DiscussionGuard) {
  transaction(() => {
    checkConversation(pid, guard);
    if (note.kind !== "answer" || note.baseVersionId !== guard.baseVersionId) throw new StaleReview();
    saveExchange(pid, note);
  });
}

export function saveDiscussion(pid: string, note: Exchange, preparation: string | undefined, guard: DiscussionGuard) {
  transaction(() => {
    checkDiscussion(pid, preparation, guard);
    saveExchange(pid, note);
  });
}

// The lease also protects a no-change response. A late worker cannot post its stale interpretation.
export function savePreparedExchange(pid: string, note: Exchange, preparation?: string, guard?: DiscussionGuard) {
  transaction(() => {
    if (guard) checkDiscussion(pid, preparation, guard);
    if (preparation) finishCandidate(pid, preparation);
    saveExchange(pid, note);
  });
}

function limit(name: string, fallback: number) {
  const n = Number(process.env[name]);
  return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
}

function atCapacity(now: number) {
  // 仅在运维显式配置时限制并行构建数。默认不限制不同项目。
  const capacity = limit("ATOMS_CONCURRENCY", 0);
  if (!capacity) return false;
  const row = db().prepare("SELECT count(*) n FROM runs WHERE active=1 AND heartbeat_ms>? AND heartbeat_ms<=?")
    .get(now - leaseMs, now);
  const web = db().prepare("SELECT count(*) n FROM web_preparations WHERE expires>?").get(now);
  return Number(row?.n) + Number(web?.n) >= capacity;
}

// 提案生成是同步 HTTP 请求。防止刷新或另一个标签页重复调用模型，崩溃后自动释放。
export function beginWebPreparation(pid: string, base: string) {
  return transaction(() => acquirePreparation(pid, base, Date.now() + 400_000));
}

// 多轮候选生成的耗时可能超过初始租约。只续当前未过期、仍属于相同项目的任务。
export function renewPreparation(pid: string, preparation: string) {
  const now = Date.now();
  return db().prepare("UPDATE web_preparations SET expires=? WHERE pid=? AND id=? AND expires>?")
    .run(now + leaseMs, pid, preparation, now).changes === 1;
}

function acquirePreparation(pid: string, base: string, expires: number) {
  const now = Date.now();
  db().prepare("DELETE FROM web_preparations WHERE expires<=?").run(now);
  if (atCapacity(now) || projectById(pid)?.draftVersionId !== base ||
      db().prepare("SELECT 1 FROM runs WHERE pid=? AND active=1").get(pid)) return null;
  const id = uid("prep_");
  const saved = db().prepare("INSERT OR IGNORE INTO web_preparations(pid,id,expires) VALUES(?,?,?)")
    .run(pid, id, expires);
  return saved.changes ? id : null;
}

// 调试占用一个现有准备名额，申请、取消与任务记录共用同一写事务。
export function debugTransaction<T>(work: (sql: DatabaseSync, acquire: typeof acquirePreparation,
  reserve: typeof reserveInsideTransaction) => T): T {
  return transaction(() => work(db(), acquirePreparation, reserveInsideTransaction));
}

// 只读查证使用同一操作频率检查，既不占用开发名额，也不因开发名额满而被拒绝。
export function agentTransaction<T>(work: (sql: DatabaseSync, admit: (owner: string) => string | null) => T): T {
  return transaction(() => work(db(), owner => reserveInsideTransaction(owner, false, undefined, false)));
}

export function finishWebPreparation(id: string) {
  db().prepare("DELETE FROM web_preparations WHERE id=?").run(id);
}

export class ActivityPaused extends Error {}

// Called inside the SAME write transaction as the proposal/exchange. A follow-up that
// arrived first owns the decision. Once this succeeds a later pause/cancel cannot win.
function finishCandidate(pid: string, preparation: string) {
  const sql = db();
  const row = sql.prepare(`SELECT a.status,a.owner=p.owner AND a.base=json_extract(p.body,'$.draftVersionId')
      AND a.rules=COALESCE(r.revision,0) AS current
    FROM web_preparations w JOIN projects p ON p.id=w.pid
    LEFT JOIN workspace_activities a ON a.preparation=w.id AND a.pid=w.pid
    LEFT JOIN protections r ON r.pid=p.id WHERE w.pid=? AND w.id=? AND w.expires>?`).get(pid, preparation, Date.now());
  if (!row) throw new StaleReview();
  if (row.status === null) return; // Standalone repair or legacy discussion.
  if (!row.current) throw new StaleReview();
  if (row.status === "checking") throw new ActivityPaused();
  if (row.status !== "running") throw new StaleReview();
  sql.prepare("UPDATE workspace_activities SET status='completed' WHERE preparation=?").run(preparation);
}

// A proposal can stop before a Run or candidate exists. Store its stage only, never its
// prompt, exception, project data or preparation lease. A late worker cannot replace newer history.
export function recordPreparationResult(pid: string, owner: string, base: string, preparation: string,
  stage: "prepare" | "review" | "save" | "unchanged") {
  if (process.env.ATOMS_AGENT_READONLY !== "1") return;
  const now = Date.now();
  db().prepare(`INSERT INTO agent_preparation_results(id,pid,owner,base_version,stage,at)
    SELECT ?,p.id,p.owner,?,?,? FROM projects p JOIN web_preparations w ON w.pid=p.id
    WHERE p.id=? AND p.owner=? AND json_extract(p.body,'$.draftVersionId')=?
      AND w.id=? AND w.expires>? AND NOT EXISTS (
        SELECT 1 FROM workspace_activities a WHERE a.preparation=w.id AND
          (a.owner<>p.owner OR a.base<>? OR a.status NOT IN ('running','completed') OR
            a.rules<>COALESCE((SELECT revision FROM protections WHERE pid=p.id),0)))`)
    .run(uid("apr_"), base, stage, now, pid, owner, base, preparation, now, base);
}

// 模型调用仅记录时间与任务有效性，不按次数或频率拦截。非模型操作单独计数。
export function reserveRequest(owner: string, model: boolean, runningId?: string): string | null {
  return transaction(() => reserveInsideTransaction(owner, model, runningId));
}

function reserveInsideTransaction(owner: string, model: boolean, runningId?: string, needsCapacity = true): string | null {
  const now = Date.now();
  const sql = db();
  sql.prepare("DELETE FROM requests WHERE ts < ?").run(now - 86_400_000);
  if (!model) {
    const count = sql.prepare("SELECT count(*) n FROM requests WHERE owner=? AND model=0 AND ts>?").get(owner, now - 60_000);
    if (Number(count?.n) >= limit("ATOMS_REQUESTS_PER_MINUTE", 30)) return "操作过于频繁，请稍后重试";
  }
  if (runningId?.startsWith("prep_")) {
    if (!sql.prepare("SELECT 1 FROM web_preparations WHERE id=? AND expires>?").get(runningId, now))
      return "方案准备已超时";
  } else if (runningId) {
    const run = activeRun(runningId);
    if (!run || now - run.heartbeatAt >= leaseMs) return "任务已停止";
  } else if (!model && needsCapacity && atCapacity(now)) return "正在处理其他生成任务，请稍后重试";
  sql.prepare("INSERT INTO requests VALUES(?,?,?)").run(owner, now, Number(model));
  return null;
}

function insertRun(run: Run, active: boolean) {
  db().prepare("INSERT INTO runs(id,pid,active,body,credits,heartbeat_ms) VALUES(?,?,?,?,?,?)")
    .run(run.id, run.projectId, Number(active), JSON.stringify(run), run.credits, run.heartbeatAt);
}

function writeRun(run: Run, active: boolean) {
  run.heartbeatAt = Date.now();
  const saved = db().prepare("UPDATE runs SET active=?,body=?,credits=?,heartbeat_ms=? WHERE id=? AND pid=? AND active=1")
    .run(Number(active), JSON.stringify(run), run.credits, run.heartbeatAt, run.id, run.projectId);
  if (!saved.changes) throw new Error("任务已停止");
}

function event(run: string, type: RunEventType, data: RunEvent["data"]) {
  const row = db().prepare("SELECT COALESCE(MAX(seq),0)+1 AS n FROM events WHERE run=?").get(run)!;
  const ev: RunEvent = { seq: Number(row.n), ts: Date.now(), type, data };
  db().prepare("INSERT INTO events VALUES(?,?,?)").run(run, ev.seq, JSON.stringify(ev));
}

export function getEvents(run: string, after = 0) {
  return db().prepare("SELECT seq,body FROM events WHERE run=? AND seq>? ORDER BY seq").all(run, after)
    .map(row => {
      const ev = readObject<RunEvent>(row.body);
      return ev && ev.seq === row.seq && isText(ev.type) && Number.isFinite(ev.ts)
        && ev.data && typeof ev.data === "object" && !Array.isArray(ev.data) ? ev : null;
    }).filter(present);
}

function attachDiagnostic(run: Run, item: Diagnostic) {
  if (process.env.ATOMS_DISABLE_DIAGNOSTICS === "1") return;
  try {
    recordDiagnostic(run.projectId, item);
    run.diagnostic = item;
  } catch { /* 诊断附表不可用时仍须持久化任务终态。 */ }
}

function stop(run: Run, status: "cancelled" | "failed", error?: string) {
  if (status === "failed" && !run.diagnostic && /超时|中断/.test(error || "")) {
    attachDiagnostic(run, { id: uid("diag_"), ts: Date.now(), versionId: run.baseVersionId, stage: "构建",
      code: "timeout", title: "任务超时或中断", evidence: "超过任务时限仍未完成。",
      action: "请检查模型服务状态，缩小本次变更范围后重试。" });
  }
  Object.assign(run, { status, phase: status, error, finishedAt: Date.now(), cancelRequested: status === "cancelled" });
  writeRun(run, false);
  if (run.proposalId) closeDebug(run.projectId, run.proposalId, status,
    status === "cancelled" ? "已停止应用修复，草稿未变。" : "确认时未能保存已验证产物，请重新排查。");
  event(run.id, "run.status", { status, phase: status });
  event(run.id, "run.done", { status, error });
}

export type InitialBinding = (sql: DatabaseSync, project: Project, run: Run) => void;

export function beginRun(run: Run, initial?: { owner: string; project: Project; bind?: InitialBinding; reserveModel?: boolean }) {
  return transaction(() => {
    if (run.status !== "queued" || run.finishedAt !== undefined || run.credits !== 0) throw new Error("任务初态无效");
    if (initial) {
      if (run.mode !== "create" || initial.project.id !== run.projectId || run.baseVersionId || run.proposalId)
        throw new Error("项目和首次任务不匹配");
      if (initial.reserveModel !== undefined) {
        const limit = reserveInsideTransaction(initial.owner, initial.reserveModel);
        if (limit) throw Object.assign(new Error(limit), { status: 429 });
      }
      createProject(initial.owner, initial.project);
    }
    if (run.proposalId) {
      const entry = proposalEntry(run.projectId, run.proposalId);
      if (entry?.run) {
        const previous = getRun(entry.run);
        if (!previous || previous.projectId !== run.projectId || previous.proposalId !== run.proposalId ||
            entry.state !== "accepted") throw new StaleReview();
        return previous;
      }
      if (entry?.state !== "pending" || entry.candidate.baseVersionId !== run.baseVersionId) throw new StaleReview();
      if (db().prepare("SELECT 1 FROM web_preparations WHERE pid=? AND expires>?").get(run.projectId, Date.now()))
        throw new StaleReview();
      assertNoOpenQuestions(run.projectId);
      verifyReview(run.projectId, entry.candidate);
      if (entry.candidate.source === "llm" && entry.candidate.prompt !== run.prompt) throw new StaleReview();
      verifyImpact(run.projectId, entry.candidate);
      if (entry.candidate.conflicts?.length || (entry.candidate.ruleRevision ?? 0) !== (run.ruleRevision ?? 0))
        throw new StaleReview();
    }
    const row = db().prepare("SELECT " + runColumns + " FROM runs WHERE pid=? AND active=1").get(run.projectId);
    const previous = readRun(row);
    if (row && !previous) throw new Error("当前项目的任务记录损坏");
    if (previous) {
      if (Date.now() - previous.heartbeatAt < leaseMs) throw new Error("已有生成任务在进行中");
      stop(previous, "failed", "任务已中断，请重试");
    }
    const project = projectById(run.projectId);
    if (!project || project.draftVersionId !== run.baseVersionId) throw new Error("草稿已变化，请刷新");
    if (atCapacity(Date.now())) throw new Error("生成任务繁忙，请稍后重试");
    if (db().prepare("SELECT 1 FROM debug_jobs j JOIN web_preparations w ON j.preparation=w.id WHERE j.pid=? AND w.expires>?")
      .get(run.projectId, Date.now())) throw new StaleReview();
    assertRevision(run.projectId, run.ruleRevision);
    insertRun(run, true);
    event(run.id, "run.status", { status: "queued", phase: "queued" });
    if (initial?.bind) {
      const result: unknown = initial.bind(db(), initial.project, run);
      if (result instanceof Promise) throw new Error("首次任务绑定必须同步完成");
    }
    if (run.proposalId) db().prepare("UPDATE proposals SET state='accepted',run=? WHERE id=? AND pid=?")
      .run(run.id, run.proposalId, run.projectId);
    return run;
  });
}

export function stopRun(id: string, status: "cancelled" | "failed", error?: string, diagnostic?: Diagnostic) {
  return transaction(() => {
    const run = activeRun(id);
    if (!run) return false;
    if (diagnostic) attachDiagnostic(run, diagnostic);
    if (status === "failed" && run.status === "verifying") event(run.id, "build.failed", { errors: [{ message: error }] });
    stop(run, status, error);
    return true;
  });
}

// 网络请求可以比单次租约更长。过期或已取消的任务不能续租。
export function renewRun(id: string) {
  const now = Date.now();
  return db().prepare("UPDATE runs SET heartbeat_ms=? WHERE id=? AND active=1 AND heartbeat_ms>?")
    .run(now, id, now - leaseMs).changes === 1;
}

export function progress(id: string, status: Run["status"], phase: string, events: [RunEventType, RunEvent["data"]][] = []) {
  transaction(() => {
    const run = activeRun(id);
    if (!run || Date.now() - run.heartbeatAt >= leaseMs) throw new Error("任务已停止或租约已过期");
    const allowed = run.mode === "restore" ? run.status === "queued" && status === "verifying"
      : transitions[run.status]?.includes(status);
    if (!allowed || events.some(([type]) => ["run.done", "run.status", "cost.updated", "preview.ready"].includes(type)))
      throw new Error("任务状态转换无效");
    writeRun({ ...run, status, phase, repairRound: run.repairRound + (status === "repairing" ? 1 : 0) }, true);
    event(id, "run.status", { status, phase });
    for (const [type, data] of events) event(id, type, data);
  });
}

export type VersionSummary = Omit<Version, "files" | "spec"> & { fileCount: number };

function readSummary(row: Row) {
  const v = readObject<VersionSummary>(row.summary);
  if (!v || v.id !== row.id || v.projectId !== row.pid || v.artifactHash !== row.hash
    || !isText(row.run) || (v.runId !== undefined && v.runId !== row.run)
    || !isText(v.label) || !Number.isFinite(v.createdAt) || !Number.isSafeInteger(v.fileCount)) return null;
  return { ...v, runId: row.run };
}

export function listVersions(pid: string): VersionSummary[] {
  return db().prepare(`SELECT v.id,v.pid,v.run,v.hash,v.summary FROM versions v
    JOIN runs r ON r.id=v.run AND r.pid=v.pid WHERE v.pid=? ORDER BY v.rowid DESC`).all(pid)
    .map(readSummary).filter(present);
}

// 不调用 listRuns 的过期任务回收逻辑。项目记忆只读，未提交的需求不能变成历史事实。
export function committedRequests(pid: string) {
  const rows = db().prepare(`SELECT ${runColumns} FROM runs WHERE pid=? AND active=0
    AND id IN (SELECT run FROM versions WHERE pid=?) ORDER BY rowid`).all(pid, pid);
  return new Map(rows.map(readRun).filter(present).filter(r => r.status === "ready" || r.status === "deployed")
    .map(r => [r.id, r]));
}

export function hasProjectDiscussion(pid: string) {
  const sql = db();
  return !!sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='design_sessions'").get() &&
    !!sql.prepare("SELECT 1 FROM design_sessions WHERE pid=? AND status='handed_off'").get(pid);
}

export function getVersion(pid: string, id: string): Version | null {
  const row = db().prepare(`SELECT v.* FROM versions v JOIN runs r ON r.id=v.run AND r.pid=v.pid
    WHERE v.pid=? AND v.id=?`).get(pid, id);
  if (!row) return null;
  const summary = readSummary(row);
  const spec = readObject<Spec>(row.spec);
  const files = readObject<Version["files"]>(row.files);
  if (!summary || !validSpec(spec) || !files || Object.keys(files).length !== summary.fileCount
    || !Object.values(files).every(isText)) return null;
  return { ...summary, spec, files };
}

export function getFiles(project: Project) {
  return project.draftVersionId ? getVersion(project.id, project.draftVersionId)?.files ?? {} : {};
}

export function getArtifact(pid: string, hash: string) {
  const row = db().prepare("SELECT body FROM artifacts WHERE pid=? AND hash=?").get(pid, hash);
  return row && digest(String(row.body)) === hash ? readObject<BuildArtifact>(row.body) : null;
}

export function commitVersion(run: Run, label: string, spec: Version["spec"], files: Version["files"],
  artifact: BuildArtifact, restoredFrom?: string) {
  // 构建耗时只进入事件，避免相同制品因耗时不同而无法复用。
  const body = JSON.stringify({ ...artifact, ms: 0 });
  const artifactHash = digest(body);
  const pid = run.projectId;
  const summary: VersionSummary = {
    id: uid("v_"), projectId: pid, runId: run.id, parentVersionId: run.baseVersionId, restoredFrom,
    artifactHash, label, createdAt: Date.now(), fileCount: Object.keys(files).length,
  };
  transaction(() => {
    const project = projectById(pid);
    const current = activeRun(run.id);
    if (!project || current?.status !== "verifying" || current.projectId !== pid ||
        current.mode !== run.mode || current.proposalId !== run.proposalId ||
        Date.now() - current.heartbeatAt >= leaseMs || (current.mode === "restore") !== !!restoredFrom ||
        current.baseVersionId !== project.draftVersionId || current.baseVersionId !== run.baseVersionId)
      throw new Error("任务已停止或基线已更改");
    if (!validSpec(spec) || !Object.values(files).every(isText)) throw new Error("候选版本不完整");
    if (!!spec.web !== !!artifact.web || (spec.web && (artifact.hash !== digest(JSON.stringify(files))
      || files["src/App.tsx"] !== spec.web.tsx || files["src/styles.css"] !== spec.web.css))) {
      throw new Error("源码和构建产物不一致");
    }
    assertRevision(pid, current.ruleRevision, spec);
    if (current.proposalId) {
      const entry = proposalEntry(pid, current.proposalId);
      if (!entry || entry.state !== "accepted" || entry.run !== run.id ||
          (entry.candidate.source === "llm" && current.prompt !== entry.candidate.prompt) ||
          JSON.stringify(entry.candidate.spec) !== JSON.stringify(spec)) throw new StaleReview();
      verifyReview(pid, entry.candidate, { files, artifact });
      verifyImpact(pid, entry.candidate);
      closeDebug(pid, current.proposalId, "applied", entry.candidate.manualReview
        ? "已按用户确认保存草稿，实际效果由用户核对。" : "已保存通过复测的草稿，线上版本保持不变。", summary.id);
    }
    replacePending(pid);
    db().prepare("UPDATE protections SET pending=NULL WHERE pid=?").run(pid);
    db().prepare("INSERT OR IGNORE INTO artifacts VALUES(?,?,?)").run(pid, artifactHash, body);
    if (!getArtifact(pid, artifactHash)) throw new Error("构建产物校验失败");
    db().prepare("INSERT INTO versions VALUES(?,?,?,?,?,?,?)")
      .run(pid, summary.id, run.id, artifactHash, JSON.stringify(summary), JSON.stringify(spec), JSON.stringify(files));
    if (restoredFrom || run.proposalId) copySuite(db(),pid,(restoredFrom || run.proposalId)!,summary.id);
    else saveSuite(db(),pid,summary.id,artifact);
    updateProject({ ...project, draftVersionId: summary.id, spec, status: "preview_ready" });
    const credits = restoredFrom ? 0 : current.mode === "create" ? 4 : 1.5;
    if (spec.web && !restoredFrom) {
      if (run.source === "rules") current.model = "本地模板";
      event(run.id, "assistant.reply", { text: run.summary, source: run.source });
    }
    writeRun({ ...current, status: "ready", phase: "done", finishedAt: Date.now(), credits,
      source: run.source, summary: run.summary }, false);
    const owner = String(db().prepare("SELECT owner FROM projects WHERE id=?").get(pid)!.owner);
    event(run.id, "build.passed", { ms: restoredFrom ? 0 : artifact.ms, bytes: artifact.js.length });
    event(run.id, "cost.updated", { credits, balance: getBalance(owner) });
    event(run.id, "preview.ready", { versionId: summary.id, url: `/api/preview/${pid}?v=${summary.id}` });
    event(run.id, "run.status", { status: "ready", phase: "done" });
    event(run.id, "run.done", { status: "ready", versionId: summary.id });
  });
}

export function getDeployment(project: Project) {
  if (!project.deploymentId || !project.publishedVersionId) return null;
  const row = db().prepare(`SELECT d.id, d.version, d.created, v.run FROM deployments d
    JOIN versions v ON v.pid=d.pid AND v.id=d.version
    JOIN runs r ON r.pid=v.pid AND r.id=v.run
    WHERE d.pid=? AND d.id=? AND d.version=?`).get(project.id, project.deploymentId, project.publishedVersionId);
  return row ? { id: String(row.id), versionId: String(row.version), runId: String(row.run), createdAt: Number(row.created) } : null;
}

export function publish(pid: string, versionId: string, expected: string | null, ruleRevision = 0) {
  return transaction(() => {
    const project = projectById(pid);
    if (!project || (project.deploymentId ?? null) !== expected) return null;
    const version = getVersion(pid, versionId);
    if (!version || !getArtifact(pid, version.artifactHash)) return null;
    assertRevision(pid, ruleRevision, version.spec);
    const deploymentId = uid("d_");
    db().prepare("INSERT INTO deployments VALUES(?,?,?,?)").run(deploymentId, pid, versionId, Date.now());
    const url = "/p/" + project.slug;
    updateProject({ ...project, deploymentId, publishedVersionId: versionId, deployUrl: url, status: "published" });
    return { url, versionId, deploymentId };
  });
}

export type Environment = "preview" | "live";

export function issueGrant(pid: string, subject: string, env: Environment | "community" | "history", binding: string) {
  const token = randomBytes(32).toString("hex");
  const grantEnv = env === "preview" ? previewEnv() : sharedDemo() && env === "history" ? "history-shared" : env;
  db().prepare("DELETE FROM grants WHERE expires<=?").run(Date.now());
  db().prepare("INSERT INTO grants VALUES(?,?,?,?,?,?)")
    .run(digest(token), pid, subject, grantEnv, binding, Date.now() + (env === "history" ? 900_000 : 3600_000));
  return token;
}

type Fields = Spec["collections"][number]["fields"];

export function withRecords(pid: string, token: string, collection: string,
  handle: (sql: DatabaseSync, subject: string, fields: Fields) => Response,
  history?: (rows: Row[], fields: Fields) => Response) {
  // 版本检查与记录写入在同一把元数据写锁内，发布不能在检查与写入之间切换。
  return transaction(() => {
    const grant = db().prepare("SELECT subject,env,binding FROM grants WHERE hash=? AND pid=? AND expires>?")
      .get(digest(token), pid, Date.now());
    if (!grant) return 401;
    let env = grant.env;
    if (String(env).startsWith("preview")) {
      if (env !== previewEnv()) return 401;
      env = "preview";
    } else if (env === "history-shared") {
      if (!sharedDemo()) return 401;
      env = "history";
    }
    // 历史授权只允许按旧结构读取作者当前预览记录，不把连接交给通用写处理器。
    if (env === "history") {
      if (!history) return 403;
      if (!ownedProject(String(grant.subject), pid)) return 401;
      const version = getVersion(pid, String(grant.binding));
      if (!version) return 409;
      const group = version.spec.collections.find(c => c.name === collection);
      if (!group) return 400;
      const file = path.join(root, "apps", pid, "preview.sqlite");
      if (!existsSync(file)) return history([], group.fields);
      const records = new DatabaseSync(file, { readOnly: true });
      try {
        const rows = records.prepare("SELECT body FROM records WHERE subject=? AND collection=? ORDER BY rowid DESC")
          .all(grant.subject, collection);
        return history(rows, group.fields);
      } finally {
        records.close();
      }
    }
    let row: Row | undefined;
    let dir: string;
    let filename: string;
    if (env === "community") {
      // 此处的 pid 是公开资源 ID，授权只指向本次公开修订。旧授权不能回退读取线上版本。
      row = db().prepare(`SELECT s.spec FROM community_resources r JOIN community_snapshots s ON s.rid=r.id
        WHERE r.id=? AND r.revision=?`).get(pid, grant.binding);
      if (!row) return 409;
      dir = path.join(root, "community", pid);
      filename = String(grant.binding) + ".sqlite";
    } else {
      if (env !== "preview" && env !== "live") return 401;
      const project = projectById(pid);
      if (!project) return 409;
      const preview = env === "preview";
      const version = preview ? project.draftVersionId : project.publishedVersionId;
      if (!version || grant.binding !== (preview ? version : getDeployment(project)?.id)) return 409;
      row = db().prepare("SELECT spec FROM versions WHERE pid=? AND id=?").get(pid, version);
      dir = path.join(root, "apps", project.id);
      filename = preview ? "preview.sqlite" : "live.sqlite";
    }
    if (!row) return 409;
    const spec = readObject<Spec>(row.spec);
    if (!validSpec(spec)) return 409;
    const col = spec.collections.find(c => c.name === collection);
    if (!col) return 400;

    mkdirSync(dir, { recursive: true });
    const records = new DatabaseSync(path.join(dir, filename));
    try {
      records.exec(`CREATE TABLE IF NOT EXISTS records (
        subject TEXT, collection TEXT, id TEXT, body TEXT, PRIMARY KEY(subject,collection,id)
      )`);
      return handle(records, String(grant.subject), col.fields);
    } finally {
      records.close();
    }
  });
}

export class StaleReview extends Error {
  constructor() {
    super("草稿或待确认方案已变化，请查看最新方案。");
  }
}

export class ProtectionError extends Error {
  readonly conflicts: Conflict[];
  constructor(message = "保护规则已变化，请刷新后重新确认", conflicts: Conflict[] = []) {
    super(message);
    this.conflicts = conflicts;
  }
}

function validRules(value: unknown): value is Rule[] {
  return Array.isArray(value) && value.every(r => r && isText(r.id) && isText(r.collection) && isText(r.label)
    && ["exists", "required", "type"].includes(r.kind) && (r.field === undefined || isText(r.field))
    && (r.kind === "exists" || !!r.field) && (r.kind !== "type" || isText(r.fieldType)));
}

export function protection(pid: string): Protection {
  const row = db().prepare("SELECT revision,rules,pending FROM protections WHERE pid=?").get(pid);
  if (!row) return { revision: 0, rules: [], pending: null };
  const rules = readObject<{ items: Rule[] }>(row.rules)?.items;
  const pending = readObject<NonNullable<Protection["pending"]>>(row.pending);
  if (!Number.isSafeInteger(row.revision) || !validRules(rules) || (row.pending !== null &&
    (!pending || !isText(pending.id) || !isText(pending.prompt) || !isText(pending.baseVersionId)
      || pending.revision !== row.revision || !validRules(pending.rules)))) {
    throw new ProtectionError("保护规则记录无法读取，已暂停修改该项目");
  }
  return { revision: Number(row.revision), rules, pending };
}

// 事务中只按已确认的稳定标识复查约束，不调用扩展、模型或异步代码。
function assertRules(spec: Spec, rules: Rule[]) {
  const conflicts: Conflict[] = [];
  for (const rule of rules) {
    const group = spec.collections.find(c => c.name === rule.collection);
    const field = group?.fields.find(f => f.name === rule.field);
    if (!group || (rule.field && !field) || (rule.kind === "required" && !field?.required)
      || (rule.kind === "type" && field?.type !== rule.fieldType)) {
      conflicts.push({ ruleId: rule.id, message: rule.label });
    }
  }
  if (conflicts.length) throw new ProtectionError("与已确认的保护规则冲突", conflicts);
}

function assertRevision(pid: string, revision = 0, target?: Spec) {
  const state = protection(pid);
  if (state.revision !== revision) throw new ProtectionError();
  if (state.rules.length && process.env.ATOMS_DISABLE_PROTECTION === "1")
    throw new ProtectionError("保护检查暂不可用，请稍后重试");
  if (target) assertRules(target, state.rules);
}

type RuleChange =
  | { action: "propose"; baseVersionId: string; prompt: string; rules: Rule[] }
  | { action: "confirm" | "cancel"; pendingId: string }
  | { action: "remove"; ruleId: string };

export function changeProtection(pid: string, expected: number, change: RuleChange): Protection {
  return transaction(() => {
    const project = projectById(pid);
    const state = protection(pid);
    if (!project?.spec || !project.draftVersionId || state.revision !== expected) throw new ProtectionError();
    let applied: Rule[] = [];
    if (change.action === "propose") {
      if (project.draftVersionId !== change.baseVersionId) throw new StaleReview();
      const seen = new Set(state.rules.map(ruleKey));
      const rules = change.rules.filter(rule => {
        const key = ruleKey(rule);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).map(rule => ({ ...rule, id: uid("rule_") }));
      if (!rules.length || !validRules(rules)) throw new ProtectionError("没有可新增的保护规则");
      assertRules(project.spec, rules);
      state.pending = { id: uid("guard_"), prompt: change.prompt, baseVersionId: change.baseVersionId,
        rules, revision: state.revision };
    } else if (change.action === "remove") {
      applied = state.rules.filter(r => r.id === change.ruleId);
      if (!applied.length) throw new ProtectionError();
      state.rules = state.rules.filter(r => r.id !== change.ruleId);
      state.pending = null;
    } else {
      const pending = state.pending;
      if (!pending || pending.id !== change.pendingId || pending.baseVersionId !== project.draftVersionId)
        throw new ProtectionError("待确认规则已变化，请刷新后重试");
      if (change.action === "confirm") {
        applied = pending.rules;
        assertRules(project.spec, applied);
        state.rules.push(...applied);
      }
      saveExchange(pid, { id: uid("msg_"), ts: Date.now(), prompt: pending.prompt, kind: "answer",
        text: applied.length ? "已保护 " + applied.map(r => r.label).join("、") + "。" : "已取消本次保护设置。",
        baseVersionId: project.draftVersionId });
      state.pending = null;
    }
    if (applied.length) {
      state.revision++;
      db().prepare("INSERT INTO rule_changes VALUES(?,?,?,?,?)")
        .run(pid, state.revision, change.action, JSON.stringify(applied), Date.now());
      replacePending(pid);
    }
    db().prepare(`INSERT INTO protections(pid,revision,rules,pending) VALUES(?,?,?,?)
      ON CONFLICT(pid) DO UPDATE SET revision=excluded.revision,rules=excluded.rules,pending=excluded.pending`)
      .run(pid, state.revision, JSON.stringify({ items: state.rules }), state.pending && JSON.stringify(state.pending));
    return state;
  });
}

function ruleKey(rule: Rule) {
  return JSON.stringify([rule.collection, rule.field, rule.kind, rule.fieldType]);
}

export class OutdatedImpact extends Error {
  constructor() {
    super("相关预览数据已变化或无法读取，请刷新分析并重新确认。");
  }
}

function impact(pid: string, changes: Change[]): Pick<Candidate, "impacts" | "fingerprint"> {
  const risks = changes.flatMap((change, index) => change.risk ? [{ ...change.risk, index }] : []);
  if (!risks.length) return { impacts: [], fingerprint: "" };
  const owner = db().prepare("SELECT owner FROM projects WHERE id=?").get(pid)!.owner;
  const file = path.join(root, "apps", pid, "preview.sqlite");
  let sql: DatabaseSync | undefined;
  try {
    if (existsSync(file)) sql = new DatabaseSync(file, { readOnly: true });
    const impacts: Impact[] = [];
    const hash = createHash("sha256");
    for (const risk of risks) {
      let manual = 0, sample = 0;
      const rows = sql?.prepare("SELECT id, body FROM records WHERE subject=? AND collection=? ORDER BY id")
        .all(String(owner), risk.collection) ?? [];
      for (const row of rows) {
        const record = JSON.parse(String(row.body));
        const value = risk.field ? record.data[risk.field] : record.data;
        const empty = value == null || (typeof value === "string" && !value.trim());
        const simulated = !!record.sampleBatchId;
        hash.update(JSON.stringify([risk.index, row.id, value, simulated]));
        const affected = risk.check === "all" || (risk.check === "missing" ? empty :
          !empty && (risk.check === "filled" || !risk.options?.includes(value)));
        if (affected) {
          if (simulated) sample++; else manual++;
        }
      }
      impacts.push({ index: risk.index, count: manual + sample, manual, sample });
    }
    return { impacts, fingerprint: hash.digest("hex") };
  } catch {
    return { impacts: null, fingerprint: "" };
  } finally {
    sql?.close();
  }
}

function verifyImpact(pid: string, candidate: Candidate) {
  const current = impact(pid, candidate.changes);
  if (!candidate.impacts || !current.impacts || candidate.fingerprint !== current.fingerprint) throw new OutdatedImpact();
}

export type VerifiedBuild = { files: Version["files"]; artifact: BuildArtifact };
type VerifiedRepair = VerifiedBuild & { job: DebugJob; owner: string };
type ReviewBuild = VerifiedRepair | (VerifiedBuild & { owner?: string; task?: DebugJob["task"]; job?: undefined });

// 新候选单独保存校验依据，防止篡改 JSON 或删除验证字段后退回旧版确认路径。
// 旧提案沿用之前的校验。变更校验方法时显式更新版本，避免混用检查结果。
const boundPrefix = "prop_s3_";
type Binding = { baseline: string; origin: string; build: string | null };
function baselineDigest(pid: string, candidate: Candidate) {
  const project = projectById(pid);
  const base = getVersion(pid, candidate.baseVersionId);
  if (!base || project?.draftVersionId !== base.id || JSON.stringify(project.spec) !== JSON.stringify(base.spec) ||
      !getArtifact(pid, base.artifactHash)) throw new StaleReview();
  const rules = protection(pid);
  if (rules.revision !== (candidate.ruleRevision ?? 0)) throw new ProtectionError();
  return digest(JSON.stringify([base.id, base.runId, base.artifactHash, base.spec, base.files, rules.revision, rules.rules]));
}

function reviewChecksum(pid: string, owner: string, candidate: Candidate, binding: Binding) {
  return digest(JSON.stringify(["review-v1", process.version, process.platform, process.env.NEXT_PUBLIC_ATOMS_BASE_PATH,
    pid, owner, candidate, binding.baseline, binding.origin, binding.build]));
}

function checkBinding(pid: string, candidate: Candidate, build?: VerifiedBuild, checkBase = true): Binding | undefined {
  if (!candidate.id.startsWith(boundPrefix)) {
    if (candidate.evidence) throw new StaleReview();
    return;
  }
  const row = db().prepare(`SELECT x.*,p.owner,c.body FROM proposal_proofs x JOIN proposals c ON c.id=x.proposal
    JOIN projects p ON p.id=c.pid WHERE c.pid=? AND c.id=?`).get(pid, candidate.id);
  if (!row || !isText(row.baseline) || !isText(row.origin) || !(row.build === null || isText(row.build)))
    throw new StaleReview();
  const binding = { baseline: row.baseline, origin: row.origin, build: row.build };
  if (row.body !== JSON.stringify(candidate) || row.checksum !== reviewChecksum(pid, String(row.owner), candidate, binding) ||
      (checkBase && binding.baseline !== baselineDigest(pid, candidate)) ||
      (build && binding.build && binding.build !== buildDigest(build, true))) throw new StaleReview();
  return binding;
}

function summarizeEvidence(candidate: Candidate, source: ProposalEvidence["source"],
  task?: Pick<NonNullable<DebugJob["task"]>, "goals" | "preserve">): ProposalEvidence {
  const report = candidate.verification;
  const state = candidate.conflicts?.length || !candidate.impacts ? "blocked" :
    candidate.manualReview || report?.outcome === "partial" || candidate.repair?.replay?.status === "needs_review" ? "trial" :
    candidate.debugJobId || report?.outcome === "checked" || candidate.repair?.replay?.status === "passed" ? "checked" :
    "unverified";
  return { state, source, goals: task?.goals ?? [], preserve: task?.preserve ?? [] };
}

function checkReport(candidate: Candidate, build?: VerifiedBuild) {
  const report = candidate.verification;
  if (!report) return;
  if (!["partial", "checked"].includes(report.outcome) || (build && report.digest !== build.artifact.hash))
    throw new StaleReview();
  if (report.checks !== undefined && (!Array.isArray(report.checks) ||
      report.checks.some(c => !c || c.status === "failed" || (report.outcome === "checked" && c.status !== "passed"))))
    throw new StaleReview();
}

// 确认、试用、调整和最终提交共用同一入口。调试记录另有原稿复现与必检通过证明。
export function verifyReview(pid: string, candidate: Candidate, build?: VerifiedBuild) {
  checkBinding(pid, candidate, build);
  checkReport(candidate, build);
  return verifyDebug(pid, candidate, build);
}

// 任务报告与候选在同一事务绑定。耗时不影响可执行内容，源码、页面、样式和运行环境必须一致。
function debugProof(pid: string, owner: string, candidate: Candidate, body: string, buildDigest: string) {
  return digest(JSON.stringify(["checks-v1", process.version, process.platform, process.env.NEXT_PUBLIC_ATOMS_BASE_PATH,
    pid, owner, candidate, body, buildDigest]));
}

function buildDigest({ files, artifact }: VerifiedBuild, includeMap = false) {
  const hash = digest(JSON.stringify(files));
  if (hash !== artifact.hash) throw new StaleReview();
  // 兼容旧调试记录的四元组，新候选额外绑定预览错误坐标。
  return digest(JSON.stringify([hash, artifact.js, artifact.css, !!artifact.web, ...(includeMap ? [artifact.previewMap] : [])]));
}

function bindDebug(pid: string, candidate: Candidate, prep: string | undefined, verified: VerifiedRepair) {
  const { job, owner } = verified;
  if (!prep || job.id !== candidate.debugJobId || job.baseVersionId !== candidate.baseVersionId || job.prompt !== candidate.prompt ||
      job.status !== "checking" || !job.attempts.length || candidate.conflicts?.length) throw new StaleReview();
  const attempt = job.attempts.at(-1)!;
  if (attempt.digest !== verified.artifact.hash || job.manualReview !== candidate.manualReview) throw new StaleReview();
  if (candidate.manualReview) {
    if (!job.diagnosis?.evidence.some(e => e.source === "source" && e.location) ||
        job.diagnosis.reproduction === "reproduced" || attempt.checks.some(c => c.status === "failed"))
      throw new StaleReview();
  } else {
    if (!job.plan) throw new StaleReview();
    const required = job.plan.checks.filter(c => c.required);
    if (!required.some(c => c.role === "goal" && job.baseline?.find(o => o.id === c.id)?.status === "failed") ||
        !required.every(c => attempt.checks.filter(o => o.id === c.id).length === 1 &&
          attempt.checks.some(o => o.id === c.id && o.status === "passed"))) throw new StaleReview();
  }
  const next: DebugJob = { ...job, status: "pending_confirmation", proposalId: candidate.id, finishedAt: Date.now(),
    message: job.manualReview || "候选已通过原故障和必检项复测，等待确认。草稿和线上版本保持不变。" };
  const body = JSON.stringify(next);
  const binding = buildDigest(verified);
  const proof = binding + ":" + debugProof(pid, owner, candidate, body, binding);
  const saved = db().prepare(`UPDATE debug_jobs SET preparation=NULL, proposal=?, proof=?, body=?
    WHERE pid=? AND owner=? AND id=? AND revision=? AND preparation=? AND deadline>? AND body=?
    AND EXISTS(SELECT 1 FROM projects WHERE id=? AND owner=?)`)
    .run(candidate.id, proof, body, pid, owner, job.id, candidate.ruleRevision ?? 0, prep, Date.now(), JSON.stringify(job), pid, owner);
  if (!saved.changes) throw new StaleReview();
  finishWebPreparation(prep);
}

export function verifyDebug(pid: string, candidate: Candidate, build?: VerifiedBuild) {
  const row = db().prepare(`SELECT j.* FROM debug_jobs j JOIN projects p ON p.id=j.pid AND p.owner=j.owner
    WHERE j.pid=? AND j.proposal=?`).get(pid, candidate.id);
  if (!candidate.debugJobId && !row) return;
  const job = readObject<DebugJob>(row?.body);
  if (!row || row.id !== candidate.debugJobId || job?.status !== "pending_confirmation" ||
      job.proposalId !== candidate.id || !isText(row.proof) || row.revision !== (candidate.ruleRevision ?? 0) ||
      process.env.ATOMS_DISABLE_DEBUG === "1" || process.env.ATOMS_DEBUG_REPRODUCE_ONLY === "1") throw new StaleReview();
  const binding = build ? buildDigest(build) : row.proof.split(":")[0];
  if (row.proof !== binding + ":" + debugProof(pid, String(row.owner), candidate, String(row.body), binding))
    throw new StaleReview();
  return job;
}

function closeDebug(pid: string, proposal: string, status: DebugJob["status"], message: string, versionId?: string) {
  db().prepare(`UPDATE debug_jobs SET proof=NULL,
    body=json_patch(body,json_object('status',?,'message',?,'finishedAt',?,'versionId',?))
    WHERE pid=? AND proposal=? AND json_valid(body) AND json_extract(body,'$.status')='pending_confirmation'`)
    .run(status, message, Date.now(), versionId ?? null, pid, proposal);
}

function replacePending(pid: string) {
  const previous = db().prepare("SELECT id FROM proposals WHERE pid=? AND state='pending'").get(pid);
  if (previous) {
    closeDebug(pid, String(previous.id), "superseded", "版本或保护规则已变化，原复测记录已失效。");
    db().prepare("UPDATE proposals SET state='replaced' WHERE pid=? AND state='pending'").run(pid);
  }
}

function publicReview({ spec, fingerprint, ...review }: Candidate): Proposal {
  return review;
}

function readCandidate(row?: Row) {
  const item = readObject<Candidate>(row?.body);
  if (!item || item.id !== row?.id || !isText(item.baseVersionId) || !isText(item.prompt)
    || !validSpec(item.spec) || !Array.isArray(item.changes) || !Array.isArray(item.unchanged)
    || !isText(item.fingerprint) || (item.impacts !== null && !Array.isArray(item.impacts))) return null;
  return item;
}

export function pendingReview(pid: string) {
  const candidate = readCandidate(db().prepare("SELECT id,body FROM proposals WHERE pid=? AND state='pending'").get(pid));
  if (!candidate) return null;
  try {
    checkBinding(pid, candidate, undefined, false);
    if (candidate.debugJobId) verifyDebug(pid, candidate);
    return publicReview(candidate);
  } catch (error) {
    if (!(error instanceof StaleReview)) throw error;
    return publicReview({ ...candidate, verification: undefined, repair: undefined, manualReview: undefined,
      prompt: "候选与验证记录不一致，请取消后重新提交需求。", changes: [], unchanged: [], impacts: null,
      evidence: { state: "blocked", source: "request", goals: [], preserve: [] } });
  }
}

function assertNoOpenQuestions(pid: string) {
  const project = projectById(pid);
  const latest = listExchanges(pid).at(-1);
  if (project && latest?.kind === "clarify") {
    const run = readRun(db().prepare("SELECT " + runColumns + " FROM runs WHERE pid=? ORDER BY rowid DESC LIMIT 1").get(pid));
    if (currentClarification(project, latest, run ?? undefined)) throw new StaleReview();
  }
}

export function proposalEntry(pid: string, id: string) {
  const row = db().prepare(`SELECT id,state,run,body FROM proposals p WHERE pid=? AND id=?
    AND (run IS NULL OR EXISTS (SELECT 1 FROM runs r WHERE r.id=p.run AND r.pid=p.pid))`).get(pid, id);
  const candidate = readCandidate(row);
  return row && candidate ? { state: String(row.state), run: row.run ? String(row.run) : null, candidate } : null;
}

export function saveReview(pid: string, draft: Omit<Candidate, "id" | "createdAt" | "impacts" | "fingerprint">,
  previousId?: string, preparationId?: string, discussion?: DiscussionGuard, verified?: ReviewBuild) {
  return transaction(() => {
    if (discussion) checkDiscussion(pid, preparationId, discussion);
    if (preparationId) finishCandidate(pid, preparationId);
    if (previousId && !preparationId) {
      if (db().prepare("SELECT 1 FROM web_preparations WHERE pid=? AND expires>?").get(pid, Date.now()))
        throw new StaleReview();
      assertNoOpenQuestions(pid);
    }
    const project = projectById(pid);
    const pending = db().prepare("SELECT id FROM proposals WHERE pid=? AND state='pending'").get(pid);
    if (!project || project.draftVersionId !== draft.baseVersionId || pending?.id !== previousId ||
      db().prepare("SELECT id FROM runs WHERE pid=? AND active=1").get(pid)) throw new StaleReview();
    assertRevision(pid, draft.ruleRevision);
    const previous = previousId ? proposalEntry(pid, previousId)?.candidate : undefined;
    if ((previousId && !previous) || previous?.debugJobId) throw new StaleReview();
    const prior = previous && checkBinding(pid, previous);
    if (!!draft.debugJobId !== !!verified?.job || (draft.manualReview && !verified?.job)) throw new StaleReview();
    const owner = String(db().prepare("SELECT owner FROM projects WHERE id=?").get(pid)!.owner);
    if (verified?.owner && verified.owner !== owner) throw new StaleReview();
    const candidate: Candidate = { ...draft, ...impact(pid, draft.changes), id: uid(boundPrefix), createdAt: Date.now() };
    const refresh = previous && !preparationId && !verified;
    if (refresh && (candidate.prompt !== previous.prompt ||
        JSON.stringify([candidate.spec, candidate.verification, candidate.repair]) !==
          JSON.stringify([previous.spec, previous.verification, previous.repair]))) throw new StaleReview();
    if (!verified && !refresh && (candidate.verification || candidate.repair)) throw new StaleReview();
    checkReport(candidate, verified);
    const task = verified?.job ? verified.job.task : verified?.task;
    if (verified && candidate.verification && (JSON.stringify(candidate.verification.layout) !== JSON.stringify(task?.layout) ||
        (candidate.verification.outcome === "checked" && !candidate.verification.checks?.length))) throw new StaleReview();
    const inherited = !preparationId && previous?.evidence;
    const source = verified?.job ? "debug" : candidate.repair ? "repair" : discussion?.answer ? "discussion" :
      inherited ? inherited.source : "request";
    candidate.evidence = summarizeEvidence(candidate, source, task ?? (inherited || undefined));
    const binding: Binding = {
      baseline: baselineDigest(pid, candidate),
      origin: digest(JSON.stringify([candidate.prompt, source, task, discussion?.answer?.id,
        previousId, prior?.origin, prior?.build])),
      build: verified ? buildDigest(verified, true) : refresh ? prior?.build ?? null : null,
    };
    replacePending(pid);
    db().prepare("INSERT INTO proposals(id,pid,state,body) VALUES(?,?,'pending',?)")
      .run(candidate.id, pid, JSON.stringify(candidate));
    db().prepare("INSERT INTO proposal_proofs(proposal,baseline,origin,build,checksum) VALUES(?,?,?,?,?)")
      .run(candidate.id, binding.baseline, binding.origin, binding.build, reviewChecksum(pid, owner, candidate, binding));
    if (verified?.job) bindDebug(pid, candidate, preparationId, verified);
    if (verified?.artifact && !candidate.manualReview) saveSuite(db(),pid,candidate.id,verified.artifact,verified.job?.plan);
    else if (refresh && previousId) copySuite(db(),pid,previousId,candidate.id);
    if (discussion?.answer) saveExchange(pid, discussion.answer);
    return publicReview(candidate);
  });
}

export function cancelReview(pid: string, id: string) {
  return transaction(() => {
    const entry = proposalEntry(pid, id);
    if (!entry || entry.state !== "pending") throw new StaleReview();
    db().prepare("UPDATE proposals SET state='cancelled' WHERE pid=? AND id=?").run(pid, id);
    closeDebug(pid, id, "cancelled", "已取消修复方案，草稿未变。");
    const note: Exchange = { id: uid("msg_"), ts: Date.now(), durationMs: entry.candidate.preparationMs, prompt: entry.candidate.prompt,
      text: "已取消方案，草稿和线上版本保持不变。", kind: "unchanged" };
    saveExchange(pid, note);
    return note;
  });
}

export function recordDiagnostic(pid: string, item: Diagnostic) {
  db().prepare("INSERT INTO diagnostics VALUES(?,?,?)").run(item.id, pid, JSON.stringify(item));
  db().prepare("DELETE FROM diagnostics WHERE pid=? AND rowid NOT IN (SELECT rowid FROM diagnostics WHERE pid=? ORDER BY rowid DESC LIMIT 20)")
    .run(pid, pid);
}

export function diagnostics(pid: string) {
  return db().prepare("SELECT id,body FROM diagnostics WHERE pid=? ORDER BY rowid DESC LIMIT 20")
    .all(pid).map(row => {
      const item = readObject<Diagnostic>(row.body);
      return item && item.id === row.id && Number.isFinite(item.ts)
        && [item.title, item.evidence, item.action, item.stage, item.code].every(isText) ? item : null;
    }).filter(present);
}

// 社区目录、发布快照和 Remix 共用平台事务。仅在这里关联公开 ID 与私有项目。
export class CommunityError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 429;

  constructor(status: CommunityError["status"], message: string) {
    super(message);
    this.status = status;
  }
}

const resourceColumns = "id,revision,updated,copies,metadata";

function resourceView(row: Row): Resource | null {
  const data = readObject<Resource>(row.metadata);
  if (!data || ![data.title, data.description, data.category, data.author, data.accent].every(isText)
    || typeof data.allowRemix !== "boolean" || !Number.isSafeInteger(data.version) || data.version < 1) return null;
  return {
    id: String(row.id), title: data.title, description: data.description, category: data.category,
    author: data.author, allowRemix: data.allowRemix === true, updatedAt: Number(row.updated),
    accent: data.accent, version: data.version, remixCount: Number(row.copies), revision: String(row.revision),
  };
}

export function listResources(): Resource[] {
  return db().prepare("SELECT " + resourceColumns + " FROM community_resources ORDER BY updated DESC, rowid DESC")
    .all().map(resourceView).filter(present);
}

export function getResource(id: string): Resource {
  const row = db().prepare("SELECT " + resourceColumns + " FROM community_resources WHERE id=?").get(id);
  const resource = row && resourceView(row);
  if (!resource) throw new CommunityError(404, "作品不存在或已撤下");
  return resource;
}

function currentShare(pid: string): Resource | null {
  const row = db().prepare("SELECT " + resourceColumns + " FROM community_resources WHERE pid=?").get(pid);
  if (!row) return null;
  const resource = resourceView(row);
  if (!resource) throw new CommunityError(409, "分享记录不可用，已保留原快照");
  return resource;
}

export function projectResource(pid: string, owner: string): Resource | null {
  if (!ownedProject(owner, pid)) throw new CommunityError(404, "项目不存在");
  return currentShare(pid);
}

export function changeShare(pid: string, owner: string, command: ShareCommand): Resource | null {
  return transaction(() => {
    const project = ownedProject(owner, pid);
    if (!project) throw new CommunityError(404, "项目不存在");
    const current = currentShare(pid);
    if ((current?.revision ?? null) !== command.expectedRevision) {
      throw new CommunityError(409, "社区分享已变化，请刷新后再试");
    }
    if (command.action === "unshare") {
      if (!current) throw new CommunityError(404, "作品已撤下");
      db().prepare("DELETE FROM community_snapshots WHERE rid=?").run(current.id);
      db().prepare("DELETE FROM community_resources WHERE id=? AND pid=?").run(current.id, pid);
      return null;
    }
    if (!project.publishedVersionId || project.deploymentId !== command.expectedDeploymentId) {
      throw new CommunityError(409, "请先发布应用，或刷新后确认当前线上版本");
    }
    const published = db().prepare("SELECT version FROM deployments WHERE id=? AND pid=?").get(command.expectedDeploymentId, pid);
    if (published?.version !== project.publishedVersionId) throw new CommunityError(409, "线上版本已变化");
    const version = getVersion(pid, project.publishedVersionId);
    const artifact = version && getArtifact(pid, version.artifactHash);
    if (!version || !artifact || artifact.hash !== digest(JSON.stringify(version.files))) {
      throw new CommunityError(409, "线上版本不完整，请重新生成并发布");
    }
    const number = db().prepare(`SELECT count(*) AS n FROM versions WHERE pid=? AND rowid <=
      (SELECT rowid FROM versions WHERE pid=? AND id=?)`).get(pid, pid, version.id);
    const id = current?.id ?? uid("res_");
    const revision = uid("rev_");
    const updated = Math.max(Date.now(), (current?.updatedAt ?? 0) + 1);
    const { title, description, category, author, allowRemix } = command;
    const metadata = { title, description, category, author, allowRemix,
      accent: version.spec.accent, version: Number(number?.n) };
    db().prepare(`INSERT INTO community_resources(id,pid,revision,updated,metadata) VALUES(?,?,?,?,?)
      ON CONFLICT(pid) DO UPDATE SET revision=excluded.revision, updated=excluded.updated, metadata=excluded.metadata`)
      .run(id, pid, revision, updated, JSON.stringify(metadata));
    // 独立拷贝纯应用内容。原项目的版本标签、任务、部署及会话不属于社区快照。
    const spec = JSON.stringify(version.spec);
    const files = JSON.stringify(version.files);
    const built = JSON.stringify(artifact);
    db().prepare(`INSERT INTO community_snapshots(rid,spec,files,artifact,checksum) VALUES(?,?,?,?,?)
      ON CONFLICT(rid) DO UPDATE SET spec=excluded.spec, files=excluded.files, artifact=excluded.artifact, checksum=excluded.checksum`)
      .run(id, spec, files, built, digest(spec + files + built));
    return getResource(id);
  });
}

function readSnapshot(id: string) {
  const row = db().prepare("SELECT spec,files,artifact,checksum FROM community_snapshots WHERE rid=?").get(id);
  if (!row || row.checksum !== digest(String(row.spec) + String(row.files) + String(row.artifact))) {
    throw new CommunityError(409, "作品快照不可用，请联系作者重新分享");
  }
  return {
    spec: JSON.parse(String(row.spec)) as Spec,
    files: JSON.parse(String(row.files)) as Version["files"],
    artifact: JSON.parse(String(row.artifact)) as BuildArtifact,
  };
}

export function communityPreview(id: string, subject: string) {
  return transaction(() => {
    const resource = getResource(id);
    const { spec, artifact } = readSnapshot(id);
    const token = artifact.web ? "" : issueGrant(id, subject, "community", resource.revision);
    return { artifact, projectId: id, title: resource.title, accent: spec.accent, token };
  });
}

export function remixResource(id: string, owner: string, expectedRevision: string, requestId: string): Project {
  return transaction(() => {
    const resource = getResource(id);
    if (resource.revision !== expectedRevision) throw new CommunityError(409, "作品已更新，请刷新后再试");
    if (!resource.allowRemix) throw new CommunityError(403, "作者未允许 Remix");
    const previous = db().prepare("SELECT rid,revision,pid FROM community_remixes WHERE owner=? AND request_id=?")
      .get(owner, requestId);
    if (previous) {
      if (previous.rid !== id || previous.revision !== expectedRevision) {
        throw new CommunityError(409, "该请求编号已用于其他作品或修订");
      }
      const copy = ownedProject(owner, String(previous.pid));
      if (!copy) throw new CommunityError(404, "副本不存在");
      return copy;
    }
    const now = Date.now();
    db().prepare("DELETE FROM requests WHERE ts < ?").run(now - 86_400_000);
    const count = db().prepare("SELECT count(*) AS n FROM requests WHERE owner=? AND model=0 AND ts>?").get(owner, now - 60_000);
    if (Number(count?.n) >= limit("ATOMS_REQUESTS_PER_MINUTE", 30)) {
      throw new CommunityError(429, "操作过于频繁，请稍后重试");
    }
    db().prepare("INSERT INTO requests VALUES(?,?,0)").run(owner, now);
    const { spec, files, artifact } = readSnapshot(id);
    const pid = uid("p_");
    const runId = uid("run_");
    const versionId = uid("v_");
    const project: Project = {
      id: pid, slug: uid("").slice(0, 16), name: resource.title + " · Remix",
      prompt: "从社区作品「" + resource.title + "」创建独立副本", spec,
      draftVersionId: versionId, status: "preview_ready", createdAt: now, updatedAt: now,
    };
    const run: Run = {
      id: runId, projectId: pid, prompt: project.prompt, mode: "create", status: "ready", phase: "done",
      source: "snapshot", model: "snapshot", costUsd: 0, credits: 0, repairRound: 0, cancelRequested: false,
      startedAt: now, finishedAt: now, heartbeatAt: now, summary: "已从社区快照创建可编辑的草稿，未复制任何业务记录。",
    };
    const built = JSON.stringify(artifact);
    const version: VersionSummary = {
      id: versionId, projectId: pid, runId, label: "Remix 初始版本", artifactHash: digest(built),
      createdAt: now, fileCount: Object.keys(files).length,
    };
    createProject(owner, project);
    insertRun(run, false);
    db().prepare("INSERT INTO artifacts VALUES(?,?,?)").run(pid, version.artifactHash, built);
    db().prepare("INSERT INTO versions VALUES(?,?,?,?,?,?,?)")
      .run(pid, versionId, runId, version.artifactHash, JSON.stringify(version), JSON.stringify(spec), JSON.stringify(files));
    event(runId, "preview.ready", { versionId, url: "/api/preview/" + pid + "?v=" + versionId });
    event(runId, "run.status", { status: "ready", phase: "done" });
    event(runId, "run.done", { status: "ready", versionId });
    db().prepare("INSERT INTO community_remixes(owner,request_id,rid,revision,pid) VALUES(?,?,?,?,?)")
      .run(owner, requestId, id, expectedRevision, pid);
    db().prepare("UPDATE community_resources SET copies=copies+1 WHERE id=?").run(id);
    return project;
  });
}
