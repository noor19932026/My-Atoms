import type { DatabaseSync } from "node:sqlite";
import { clean } from "../context/policy";
import { redactLog } from "../preview-log";
import { readTransaction } from "../store";
import type { DecisionInput, TaskState } from "./contracts";
import type { ReadOnlyContext } from "./runtime";

type Scope = ReadOnlyContext["scope"];
type Draft = Scope & { base: string; run: string };
type Row = Record<string, unknown>;
type Task = {
  kind: "debug" | "run" | "proposal" | "preparation";
  id: string;
  state: TaskState;
  status: string;
  prompt: string;
  at: number;
};
type ShortContext = { recent: DecisionInput["recent"]; lastTask?: DecisionInput["state"]["lastTask"] };

const states: Record<string, TaskState> = {
  queued: "received", planning: "understanding", reproducing: "investigating",
  repairing: "executing", implementing: "executing", scaffolding: "executing",
  checking: "verifying", verifying: "verifying", pending_confirmation: "waiting", pending: "waiting",
  ready: "delivered", deployed: "delivered", applied: "delivered", accepted: "executing",
  not_reproduced: "blocked", needs_review: "blocked", failed: "failed", timed_out: "failed",
  cancelled: "cancelled", superseded: "superseded", replaced: "superseded",
};
const validId = (x: unknown): x is string => typeof x === "string" && /^[\w-]{1,100}$/.test(x);

// Keep only short, redacted text. A legacy visual instruction can include an entire
// automatically appended report below the user's first line.
export function shortText(value: unknown, limit = 240) {
  if (typeof value !== "string") return "";
  const text = redactLog(clean(value)).split(/\r?\n/, 1)[0];
  if (/(?:\x60{3}|<\/?[A-Za-z]|\bexport\s+default\b|(?:[a-z]:\\|\/(?:home|Users|tmp)\/))/i.test(text)) return "";
  return text.slice(0, limit);
}

// Do not use ownedProject/listRuns/getJob here. They decode spec or have recovery side effects.
// Scope, current draft and the requested task are checked inside one read snapshot.
function current(sql: DatabaseSync, scope: Scope, base: string): Draft | "denied" | "stale" {
  const row = sql.prepare(`SELECT json_extract(body,'$.draftVersionId') AS draft FROM projects
    WHERE id=? AND owner=? AND CASE WHEN json_valid(body) THEN json_extract(body,'$.id')=id END`)
    .get(scope.pid, scope.owner);
  if (!row) return "denied";
  if (row.draft !== base) return "stale";
  const version = sql.prepare(`SELECT v.run FROM versions v JOIN runs r ON r.pid=v.pid AND r.id=v.run
    WHERE v.pid=? AND v.id=? AND CASE WHEN json_valid(v.summary) THEN json_extract(v.summary,'$.id')=v.id
    AND json_extract(v.summary,'$.projectId')=v.pid AND json_extract(v.summary,'$.artifactHash')=v.hash END`)
    .get(scope.pid, base);
  if (!validId(version?.run)) return "stale";
  return { ...scope, run: version.run, base };
}

// Each query projects a single header. Explicit references never fall back to another task.
function taskHeader(sql: DatabaseSync, draft: Draft, ref?: string) {
  const { pid, owner, base, run } = draft;
  const candidates: Task[] = [];
  function add(kind: Task["kind"], row?: Row) {
    if (!row || !validId(row.id) || typeof row.at !== "number" || typeof row.status !== "string" ||
        !Object.hasOwn(states, row.status)) return;
    candidates.push({ kind, id: row.id, at: row.at, prompt: shortText(row.prompt),
      status: row.status, state: states[row.status] });
  }
  const select = "SELECT id, substr(json_extract(body,'$.prompt'),1,1200) AS prompt, ";
  const started = "json_extract(body,'$.status') AS status, json_extract(body,'$.startedAt') AS at ";
  const condition = " AND CASE WHEN json_valid(body) THEN json_extract(body,'$.id')=id AND ";
  const target = (ref === undefined ? "" : " AND id=?") + " ORDER BY rowid DESC LIMIT 1";
  const ids = ref === undefined ? [] : [ref];
  add("run", sql.prepare(select + started + "FROM runs WHERE pid=?" + condition +
    "json_extract(body,'$.projectId')=pid AND CASE WHEN json_extract(body,'$.status') IN ('ready','deployed') " +
    "THEN id=? ELSE json_extract(body,'$.baseVersionId')=? END END" + target)
    .get(pid, run, base, ...ids));
  add("debug", sql.prepare(select + started + "FROM debug_jobs WHERE pid=? AND owner=?" + condition +
    "CASE WHEN json_extract(body,'$.status')='applied' THEN json_extract(body,'$.versionId') " +
    "ELSE json_extract(body,'$.baseVersionId') END=? END" + target)
    .get(pid, owner, base, ...ids));
  add("proposal", sql.prepare(select + "state AS status,json_extract(body,'$.createdAt') AS at " +
    "FROM proposals WHERE pid=?" + condition + "json_extract(body,'$.baseVersionId')=? " +
    (ref === undefined ? "AND json_extract(body,'$.debugJobId') IS NULL " : "") + "END" + target)
    .get(pid, base, ...ids));
  add("preparation", sql.prepare("SELECT id, at, CASE WHEN stage='unchanged' THEN 'needs_review' ELSE 'failed' END AS status " +
    "FROM agent_preparation_results WHERE pid=? AND owner=? AND base_version=?" + target)
    .get(pid, owner, base, ...ids));
  return candidates.sort((a, b) => b.at - a.at)[0];
}

export function readShortContext(scope: Scope, baseVersionId: string, relatedTask?: string): ShortContext {
  return readTransaction(sql => {
    const draft = current(sql, scope, baseVersionId);
    if (typeof draft === "string") return { recent: [] };
    const task = taskHeader(sql, draft, relatedTask);
    if (relatedTask && !task) return { recent: [] };
    const history = sql.prepare(`SELECT json_extract(body,'$.ts') AS ts,rowid AS n,
      substr(json_extract(body,'$.prompt'),1,1200) AS prompt,substr(json_extract(body,'$.text'),1,1200) AS reply
      FROM exchanges WHERE pid=? AND CASE WHEN json_valid(body) THEN json_extract(body,'$.baseVersionId')=?
      AND json_extract(body,'$.kind') IN ('answer','clarify') AND json_extract(body,'$.memoryEligible') IS NOT 0 END
      ORDER BY rowid DESC LIMIT 3`).all(scope.pid, baseVersionId);
    const messages: (DecisionInput["recent"][number] & { at: number })[] = [];
    if (task?.prompt) messages.push({ at: task.at, ref: "prior_request", role: "user", text: task.prompt });
    for (const row of history.reverse()) {
      if (typeof row.ts !== "number") continue;
      const question = shortText(row.prompt), answer = shortText(row.reply);
      if (!question) continue;
      messages.push({ at: row.ts, ref: "question_" + row.n, role: "user", text: question });
      if (answer) messages.push({ at: row.ts, ref: "reply_" + row.n, role: "assistant", text: answer });
    }
    const recent = messages.sort((a, b) => a.at - b.at).map(({ at, ...message }) => message);
    return { recent, ...(task && { lastTask: { ref: task.id, state: task.state, base: draft.base } }) };
  });
}

// Resolve the provenance of a restored draft only against an earlier version of this project.
function restoredVersion(sql: DatabaseSync, draft: Draft) {
  const row = sql.prepare(`SELECT (SELECT count(*) FROM versions WHERE pid=v.pid AND rowid<=v.rowid) AS n
    FROM versions current JOIN versions v ON v.pid=current.pid AND v.rowid<current.rowid
      AND v.id=json_extract(current.summary,'$.restoredFrom') AND v.hash=current.hash
    JOIN runs r ON r.pid=current.pid AND r.id=current.run
    WHERE current.pid=? AND current.id=? AND CASE WHEN json_valid(r.body)
      THEN json_extract(r.body,'$.mode')='restore' END`).get(draft.pid, draft.base);
  return typeof row?.n === "number" ? row.n : undefined;
}

// Details are projected only after the model asks for this capability. Never return
// attempt diffs, raw logs, diagnostic payloads, source quotes, proposals or files.
export function readSource(scope: Scope, base: string, ref: string, capability: string) {
  return readTransaction(sql => {
    const draft = current(sql, scope, base);
    if (typeof draft === "string") return draft;
    const { pid, owner } = draft;
    const n = sql.prepare("SELECT count(*) AS n FROM versions WHERE pid=?").get(pid)?.n;
    if (capability === "version.summary") {
      if (ref !== base) return "stale";
      const published = !!sql.prepare(`SELECT 1 FROM projects p JOIN deployments d
        ON d.pid=p.id AND d.id=json_extract(p.body,'$.deploymentId')
        WHERE p.id=? AND p.owner=? AND d.version=? AND d.version=json_extract(p.body,'$.publishedVersionId')`)
        .get(pid, owner, base);
      return { kind: "version" as const, published, n, restored: restoredVersion(sql, draft) };
    }
    const task = taskHeader(sql, draft, ref);
    if (!task) return "missing";
    if (capability === "build.location" && task.kind !== "run") return "missing";
    if (task.kind === "preparation") {
      const stage = sql.prepare(`SELECT stage FROM agent_preparation_results
        WHERE id=? AND pid=? AND owner=? AND base_version=?`).get(ref, pid, owner, base)?.stage;
      return { ...task, kind: "preparation" as const, n, stage };
    }
    if (task.kind === "run") {
      const diag = process.env.ATOMS_DISABLE_DIAGNOSTICS === "1" || task.status !== "failed" ? undefined :
        sql.prepare(`SELECT json_extract(body,'$.diagnostic.code') AS code,
          substr(json_extract(body,'$.diagnostic.evidence'),1,240) AS location FROM runs WHERE pid=? AND id=?
          AND json_extract(body,'$.diagnostic.versionId')=? AND json_extract(body,'$.diagnostic.stage')='构建'`)
          .get(pid, ref, base);
      const location = diag?.code === "compile" && typeof diag.location === "string" ?
        /^编译器报告 \d+ 个问题 · (src\/(?:[\w-]+\/)*[\w-]+\.(?:tsx?|css) 第 [1-9]\d{0,6} 行，第 [1-9]\d{0,6} 列)$/.exec(diag.location)?.[1] : undefined;
      return { ...task, kind: "run" as const, n, code: diag?.code, location,
        restored: task.id === draft.run ? restoredVersion(sql, draft) : undefined };
    }
    if (task.kind === "proposal") return { ...task, kind: "proposal" as const, n };
    const row = sql.prepare(`SELECT json_extract(body,'$.attempts[#-1].round') AS round,
      CASE WHEN json_type(body,'$.attempts[#-1]') IS NULL THEN json_extract(body,'$.baseline')
        ELSE json_extract(body,'$.attempts[#-1].checks') END AS checks,
      json_extract(body,'$.plan.checks') AS titles,json_extract(body,'$.message') AS message
      FROM debug_jobs WHERE pid=? AND owner=? AND id=?`).get(pid, owner, ref);
    if (!row) return "missing";
    const round = typeof row.round === "number" && Number.isSafeInteger(row.round) && row.round > 0 ? row.round : undefined;
    return { ...task, kind: "debug" as const, n, round, message: shortText(row.message),
      checks: list(row.checks), titles: list(row.titles) };
  });
}

function list(value: unknown): Row[] {
  if (typeof value !== "string" || !value.startsWith("[") || value.length > 65536) return [];
  try {
    return (JSON.parse(value) as Row[]).filter(item => item && typeof item === "object");
  } catch {
    return [];
  }
}
