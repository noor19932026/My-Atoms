import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BuildArtifact } from "./builder";
import type { Diagnostic, Exchange, Project, Resource, Run, RunEvent, RunEventType, ShareCommand, Spec, Version } from "./types";
import type { Candidate, Change, Impact, Proposal } from "./review";

const root = process.env.ATOMS_DATA_DIR || path.join(process.cwd(), ".data");
export const uid = (prefix: string) => prefix + randomUUID().replaceAll("-", "");
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");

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
function transaction<T>(work: () => T): T {
  const sql = db();
  sql.exec("BEGIN IMMEDIATE");
  try {
    const value = work();
    sql.exec("COMMIT");
    return value;
  } catch (error) {
    sql.exec("ROLLBACK");
    throw error;
  }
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

export function listProjects(owner: string) {
  return db().prepare("SELECT id,slug,body FROM projects WHERE owner=?").all(owner)
    .map(readProject).filter(present).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function ownedProject(owner: string, id: string) {
  return readProject(db().prepare("SELECT id,slug,body FROM projects WHERE owner=? AND id=?").get(owner, id));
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
  if (run && !run.finishedAt && Date.now() - run.heartbeatAt >= 120_000) {
    transaction(() => {
      const active = activeRun(id);
      if (active && Date.now() - active.heartbeatAt >= 120_000) stop(active, "failed", "任务已超时，请重试");
    });
  }
}

export function listRuns(pid: string) {
  return db().prepare("SELECT " + runColumns + " FROM runs WHERE pid=? ORDER BY rowid").all(pid).map(readRun).filter(present);
}

export function saveExchange(pid: string, exchange: Exchange) {
  db().prepare("INSERT INTO exchanges VALUES(?,?)").run(pid, JSON.stringify(exchange));
}

export function listExchanges(pid: string) {
  return db().prepare("SELECT body FROM exchanges WHERE pid=? ORDER BY rowid").all(pid)
    .map(row => readObject<Exchange>(row.body)).filter(present)
    .filter(x => isText(x.prompt) && isText(x.text) && Number.isFinite(x.ts)
      && (x.choices === undefined || (Array.isArray(x.choices) && x.choices.every(isText))));
}

function limit(name: string, fallback: number) {
  const n = Number(process.env[name]);
  return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
}

function atCapacity(now: number) {
  const row = db().prepare("SELECT count(*) n FROM runs WHERE active=1 AND heartbeat_ms>? AND heartbeat_ms<=?")
    .get(now - 120_000, now);
  return Number(row?.n) >= limit("ATOMS_CONCURRENCY", 4);
}

// 在发起模型请求之前预留次数。失败、取消同样占用供应商预算。
export function reserveRequest(owner: string, model: boolean): string | null {
  return transaction(() => {
    const now = Date.now();
    const sql = db();
    sql.prepare("DELETE FROM requests WHERE ts < ?").run(now - 86_400_000);
    const count = sql.prepare("SELECT count(*) n FROM requests WHERE owner=? AND ts>?").get(owner, now - 60_000);
    if (Number(count?.n) >= limit("ATOMS_REQUESTS_PER_MINUTE", 30)) return "操作过于频繁，请稍后重试";
    if (model) {
      const used = sql.prepare("SELECT count(*) n FROM requests WHERE model=1").get();
      if (Number(used?.n) >= limit("ATOMS_MODEL_CALLS_PER_DAY", 100)) return "过去 24 小时的模型调用次数已用完，仍可查看已有应用";
    }
    if (atCapacity(now)) return "正在处理其他生成任务，请稍后重试";
    sql.prepare("INSERT INTO requests VALUES(?,?,?)").run(owner, now, Number(model));
    return null;
  });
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

function stop(run: Run, status: "cancelled" | "failed", error?: string) {
  if (status === "failed" && !run.diagnostic && /超时|中断/.test(error || "")) {
    run.diagnostic = { id: uid("diag_"), ts: Date.now(), versionId: run.baseVersionId, stage: "构建",
      code: "timeout", title: "任务超时或中断", evidence: "超过任务时限仍未完成。",
      action: "请检查模型服务状态，缩小本次变更范围后重试。" };
    recordDiagnostic(run.projectId, run.diagnostic);
  }
  Object.assign(run, { status, phase: status, error, finishedAt: Date.now(), cancelRequested: status === "cancelled" });
  writeRun(run, false);
  event(run.id, "run.status", { status, phase: status });
  event(run.id, "run.done", { status, error });
}

export function beginRun(run: Run) {
  return transaction(() => {
    if (run.proposalId) {
      const entry = proposalEntry(run.projectId, run.proposalId);
      if (entry?.run) {
        const previous = getRun(entry.run);
        if (!previous || previous.projectId !== run.projectId) throw new StaleReview();
        return previous;
      }
      if (entry?.state !== "pending" || entry.candidate.baseVersionId !== run.baseVersionId) throw new StaleReview();
      verifyImpact(run.projectId, entry.candidate);
      if (atCapacity(Date.now())) throw new Error("生成任务繁忙，请稍后重试");
    }
    const row = db().prepare("SELECT " + runColumns + " FROM runs WHERE pid=? AND active=1").get(run.projectId);
    const previous = readRun(row);
    if (row && !previous) throw new Error("当前项目的任务记录损坏");
    if (previous) {
      if (Date.now() - previous.heartbeatAt < 120_000) throw new Error("已有生成任务在进行中");
      stop(previous, "failed", "任务已中断，请重试");
    }
    const project = projectById(run.projectId);
    if (!project || project.draftVersionId !== run.baseVersionId) throw new Error("草稿已变化，请刷新");
    insertRun(run, true);
    if (run.proposalId) db().prepare("UPDATE proposals SET state='accepted',run=? WHERE id=? AND pid=?")
      .run(run.id, run.proposalId, run.projectId);
    return run;
  });
}

export function stopRun(id: string, status: "cancelled" | "failed", error?: string, diagnostic?: Diagnostic) {
  return transaction(() => {
    const run = activeRun(id);
    if (!run) return false;
    if (diagnostic) {
      run.diagnostic = diagnostic;
      recordDiagnostic(run.projectId, diagnostic);
    }
    if (status === "failed" && run.status === "verifying") event(run.id, "build.failed", { errors: [{ message: error }] });
    stop(run, status, error);
    return true;
  });
}

export function progress(id: string, status: Run["status"], phase: string, events: [RunEventType, RunEvent["data"]][] = []) {
  transaction(() => {
    const run = activeRun(id);
    if (!run || !running.has(status)) throw new Error("任务已停止或目标状态无效");
    writeRun({ ...run, status, phase }, true);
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
        current.baseVersionId !== project.draftVersionId || current.baseVersionId !== run.baseVersionId)
      throw new Error("任务已停止或基线已更改");
    if (!validSpec(spec) || !Object.values(files).every(isText)) throw new Error("候选版本不完整");
    if (current.proposalId) {
      const entry = proposalEntry(pid, current.proposalId);
      if (!entry || entry.run !== run.id || JSON.stringify(entry.candidate.spec) !== JSON.stringify(spec)) throw new StaleReview();
      verifyImpact(pid, entry.candidate);
    }
    db().prepare("UPDATE proposals SET state='replaced' WHERE pid=? AND state='pending'").run(pid);
    db().prepare("INSERT OR IGNORE INTO artifacts VALUES(?,?,?)").run(pid, artifactHash, body);
    if (!getArtifact(pid, artifactHash)) throw new Error("构建产物校验失败");
    db().prepare("INSERT INTO versions VALUES(?,?,?,?,?,?,?)")
      .run(pid, summary.id, run.id, artifactHash, JSON.stringify(summary), JSON.stringify(spec), JSON.stringify(files));
    updateProject({ ...project, draftVersionId: summary.id, spec, status: "preview_ready" });
    const credits = restoredFrom ? 0 : current.mode === "create" ? 4 : 1.5;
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

export function publish(pid: string, versionId: string, expected: string | null) {
  return transaction(() => {
    const project = projectById(pid);
    if (!project || (project.deploymentId ?? null) !== expected) return null;
    const version = getVersion(pid, versionId);
    if (!version || !getArtifact(pid, version.artifactHash)) return null;
    const deploymentId = uid("d_");
    db().prepare("INSERT INTO deployments VALUES(?,?,?,?)").run(deploymentId, pid, versionId, Date.now());
    const url = "/p/" + project.slug;
    updateProject({ ...project, deploymentId, publishedVersionId: versionId, deployUrl: url, status: "published" });
    return { url, versionId, deploymentId };
  });
}

export type Environment = "preview" | "live";

export function issueGrant(pid: string, subject: string, env: Environment | "community", binding: string) {
  const token = randomBytes(32).toString("hex");
  db().prepare("DELETE FROM grants WHERE expires<=?").run(Date.now());
  db().prepare("INSERT INTO grants VALUES(?,?,?,?,?,?)")
    .run(digest(token), pid, subject, env, binding, Date.now() + 3600_000);
  return token;
}

export function withRecords(pid: string, token: string, collection: string,
  handle: (sql: DatabaseSync, subject: string, fields: Version["spec"]["collections"][number]["fields"]) => Response) {
  // 版本检查与记录写入在同一把元数据写锁内，发布不能在检查与写入之间切换。
  return transaction(() => {
    const grant = db().prepare("SELECT subject,env,binding FROM grants WHERE hash=? AND pid=? AND expires>?")
      .get(digest(token), pid, Date.now());
    if (!grant) return 401;
    let row: Row | undefined;
    let dir: string;
    let filename: string;
    if (grant.env === "community") {
      // 此处的 pid 是公开资源 ID，授权只指向本次公开修订。旧授权不能回退读取线上版本。
      row = db().prepare(`SELECT s.spec FROM community_resources r JOIN community_snapshots s ON s.rid=r.id
        WHERE r.id=? AND r.revision=?`).get(pid, grant.binding);
      if (!row) return 409;
      dir = path.join(root, "community", pid);
      filename = String(grant.binding) + ".sqlite";
    } else {
      if (grant.env !== "preview" && grant.env !== "live") return 401;
      const project = projectById(pid);
      if (!project) return 409;
      const preview = grant.env === "preview";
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
  return candidate ? publicReview(candidate) : null;
}

export function proposalEntry(pid: string, id: string) {
  const row = db().prepare(`SELECT id,state,run,body FROM proposals p WHERE pid=? AND id=?
    AND (run IS NULL OR EXISTS (SELECT 1 FROM runs r WHERE r.id=p.run AND r.pid=p.pid))`).get(pid, id);
  const candidate = readCandidate(row);
  return row && candidate ? { state: String(row.state), run: row.run ? String(row.run) : null, candidate } : null;
}

export function saveReview(pid: string, draft: Omit<Candidate, "id" | "createdAt" | "impacts" | "fingerprint">,
  previousId?: string) {
  return transaction(() => {
    const project = projectById(pid);
    const pending = db().prepare("SELECT id FROM proposals WHERE pid=? AND state='pending'").get(pid);
    if (!project || project.draftVersionId !== draft.baseVersionId || pending?.id !== previousId ||
      db().prepare("SELECT id FROM runs WHERE pid=? AND active=1").get(pid)) throw new StaleReview();
    const candidate: Candidate = { ...draft, ...impact(pid, draft.changes), id: uid("prop_"), createdAt: Date.now() };
    db().prepare("UPDATE proposals SET state='replaced' WHERE pid=? AND state='pending'").run(pid);
    db().prepare("INSERT INTO proposals(id,pid,state,body) VALUES(?,?,'pending',?)")
      .run(candidate.id, pid, JSON.stringify(candidate));
    return publicReview(candidate);
  });
}

export function cancelReview(pid: string, id: string) {
  return transaction(() => {
    const entry = proposalEntry(pid, id);
    if (!entry || entry.state !== "pending") throw new StaleReview();
    db().prepare("UPDATE proposals SET state='cancelled' WHERE pid=? AND id=?").run(pid, id);
    const note: Exchange = { id: uid("msg_"), ts: Date.now(), prompt: entry.candidate.prompt,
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
    const token = issueGrant(id, subject, "community", resource.revision);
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
    const count = db().prepare("SELECT count(*) AS n FROM requests WHERE owner=? AND ts>?").get(owner, now - 60_000);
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
