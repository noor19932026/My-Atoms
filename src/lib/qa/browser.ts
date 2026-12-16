import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// Single-host resource leases. No project DB access, model payload, browser session or page data.
// Independent test directories use separate pools. Server processes sharing one data directory share a pool.
let pool: DatabaseSync | undefined;
function database() {
  if (pool) return pool;
  const root = path.resolve(process.env.ATOMS_DATA_DIR || ".data");
  const suffix = createHash("sha256").update(root).digest("hex").slice(0, 32);
  const db = new DatabaseSync(path.join(tmpdir(), "atoms-browser-" + suffix + ".sqlite"));
  db.exec("PRAGMA busy_timeout=1500; CREATE TABLE IF NOT EXISTS slots(id TEXT PRIMARY KEY, expires INTEGER NOT NULL)");
  pool = db;
  return db;
}

const limit = () => process.env.ATOMS_BROWSER_CONCURRENCY === "2" ? 2 : 1;
export function browserUsage() {
  const row = database().prepare("SELECT count(*) AS n FROM slots WHERE expires>?").get(Date.now());
  return { active: Number(row?.n), limit: limit() };
}

export function browserBusy() {
  const { active, limit } = browserUsage();
  return active >= limit;
}

// Waiting is part of the caller's deadline. Kill/cleanup happens before release, with a grace
// interval on the lease so a process crash eventually frees its slot without a restart.
export async function acquireBrowser(timeoutMs: number, signal?: AbortSignal) {
  const db = database();
  const deadline = Date.now() + Math.min(timeoutMs, 120_000);
  const id = randomUUID();
  while (!signal?.aborted && Date.now() < deadline) {
    if (!browserBusy()) {
      const now = Date.now();
      db.prepare("DELETE FROM slots WHERE expires<=?").run(now);
      const result = db.prepare(`INSERT INTO slots(id,expires)
        SELECT ?,? WHERE (SELECT count(*) FROM slots WHERE expires>?)<?`)
        .run(id, deadline + 5_000, now, limit());
      if (result.changes) {
        const release = () => { db.prepare("DELETE FROM slots WHERE id=?").run(id); };
        const remaining = deadline - Date.now();
        if (remaining > 0 && !signal?.aborted) return { remaining, release };
        release();
        break;
      }
    }
    await new Promise(resolve => setTimeout(resolve, Math.max(1, Math.min(120, deadline - Date.now()))));
  }
  return null;
}
