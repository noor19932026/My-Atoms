// 仅在全新临时库模拟中断，不调用模型、编译应用或触碰用户数据。
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const root = mkdtempSync(join(tmpdir(), "atoms-qa-lifecycle-"));
process.env.ATOMS_DATA_DIR = root;
process.env.ATOMS_LLM_DISABLED = "1";
const outfile = join(root, "service.cjs");
buildSync({ entryPoints: ["src/lib/qa/service.ts"], platform: "node", bundle: true, outfile });
const { acceptance } = (await import(pathToFileURL(outfile))).default;
const db = new DatabaseSync(join(root, "platform.sqlite"));
db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, owner TEXT, body TEXT)");
for (const [pid, owner] of [["one", "alice"], ["two", "bob"]]) {
  db.prepare("INSERT INTO projects VALUES(?,?,?)").run(pid, owner, JSON.stringify({ draftVersionId: "v3" }));
}
assert.deepEqual(acceptance("alice", "one"), { report: null });
function pending(pid, owner, versionId, id, age, status = "running") {
  const report = { id, versionId, startedAt: Date.now() - age, status,
    checks: [{ id: "load", title: "加载", status: "pending" }] };
  db.prepare("INSERT OR REPLACE INTO qa_reports VALUES(?,?,?,?,?)")
    .run(owner, pid, versionId, id, JSON.stringify(report));
  return report;
}
const read = id => JSON.parse(db.prepare("SELECT body FROM qa_reports WHERE job=?").get(id).body);
function closed(id, status) {
  const r = read(id);
  assert.equal(r.status, status);
  assert.ok(r.finishedAt >= r.startedAt);
  assert.ok(r.checks.every(c => c.status === "skipped"));
  return r;
}
pending("one", "alice", "v1", "legacy", 190000);
pending("one", "alice", "v2", "previous", 100);
const live = pending("one", "alice", "v3", "fresh", 50);
pending("two", "bob", "v3", "orphan", 190000, "queued");
assert.equal(acceptance("bob", "one"), null);
assert.deepEqual(acceptance("alice", "one").report, live);
const old = closed("legacy", "superseded");
closed("previous", "superseded");
closed("orphan", "timed_out");
assert.equal(acceptance("bob", "two").report.status, "timed_out");
assert.deepEqual(read("legacy"), old);
assert.deepEqual(read("fresh"), live);
db.prepare("UPDATE projects SET body=? WHERE id='one'").run(JSON.stringify({ draftVersionId: "v4" }));
const next = pending("one", "alice", "v4", "next", 1);
assert.deepEqual(acceptance("alice", "one").report, next);
closed("fresh", "superseded");
pending("one", "alice", "v4", "timeout", 65000);
assert.equal(acceptance("alice", "one").report.status, "timed_out");
closed("timeout", "timed_out");
db.close();
console.log("PASS 旧悬挂报告、切换版本、过期排队与运行任务收尾，未改写其他活动报告");
