import type { DatabaseSync } from "node:sqlite";
import { ActivityPaused, agentTransaction, finishWebPreparation, readTransaction, renewPreparation, StaleReview } from "../store";

type Scope = { pid: string; owner: string };
type Resolution = "resume" | "supersede" | "cancel";
export type Activity = {
  requestId: string;
  revision: number;
  baseVersionId: string;
  prompt: string;
  status: "running" | "checking" | "cancelled" | "superseded" | "failed" | "completed" | "interrupted";
  summary: string;
};
type Entry = Activity & { preparation: string };
const summaries: Record<Activity["status"], string> = {
  running: "正在准备候选，尚未修改草稿。",
  checking: "已暂停提交，正在核对补充消息。",
  cancelled: "已停止接收本轮结果，未应用修改。",
  superseded: "本轮目标或基准已经变化，旧结果不再提交。",
  failed: "候选准备未完成，原草稿已保留。",
  completed: "本轮候选准备已结束，请查看项目对话。",
  interrupted: "本轮处理已中断，没有重发模型请求。请核对最新要求后继续。",
};

const active = (item: Activity) => item.status === "running" || item.status === "checking";
function visible({ preparation: _, ...item }: Entry): Activity { return item; }
const key = (scope: Scope, id: string) => JSON.stringify([scope.owner, scope.pid, id]);
// Route modules can be bundled independently. SQLite is the authority across processes.
const runtime = globalThis as typeof globalThis & { __atomsActivities?: Map<string, AbortController> };
const controllers = runtime.__atomsActivities ??= new Map<string, AbortController>();
function stopSignal(scope: Scope, item: Activity) {
  if (active(item)) return;
  const name = key(scope, item.requestId);
  controllers.get(name)?.abort();
  controllers.delete(name);
}

function close(sql: DatabaseSync, item: Entry, status: Activity["status"]): Entry {
  sql.prepare("UPDATE workspace_activities SET status=? WHERE preparation=?").run(status, item.preparation);
  finishWebPreparation(item.preparation);
  return { ...item, status, summary: summaries[status] };
}

// A crash while an input is undecided must never silently unpause the old candidate.
function lookup(sql: DatabaseSync, { owner, pid }: Scope, id?: string): Entry | null {
  const row = sql.prepare(`SELECT a.*,w.expires,a.base=json_extract(p.body,'$.draftVersionId') AND
      a.rules=COALESCE(r.revision,0) AS current,
      (SELECT MIN(expires) FROM activity_inputs WHERE preparation=a.preparation AND resolution IS NULL) AS hold
    FROM workspace_activities a JOIN projects p ON a.pid=p.id AND a.owner=p.owner
    LEFT JOIN web_preparations w ON w.pid=p.id AND w.id=a.preparation LEFT JOIN protections r ON r.pid=p.id
    WHERE a.owner=? AND a.pid=? AND (? IS NULL OR a.id=?) ORDER BY a.rowid DESC LIMIT 1`)
    .get(owner, pid, id ?? null, id ?? null);
  if (!row) return null;
  const status = row.status as Activity["status"];
  const item = { requestId: String(row.id), revision: Number(row.revision), baseVersionId: String(row.base),
    prompt: String(row.prompt), status, summary: summaries[status], preparation: String(row.preparation) };
  if (!active(item)) return item;
  if (!row.current) return close(sql, item, "superseded");
  const now = Date.now();
  if (Number(row.expires) <= now || (row.hold !== null && Number(row.hold) <= now))
    return close(sql, item, "interrupted");
  return item;
}

export function readActivity(scope: Scope): Activity | null {
  const item = agentTransaction(sql => lookup(sql, scope));
  if (!item) return null;
  stopSignal(scope, item);
  return visible(item);
}

export function beginActivity(scope: Scope, requestId: string, baseVersionId: string, prompt: string,
  revision = 1, preparationId: string): Activity {
  if (!/^[\w-]{1,100}$/.test(requestId) || !Number.isSafeInteger(revision) || revision < 1 || !prompt.trim())
    throw new StaleReview();
  return agentTransaction(sql => {
    const { owner, pid } = scope;
    const old = lookup(sql, scope);
    if (old && active(old)) throw new StaleReview();
    // A revision is a continuation of the immediately preceding task. A different task
    // may have won admission between releasing the old lease and requesting this one.
    if (revision > 1 && (old?.status !== "superseded" || old.revision + 1 !== revision ||
        old.baseVersionId !== baseVersionId || !sql.prepare(`SELECT 1 FROM activity_inputs
          WHERE owner=? AND pid=? AND preparation=? AND id=? AND resolution='supersede'`)
          .get(owner, pid, old.preparation, requestId))) throw new StaleReview();
    const saved = sql.prepare(`INSERT OR IGNORE INTO workspace_activities(owner,pid,id,revision,base,preparation,rules,prompt,status)
      SELECT p.owner,p.id,?,?,?,w.id,COALESCE(r.revision,0),?,'running' FROM projects p
      JOIN web_preparations w ON w.pid=p.id LEFT JOIN protections r ON r.pid=p.id
      WHERE p.owner=? AND p.id=? AND json_extract(p.body,'$.draftVersionId')=? AND w.id=? AND w.expires>?
        AND NOT EXISTS(SELECT 1 FROM debug_jobs WHERE preparation=w.id)`)
      .run(requestId, revision, baseVersionId, prompt, owner, pid, baseVersionId, preparationId, Date.now());
    if (!saved.changes || !renewPreparation(pid, preparationId)) throw new StaleReview();
    return { requestId, revision, baseVersionId, prompt, status: "running", summary: summaries.running };
  });
}

export function pauseActivity(scope: Scope, requestId: string, revision: number, followupId: string): Activity {
  if (!/^[\w-]{1,100}$/.test(followupId) || requestId === followupId) throw new StaleReview();
  const item = agentTransaction(sql => {
    const current = lookup(sql, scope, requestId);
    if (!current || !active(current) || current.revision !== revision) return null;
    const saved = sql.prepare(`INSERT OR IGNORE INTO activity_inputs(owner,pid,id,preparation,expires)
      VALUES(?,?,?,?,?)`).run(scope.owner, scope.pid, followupId, current.preparation, Date.now() + 120_000);
    if (!saved.changes) return null;
    sql.prepare("UPDATE workspace_activities SET status='checking' WHERE preparation=?").run(current.preparation);
    return current;
  });
  if (!item) throw new StaleReview();
  return { ...visible(item), status: "checking", summary: summaries.checking };
}

export function resolveActivity(scope: Scope, followupId: string, action: Resolution): void {
  if (!["resume", "supersede", "cancel"].includes(action)) throw new StaleReview();
  const item = agentTransaction(sql => {
    const row = sql.prepare(`SELECT a.id,i.resolution FROM activity_inputs i
      JOIN workspace_activities a ON a.preparation=i.preparation AND a.owner=i.owner AND a.pid=i.pid
      WHERE i.owner=? AND i.pid=? AND i.id=?`).get(scope.owner, scope.pid, followupId);
    if (!row) return null;
    const current = lookup(sql, scope, String(row.id));
    if (row.resolution === action) return current;
    if (row.resolution || current?.status !== "checking") return null;
    sql.prepare("UPDATE activity_inputs SET resolution=? WHERE owner=? AND pid=? AND id=?")
      .run(action, scope.owner, scope.pid, followupId);
    if (action !== "resume") return close(sql, current, action === "cancel" ? "cancelled" : "superseded");
    sql.prepare(`UPDATE workspace_activities SET status='running' WHERE preparation=? AND
      NOT EXISTS(SELECT 1 FROM activity_inputs WHERE preparation=? AND resolution IS NULL)`)
      .run(current.preparation, current.preparation);
    return current;
  });
  if (!item) throw new StaleReview();
  stopSignal(scope, item);
}

export function cancelActivity(scope: Scope, requestId: string, revision: number): Activity {
  const item = agentTransaction(sql => {
    const current = lookup(sql, scope);
    if (!current || current.requestId !== requestId || current.revision !== revision) return null;
    return active(current) ? close(sql, current, "cancelled") : current;
  });
  if (!item) throw new StaleReview();
  stopSignal(scope, item);
  return visible(item);
}

export function finishActivity(scope: Scope, requestId: string, success: boolean) {
  const item = agentTransaction(sql => {
    const current = lookup(sql, scope, requestId);
    if (!current || !active(current)) return current;
    return close(sql, current, current.status === "checking" ? "interrupted" : success ? "completed" : "failed");
  });
  if (item) stopSignal(scope, item);
}

export function signalForActivity(scope: Scope, requestId: string): AbortSignal {
  const name = key(scope, requestId);
  const item = agentTransaction(sql => lookup(sql, scope, requestId));
  const existing = controllers.get(name);
  if (!item || !active(item)) {
    existing?.abort();
    controllers.delete(name);
    return AbortSignal.abort();
  }
  if (existing) return existing.signal;
  const controller = new AbortController();
  controllers.set(name, controller);
  const pulse = setInterval(() => {
    try {
      const current = agentTransaction(sql => lookup(sql, scope, requestId));
      if (current && active(current)) return;
    } catch { /* The lease cannot be trusted. */ }
    controller.abort();
    controllers.delete(name);
  }, 2000);
  pulse.unref();
  controller.signal.addEventListener("abort", () => clearInterval(pulse), { once: true });
  return controller.signal;
}

// A read-only interjection resumes this same result. No model, build or browser work is repeated.
export async function commitWhenReady<T>(preparation: string | undefined, commit: () => T): Promise<T> {
  if (!preparation) return commit();
  const row = readTransaction(sql =>
    sql.prepare("SELECT pid,owner,id FROM workspace_activities WHERE preparation=?").get(preparation));
  if (!row) return commit();
  const scope = { pid: String(row.pid), owner: String(row.owner) };
  for (;;) {
    const current = agentTransaction(sql => lookup(sql, scope, String(row.id)));
    if (!current || !active(current)) throw new StaleReview();
    if (current.status === "running") {
      try { return commit(); }
      catch (error) {
        if (!(error instanceof ActivityPaused)) throw error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
