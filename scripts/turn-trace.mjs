// Local operator only. Open a pre-existing SQLite file read-only and never print raw request data.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const [scope, count = "10"] = process.argv.slice(2);
if (!scope || !/^[a-zA-Z0-9_:-]{1,180}$/.test(scope) || !/^([1-9]|[1-9]\d|100)$/.test(count))
  throw Error("用法 node scripts/turn-trace.mjs <项目 slug、ID 或 --recent> [1-100]");
const db = new DatabaseSync(join(process.env.ATOMS_DATA_DIR || ".data", "platform.sqlite"), { readOnly: true });
try {
  const project = db.prepare("SELECT id FROM projects WHERE slug=? OR id=?").get(scope, scope);
  const key = scope === "--recent" ? null : project ? "project:" + project.id : scope;
  const turns = db.prepare(`SELECT turn, MAX(seq) AS latest FROM turn_trace
    WHERE ? IS NULL OR turn IN (SELECT turn FROM turn_usage_links WHERE scope=?)
    GROUP BY turn ORDER BY latest DESC LIMIT ?`).all(key, key, Number(count));
  const steps = db.prepare(`SELECT t.at,t.stage,t.outcome,t.details,t.call,c.input_tokens,c.output_tokens
    FROM turn_trace t LEFT JOIN turn_usage_calls c ON c.turn=t.turn AND c.call=t.call
    WHERE t.turn=? ORDER BY t.seq`);
  for (const { turn } of turns.reverse()) {
    const refs = db.prepare("SELECT scope,ref FROM turn_usage_links WHERE turn=?").all(turn);
    const events = steps.all(turn).map(({ at,stage,outcome,details,call,input_tokens,output_tokens }) => ({
      time: new Date(Number(at)).toISOString(), stage, outcome, ...JSON.parse(details),
      ...(call && { call }), ...(call && outcome !== "sent" && { input_tokens,output_tokens }),
    }));
    console.log(JSON.stringify({ turn, refs, events }));
  }
} finally { db.close(); }
