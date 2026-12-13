import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BuildArtifact } from "./builder";
import type { Exchange, Project, Run, RunEvent, RunEventType, Version } from "./types";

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
      id TEXT PRIMARY KEY, pid TEXT REFERENCES projects(id), active INTEGER, body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active ON runs(pid) WHERE active=1;
    CREATE TABLE IF NOT EXISTS exchanges (
      pid TEXT REFERENCES projects(id), body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_project ON exchanges(pid);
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
  `);
  connection = sql;
  return sql;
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
function decode<T>(row: Row | undefined): T | null {
  return row ? JSON.parse(String(row.body)) as T : null;
}

export function listProjects(owner: string) {
  return db().prepare("SELECT body FROM projects WHERE owner=?").all(owner)
    .map(row => decode<Project>(row)!).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function ownedProject(owner: string, id: string) {
  return decode<Project>(db().prepare("SELECT body FROM projects WHERE owner=? AND id=?").get(owner, id));
}

export function getProjectBySlug(slug: string) {
  return decode<Project>(db().prepare("SELECT body FROM projects WHERE slug=?").get(slug));
}

function projectById(id: string) {
  return decode<Project>(db().prepare("SELECT body FROM projects WHERE id=?").get(id));
}

export function createProject(owner: string, project: Project) {
  db().prepare("INSERT INTO projects VALUES(?,?,?,?)").run(project.id, project.slug, owner, JSON.stringify(project));
}

function updateProject(project: Project) {
  project.updatedAt = Date.now();
  db().prepare("UPDATE projects SET body=? WHERE id=?").run(JSON.stringify(project), project.id);
}

export function getBalance(owner: string) {
  const row = db().prepare(`SELECT SUM(json_extract(r.body,'$.credits')) AS used
    FROM runs r JOIN projects p ON r.pid=p.id WHERE p.owner=?`).get(owner);
  return 100 - Number(row?.used ?? 0);
}

export function getRun(id: string) {
  return decode<Run>(db().prepare("SELECT body FROM runs WHERE id=?").get(id));
}

// 只回收超过整个任务时间预算的执行，迟到的编译结果会在提交事务里被拒绝。
export function expireRun(id: string) {
  const run = getRun(id);
  if (run && !run.finishedAt && Date.now() - run.heartbeatAt >= 120_000) {
    transaction(() => {
      const active = decode<Run>(db().prepare("SELECT body FROM runs WHERE id=? AND active=1").get(id));
      if (active && Date.now() - active.heartbeatAt >= 120_000) stop(active, "failed", "任务已超时，请重试");
    });
  }
}

export function listRuns(pid: string) {
  return db().prepare("SELECT body FROM runs WHERE pid=? ORDER BY rowid").all(pid).map(row => decode<Run>(row)!);
}

export function saveExchange(pid: string, exchange: Exchange) {
  db().prepare("INSERT INTO exchanges VALUES(?,?)").run(pid, JSON.stringify(exchange));
}

export function listExchanges(pid: string) {
  return db().prepare("SELECT body FROM exchanges WHERE pid=? ORDER BY rowid").all(pid)
    .map(row => decode<Exchange>(row)!);
}

function limit(name: string, fallback: number) {
  const n = Number(process.env[name]);
  return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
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
    const active = sql.prepare("SELECT count(*) n FROM runs WHERE active=1 AND json_extract(body,'$.heartbeatAt')>?").get(now - 120_000);
    if (Number(active?.n) >= limit("ATOMS_CONCURRENCY", 4)) return "正在处理其他生成任务，请稍后重试";
    sql.prepare("INSERT INTO requests VALUES(?,?,?)").run(owner, now, Number(model));
    return null;
  });
}

export function finishUnchanged(run: Run, summary: string) {
  transaction(() => {
    const active = decode<Run>(db().prepare("SELECT body FROM runs WHERE id=? AND active=1").get(run.id));
    if (!active) return;
    writeRun({ ...active, status: "ready", phase: "unchanged", unchanged: true,
      source: run.source, summary, finishedAt: Date.now() }, false);
    event(run.id, "assistant.reply", { text: summary, source: run.source });
    event(run.id, "run.done", { status: "ready", unchanged: true });
  });
}

function writeRun(run: Run, active: boolean) {
  run.heartbeatAt = Date.now();
  db().prepare("UPDATE runs SET active=?,body=? WHERE id=?").run(Number(active), JSON.stringify(run), run.id);
}

function event(run: string, type: RunEventType, data: RunEvent["data"]) {
  const row = db().prepare("SELECT COALESCE(MAX(seq),0)+1 AS n FROM events WHERE run=?").get(run)!;
  const ev: RunEvent = { seq: Number(row.n), ts: Date.now(), type, data };
  db().prepare("INSERT INTO events VALUES(?,?,?)").run(run, ev.seq, JSON.stringify(ev));
}

export function getEvents(run: string, after = 0) {
  return db().prepare("SELECT body FROM events WHERE run=? AND seq>? ORDER BY seq").all(run, after)
    .map(row => decode<RunEvent>(row)!);
}

function stop(run: Run, status: "cancelled" | "failed", error?: string) {
  Object.assign(run, { status, phase: status, error, finishedAt: Date.now(), cancelRequested: status === "cancelled" });
  writeRun(run, false);
  event(run.id, "run.status", { status, phase: status });
  event(run.id, "run.done", { status, error });
}

export function beginRun(run: Run) {
  transaction(() => {
    const previous = decode<Run>(db().prepare("SELECT body FROM runs WHERE pid=? AND active=1").get(run.projectId));
    if (previous) {
      if (Date.now() - previous.heartbeatAt < 120_000) throw new Error("已有生成任务在进行中");
      stop(previous, "failed", "任务已中断，请重试");
    }
    if (projectById(run.projectId)?.draftVersionId !== run.baseVersionId) throw new Error("草稿已变化，请刷新");
    db().prepare("INSERT INTO runs VALUES(?,?,1,?)").run(run.id, run.projectId, JSON.stringify(run));
  });
}

export function stopRun(id: string, status: "cancelled" | "failed", error?: string) {
  return transaction(() => {
    const run = decode<Run>(db().prepare("SELECT body FROM runs WHERE id=? AND active=1").get(id));
    if (!run) return false;
    if (status === "failed" && run.status === "verifying") event(run.id, "build.failed", { errors: [{ message: error }] });
    stop(run, status, error);
    return true;
  });
}

export function progress(id: string, status: Run["status"], phase: string, events: [RunEventType, RunEvent["data"]][] = []) {
  transaction(() => {
    const run = decode<Run>(db().prepare("SELECT body FROM runs WHERE id=? AND active=1").get(id));
    if (!run) throw new Error("任务已停止");
    writeRun({ ...run, status, phase }, true);
    event(id, "run.status", { status, phase });
    for (const [type, data] of events) event(id, type, data);
  });
}

export type VersionSummary = Omit<Version, "files" | "spec"> & { fileCount: number };

export function listVersions(pid: string): VersionSummary[] {
  return db().prepare("SELECT summary FROM versions WHERE pid=? ORDER BY rowid DESC").all(pid)
    .map(row => JSON.parse(String(row.summary)));
}

export function getVersion(pid: string, id: string): Version | null {
  const row = db().prepare("SELECT summary,spec,files FROM versions WHERE pid=? AND id=?").get(pid, id);
  return row ? { ...JSON.parse(String(row.summary)), spec: JSON.parse(String(row.spec)), files: JSON.parse(String(row.files)) } : null;
}

export function getFiles(project: Project) {
  return project.draftVersionId ? getVersion(project.id, project.draftVersionId)!.files : {};
}

export function getArtifact(pid: string, hash: string) {
  const row = db().prepare("SELECT body FROM artifacts WHERE pid=? AND hash=?").get(pid, hash);
  return row && digest(String(row.body)) === hash ? decode<BuildArtifact>(row) : null;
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
    const project = projectById(pid)!;
    const current = getRun(run.id);
    if (current?.status !== "verifying" || current.projectId !== pid ||
        current.baseVersionId !== project.draftVersionId) throw new Error("任务已停止或基线已更改");
    db().prepare("INSERT OR IGNORE INTO artifacts VALUES(?,?,?)").run(pid, artifactHash, body);
    if (!getArtifact(pid, artifactHash)) throw new Error("构建产物校验失败");
    db().prepare("INSERT INTO versions VALUES(?,?,?,?,?,?,?)")
      .run(pid, summary.id, run.id, artifactHash, JSON.stringify(summary), JSON.stringify(spec), JSON.stringify(files));
    updateProject({ ...project, draftVersionId: summary.id, spec, status: "preview_ready" });
    const credits = restoredFrom ? 0 : run.mode === "create" ? 4 : 1.5;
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

export function publish(pid: string, versionId: string, expected: string | null) {
  return transaction(() => {
    const project = projectById(pid)!;
    if ((project.deploymentId ?? null) !== expected) return null;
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

export function issueGrant(pid: string, subject: string, env: Environment, binding: string) {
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
    const project = projectById(pid)!;
    const preview = grant.env === "preview";
    const version = preview ? project.draftVersionId : project.publishedVersionId;
    if (!version || grant.binding !== (preview ? version : project.deploymentId)) return 409;
    const row = db().prepare("SELECT spec FROM versions WHERE pid=? AND id=?").get(pid, version);
    if (!row) return 409;
    const spec: Version["spec"] = JSON.parse(String(row.spec));
    const col = spec.collections.find(c => c.name === collection);
    if (!col) return 400;

    const dir = path.join(root, "apps", project.id);
    mkdirSync(dir, { recursive: true });
    const records = new DatabaseSync(path.join(dir, preview ? "preview.sqlite" : "live.sqlite"));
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
